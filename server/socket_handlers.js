const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'jasper';
const { STATUS_DISPLAY_MODES } = require('./dashboard_config_store');

// Attach the player and authenticated-dashboard event handlers to the Socket.IO server.
function registerSocketHandlers(
  io,
  gameState,
  readGameDataFromGSheet,
  saveGameState,
  dashboardConfig = { version: 1, statusDisplayMode: 'full' },
  saveDashboardConfig,
) {
  let gameResetInProgress = false;
  let gameStateWrites = Promise.resolve();
  let stopEverything = false;
  const playerPassagesBeforeStop = new Map();
  const playerHasStartedRun = (playerId) => (
    typeof gameState.hasPlayerStartedRun === 'function'
      ? gameState.hasPlayerStartedRun(playerId)
      : true
  );
  const getPlayerModeFood = (playerId, modeId) => {
    if (['feeding-2', 'combat-1'].includes(modeId)
      && typeof gameState.getPlayerPendingFood === 'function') {
      const pendingFood = gameState.getPlayerPendingFood(playerId);
      return pendingFood?.modeId === 'feeding-2' ? pendingFood.food : null;
    }
    return gameState.getCurrentFood();
  };
  const playerIsAlive = (playerId) => (
    typeof gameState.isPlayerAlive === 'function'
      ? gameState.isPlayerAlive(playerId)
      : true
  );
  const getPlayerPassage = (playerId, mode) => {
    if (typeof gameState.getPlayerLifecycle !== 'function') return undefined;
    const lifecycle = gameState.getPlayerLifecycle(playerId);
    if (!lifecycle?.hasStartedRun) return '00-Enter-Name';
    if (!lifecycle.alive) {
      if (mode.id === 'combat-1'
        && gameState.getPlayerCombatState?.(playerId)
        && typeof gameState.getPlayerCombatPassage === 'function') {
        return gameState.getPlayerCombatPassage(playerId);
      }
      return typeof gameState.getPlayerDeathPassage === 'function'
        ? gameState.getPlayerDeathPassage(playerId)
        : '01-Death-001';
    }
    if (lifecycle.needsName) return '00-Enter-Name';
    if (mode.id === 'combat-1'
      && typeof gameState.getPlayerCombatPassage === 'function') {
      return gameState.getPlayerCombatPassage(playerId);
    }
    if (['feeding-1', 'feeding-2'].includes(mode.id)
      && !gameState.getPlayerPendingFood(playerId)) {
      const status = gameState.getPlayerVariables(playerId)?.status;
      if (status === 'Eating' || status === 'Not Eating') {
        return mode.id === 'feeding-1'
          ? status === 'Eating' ? '02-Ate-It' : '02-Did-Not-Eat'
          : status === 'Eating' ? '03-Ate-It' : '03-Did-Not-Eat';
      }
    }
    return mode.passage || '01-Fish-001';
  };
  const getCurrentPlayerPassage = (playerId) => {
    const mode = gameState.getModeState?.();
    return mode ? getPlayerPassage(playerId, mode) || '00-Enter-Name' : '00-Enter-Name';
  };

  // Register the per-client connection lifecycle and initial readiness event.
  io.on('connection', (socket) => {
    console.info(`[Game ${gameState.gameID}] [Socket.IO] Client connected: ${socket.id}`);
    socket.emit('server:ready', { connected: true, gameID: gameState.gameID });

    let joinedPlayerId = null;
    let joinedPlayerToken = null;

    // Authenticate dashboard controls using a server-side password check.
    socket.on('dashboard:authenticate', async (payload, acknowledge) => {
      if (typeof acknowledge !== 'function') return;

      const authenticated = payload?.password === DASHBOARD_PASSWORD;
      try {
        if (authenticated) {
          await socket.join('dashboard:admins');
        } else {
          await socket.leave('dashboard:admins');
        }
        socket.data.dashboardAuthenticated = authenticated;
        acknowledge(authenticated
          ? { ok: true }
          : { ok: false, error: 'invalid_password' });
      } catch (error) {
        socket.data.dashboardAuthenticated = false;
        console.error(`[Game ${gameState.gameID}] Unable to set dashboard access for socket ${socket.id}.`, error);
        acknowledge({ ok: false, error: 'authentication_failed' });
      }
    });

    // Send the latest player availability snapshot to dashboard clients.
    socket.on('dashboard:subscribe', (acknowledge) => {
      if (!socket.data.dashboardAuthenticated) {
        if (typeof acknowledge === 'function') {
          acknowledge({ ok: false, error: 'unauthorized' });
        }
        return;
      }

      socket.emit('dashboard:state', gameState.getDashboardState());
      socket.emit('dashboard:status-style', {
        mode: dashboardConfig.statusDisplayMode,
      });
      socket.emit('dashboard:feeding-food', {
        food: gameState.getCurrentFood(),
        progress: gameState.getFeedingProgress(),
      });
      socket.emit('dashboard:mode-options', gameState.getModeOptions());
      socket.emit('dashboard:mode-state', gameState.getModeState());
      socket.emit('dashboard:holding', { held: stopEverything });
      if (typeof acknowledge === 'function') acknowledge({ ok: true });
    });

    socket.on('dashboard:stop-everything:set', async (payload, acknowledge) => {
      if (typeof acknowledge !== 'function') return;
      if (!socket.data.dashboardAuthenticated) {
        acknowledge({ ok: false, error: 'unauthorized' });
        return;
      }
      if (gameResetInProgress) {
        acknowledge({ ok: false, error: 'reset_in_progress' });
        return;
      }
      if (typeof payload?.held !== 'boolean') {
        acknowledge({ ok: false, error: 'invalid_request' });
        return;
      }

      const setStopState = async () => {
        if (gameResetInProgress) {
          acknowledge({ ok: false, error: 'reset_in_progress' });
          return;
        }
        if (stopEverything === payload.held) {
          acknowledge({ ok: true, held: stopEverything });
          return;
        }

        if (payload.held) {
          playerPassagesBeforeStop.clear();
          for (const player of gameState.getDashboardState().players) {
            if (player.status !== 'joined') continue;
            playerPassagesBeforeStop.set(
              player.playerId,
              getCurrentPlayerPassage(player.playerId),
            );
          }
          stopEverything = true;
          for (const playerId of playerPassagesBeforeStop.keys()) {
            io.to(`player:${playerId}`).emit('game:stop-everything', {
              held: true,
              passage: '00-Holding',
            });
          }
        } else {
          stopEverything = false;
          for (const [playerId, passage] of playerPassagesBeforeStop) {
            io.to(`player:${playerId}`).emit('game:stop-everything', {
              held: false,
              passage,
            });
          }
          playerPassagesBeforeStop.clear();
        }

        io.to('dashboard:admins').emit('dashboard:holding', { held: stopEverything });
        acknowledge({ ok: true, held: stopEverything });
      };

      const pendingUpdate = gameStateWrites.then(setStopState, setStopState);
      gameStateWrites = pendingUpdate.catch(() => {});
      await pendingUpdate;
    });

    // Validate, persist, and broadcast an authenticated dashboard's status display preference.
    socket.on('dashboard:status-style:set', async (payload, acknowledge) => {
      if (typeof acknowledge !== 'function') return;
      if (!socket.data.dashboardAuthenticated) {
        acknowledge({ ok: false, error: 'unauthorized' });
        return;
      }
      if (!STATUS_DISPLAY_MODES.has(payload?.mode)) {
        acknowledge({ ok: false, error: 'invalid_status_display_mode' });
        return;
      }
      if (typeof saveDashboardConfig !== 'function') {
        acknowledge({ ok: false, error: 'config_save_unavailable' });
        return;
      }

      const updatedConfig = {
        version: 1,
        statusDisplayMode: payload.mode,
      };
      try {
        await saveDashboardConfig(updatedConfig);
      } catch (error) {
        console.error(`[Game ${gameState.gameID}] Unable to save dashboard status display preference.`, error);
        acknowledge({ ok: false, error: 'config_save_failed' });
        return;
      }

      dashboardConfig.statusDisplayMode = updatedConfig.statusDisplayMode;
      io.to('dashboard:admins').emit('dashboard:status-style', {
        mode: dashboardConfig.statusDisplayMode,
      });
      acknowledge({ ok: true, mode: dashboardConfig.statusDisplayMode });
    });

    // Save an authenticated player's SugarCube variables before publishing the updated dashboard.
    socket.on('player:variables:update', async (payload, acknowledge) => {
      if (typeof acknowledge !== 'function') acknowledge = () => {};
      if (!joinedPlayerId || !joinedPlayerToken) {
        acknowledge({ ok: false, error: 'not_joined' });
        return;
      }
      if (gameResetInProgress) {
        acknowledge({ ok: false, error: 'reset_in_progress' });
        return;
      }
      if (typeof saveGameState !== 'function') {
        acknowledge({ ok: false, error: 'state_save_unavailable' });
        return;
      }

      const playerId = joinedPlayerId;
      const playerToken = joinedPlayerToken;
      // Apply and save one update at a time so rapid client changes cannot overwrite newer state.
      const update = async () => {
        let previousVariables;
        try {
          previousVariables = gameState.setPlayerVariables(
            playerId,
            playerToken,
            payload?.variables,
          );
        } catch (error) {
          acknowledge({ ok: false, error: 'invalid_player_variables' });
          return;
        }
        if (!previousVariables) {
          acknowledge({ ok: false, error: 'not_joined' });
          return;
        }

        try {
          await saveGameState(gameState.getPersistentState());
        } catch (error) {
          gameState.restorePlayerVariables(playerId, playerToken, previousVariables);
          console.error(`[Game ${gameState.gameID}] Unable to persist player variables for ${playerId}.`, error);
          acknowledge({ ok: false, error: 'state_save_failed' });
          return;
        }

        io.to('dashboard:admins').emit('dashboard:state', gameState.getDashboardState());
        acknowledge({ ok: true });
      };

      const pendingUpdate = gameStateWrites.then(update, update);
      gameStateWrites = pendingUpdate.catch(() => {});
      await pendingUpdate;
    });

    socket.on('player:run:start', async (payload, acknowledge) => {
      if (typeof acknowledge !== 'function') return;
      if (!joinedPlayerId || !joinedPlayerToken) {
        acknowledge({ ok: false, error: 'not_joined' });
        return;
      }
      if (gameResetInProgress) {
        acknowledge({ ok: false, error: 'reset_in_progress' });
        return;
      }
      if (typeof saveGameState !== 'function'
        || typeof gameState.startPlayerRun !== 'function') {
        acknowledge({ ok: false, error: 'run_start_unavailable' });
        return;
      }

      const playerId = joinedPlayerId;
      const startRun = async () => {
        if (gameResetInProgress) {
          acknowledge({ ok: false, error: 'reset_in_progress' });
          return;
        }
        const lifecycle = gameState.getPlayerLifecycle?.(playerId);
        const isNamingPreparedRun = lifecycle?.alive && lifecycle.needsName;
        const previousFeedingTwoState = gameState.getFeedingTwoState?.();
        const result = isNamingPreparedRun
          ? gameState.setPlayerRunName(playerId, payload?.name)
          : gameState.startPlayerRun(playerId, payload?.name);
        if (!result.ok) {
          acknowledge(result);
          return;
        }

        const mode = gameState.getModeState();
        let currentFood = null;
        if (isNamingPreparedRun) {
          currentFood = gameState.getPlayerPendingFood(playerId)?.food ?? null;
        } else if (mode.id === 'feeding-1') {
          currentFood = gameState.getCurrentFood();
          if (currentFood) gameState.setPlayerPendingFood(playerId, mode.id, currentFood);
        } else if (mode.id === 'feeding-2') {
          gameState.resetPlayerFeedingTwoEncountered(playerId);
          currentFood = gameState.offerFeedingTwoFood(playerId);
          if (currentFood) gameState.setPlayerPendingFood(playerId, mode.id, currentFood);
        } else if (mode.id === 'combat-1'
          && !gameState.getPlayerCombatState?.(playerId)) {
          gameState.resetPlayerFeedingTwoEncountered(playerId);
          currentFood = gameState.offerFeedingTwoFood(playerId);
          if (currentFood) gameState.setPlayerPendingFood(playerId, 'feeding-2', currentFood);
        }
        const passage = mode.id === 'combat-1'
          ? currentFood ? '03-Food-001' : '04-Combat-001'
          : mode.passage || '01-Fish-001';

        try {
          await saveGameState(gameState.getPersistentState());
        } catch (error) {
          gameState.restorePlayerRunSnapshot(playerId, result.previousState);
          if (previousFeedingTwoState) {
            gameState.restoreFeedingTwoState(previousFeedingTwoState);
          }
          console.error(`[Game ${gameState.gameID}] Unable to persist new run for ${playerId}.`, error);
          acknowledge({ ok: false, error: 'state_save_failed' });
          return;
        }

        io.to('dashboard:admins').emit('dashboard:state', gameState.getDashboardState());
        acknowledge({
          ok: true,
          variables: gameState.getPlayerVariables(playerId),
          lifecycle: gameState.getPlayerLifecycle(playerId),
          currentFood,
          ...(gameState.getPlayerCombatState?.(playerId)
            ? { combat: gameState.getPlayerCombatState(playerId) }
            : {}),
          mode,
          passage,
        });
      };

      const pendingUpdate = gameStateWrites.then(startRun, startRun);
      gameStateWrites = pendingUpdate.catch(() => {});
      await pendingUpdate;
    });

    socket.on('player:run:prepare', async (acknowledge) => {
      if (typeof acknowledge !== 'function') return;
      if (!joinedPlayerId || !joinedPlayerToken) {
        acknowledge({ ok: false, error: 'not_joined' });
        return;
      }
      if (gameResetInProgress) {
        acknowledge({ ok: false, error: 'reset_in_progress' });
        return;
      }
      if (typeof saveGameState !== 'function'
        || typeof gameState.preparePlayerRun !== 'function') {
        acknowledge({ ok: false, error: 'run_start_unavailable' });
        return;
      }

      const playerId = joinedPlayerId;
      const prepareRun = async () => {
        if (gameResetInProgress) {
          acknowledge({ ok: false, error: 'reset_in_progress' });
          return;
        }
        const previousFeedingTwoState = gameState.getFeedingTwoState?.();
        const result = gameState.preparePlayerRun(playerId);
        if (!result.ok) {
          acknowledge(result);
          return;
        }

        const mode = gameState.getModeState();
        let currentFood = null;
        if (mode.id === 'feeding-1') {
          currentFood = gameState.getCurrentFood();
          if (currentFood) gameState.setPlayerPendingFood(playerId, mode.id, currentFood);
        } else if (mode.id === 'feeding-2') {
          gameState.resetPlayerFeedingTwoEncountered(playerId);
          currentFood = gameState.offerFeedingTwoFood(playerId);
          if (currentFood) gameState.setPlayerPendingFood(playerId, mode.id, currentFood);
        } else if (mode.id === 'combat-1'
          && !gameState.getPlayerCombatState?.(playerId)) {
          gameState.resetPlayerFeedingTwoEncountered(playerId);
          currentFood = gameState.offerFeedingTwoFood(playerId);
          if (currentFood) gameState.setPlayerPendingFood(playerId, 'feeding-2', currentFood);
        }

        try {
          await saveGameState(gameState.getPersistentState());
        } catch (error) {
          gameState.restorePlayerRunSnapshot(playerId, result.previousState);
          if (previousFeedingTwoState) {
            gameState.restoreFeedingTwoState(previousFeedingTwoState);
          }
          console.error(`[Game ${gameState.gameID}] Unable to persist prepared run for ${playerId}.`, error);
          acknowledge({ ok: false, error: 'state_save_failed' });
          return;
        }

        io.to('dashboard:admins').emit('dashboard:state', gameState.getDashboardState());
        const passage = mode.id === 'combat-1'
          ? currentFood ? '03-Food-001' : '04-Combat-001'
          : mode.passage || '01-Fish-001';
        acknowledge({
          ok: true,
          variables: gameState.getPlayerVariables(playerId),
          lifecycle: gameState.getPlayerLifecycle(playerId),
          currentFood,
          ...(gameState.getPlayerCombatState?.(playerId)
            ? { combat: gameState.getPlayerCombatState(playerId) }
            : {}),
          mode,
          passage,
        });
      };

      const pendingUpdate = gameStateWrites.then(prepareRun, prepareRun);
      gameStateWrites = pendingUpdate.catch(() => {});
      await pendingUpdate;
    });

    socket.on('player:food:resolve', async (payload, acknowledge) => {
      if (typeof acknowledge !== 'function') return;
      if (!joinedPlayerId || !joinedPlayerToken) {
        acknowledge({ ok: false, error: 'not_joined' });
        return;
      }
      if (gameResetInProgress) {
        acknowledge({ ok: false, error: 'reset_in_progress' });
        return;
      }
      if (typeof saveGameState !== 'function'
        || typeof gameState.resolvePlayerFood !== 'function') {
        acknowledge({ ok: false, error: 'food_choice_unavailable' });
        return;
      }

      const playerId = joinedPlayerId;
      const resolveFood = async () => {
        if (gameResetInProgress) {
          acknowledge({ ok: false, error: 'reset_in_progress' });
          return;
        }
        const result = gameState.resolvePlayerFood(
          playerId,
          payload?.action,
          payload?.food,
        );
        if (!result.ok) {
          acknowledge(result);
          return;
        }

        try {
          await saveGameState(gameState.getPersistentState());
        } catch (error) {
          gameState.restorePlayerRunSnapshot(playerId, result.previousState);
          console.error(`[Game ${gameState.gameID}] Unable to persist food choice for ${playerId}.`, error);
          acknowledge({ ok: false, error: 'state_save_failed' });
          return;
        }

        io.to('dashboard:admins').emit('dashboard:state', gameState.getDashboardState());
        acknowledge({
          ok: true,
          action: result.action,
          food: result.food,
          dead: result.dead,
          passage: result.passage,
          variables: result.variables,
          lifecycle: result.lifecycle,
        });
      };

      const pendingUpdate = gameStateWrites.then(resolveFood, resolveFood);
      gameStateWrites = pendingUpdate.catch(() => {});
      await pendingUpdate;
    });

    // Persist role-specific combat choices and publish resolved results to both participants.
    socket.on('player:combat:choose', async (payload, acknowledge) => {
      if (typeof acknowledge !== 'function') return;
      if (!joinedPlayerId || !joinedPlayerToken) {
        acknowledge({ ok: false, error: 'not_joined' });
        return;
      }
      if (gameResetInProgress) {
        acknowledge({ ok: false, error: 'reset_in_progress' });
        return;
      }
      if (gameState.getModeState().id !== 'combat-1'
        || typeof gameState.chooseCombatAction !== 'function') {
        acknowledge({ ok: false, error: 'combat_unavailable' });
        return;
      }

      const choose = async () => {
        if (gameResetInProgress) {
          acknowledge({ ok: false, error: 'reset_in_progress' });
          return;
        }
        const previousModeState = gameState.getModeTransitionState();
        const encounter = gameState.cloneCombatEncounter();
        const participantIds = encounter
          ? [encounter.predatorId, encounter.preyId]
          : [joinedPlayerId];
        const previousPlayerStates = new Map(participantIds.map((playerId) => [
          playerId,
          gameState.getPlayerRunSnapshot(playerId),
        ]));
        const result = gameState.chooseCombatAction(
          joinedPlayerId,
          payload?.encounterId,
          payload?.choice,
        );
        if (!result.ok) {
          acknowledge(result);
          return;
        }

        try {
          await saveGameState(gameState.getPersistentState());
        } catch (error) {
          gameState.restoreModeTransitionState(previousModeState);
          for (const [playerId, previousState] of previousPlayerStates) {
            gameState.restorePlayerRunSnapshot(playerId, previousState);
          }
          console.error(`[Game ${gameState.gameID}] Unable to persist combat choice for ${joinedPlayerId}.`, error);
          acknowledge({ ok: false, error: 'state_save_failed' });
          return;
        }

        io.to('dashboard:admins').emit('dashboard:state', gameState.getDashboardState());
        const participants = [encounter?.predatorId, encounter?.preyId].filter(Boolean);
        if (result.resolved) {
          for (const playerId of participants) {
            const response = {
              combat: gameState.getPlayerCombatState(playerId),
              passage: gameState.getPlayerCombatPassage(playerId),
              variables: gameState.getPlayerVariables(playerId),
              lifecycle: gameState.getPlayerLifecycle(playerId),
            };
            if (playerId === joinedPlayerId) {
              acknowledge({ ok: true, resolved: true, ...response });
            } else {
              io.to(`player:${playerId}`).emit('game:combat:resolved', response);
            }
          }
        } else {
          acknowledge({
            ok: true,
            resolved: false,
            combat: gameState.getPlayerCombatState(joinedPlayerId),
            passage: gameState.getPlayerCombatPassage(joinedPlayerId),
            variables: gameState.getPlayerVariables(joinedPlayerId),
            lifecycle: gameState.getPlayerLifecycle(joinedPlayerId),
          });
        }
      };

      const pendingUpdate = gameStateWrites.then(choose, choose);
      gameStateWrites = pendingUpdate.catch(() => {});
      await pendingUpdate;
    });

    // Persist a dead participant's completion of the shared matchup passage.
    socket.on('player:combat:continue', async (payload, acknowledge) => {
      if (typeof acknowledge !== 'function') return;
      if (!joinedPlayerId || !joinedPlayerToken) {
        acknowledge({ ok: false, error: 'not_joined' });
        return;
      }
      if (gameResetInProgress) {
        acknowledge({ ok: false, error: 'reset_in_progress' });
        return;
      }
      if (typeof gameState.continueCombatResult !== 'function') {
        acknowledge({ ok: false, error: 'combat_unavailable' });
        return;
      }

      const continueResult = async () => {
        const previousModeState = gameState.getModeTransitionState();
        const result = gameState.continueCombatResult(joinedPlayerId, payload?.encounterId);
        if (!result.ok) {
          acknowledge(result);
          return;
        }
        try {
          await saveGameState(gameState.getPersistentState());
        } catch (error) {
          gameState.restoreModeTransitionState(previousModeState);
          console.error(`[Game ${gameState.gameID}] Unable to persist combat result view for ${joinedPlayerId}.`, error);
          acknowledge({ ok: false, error: 'state_save_failed' });
          return;
        }
        acknowledge({
          ok: true,
          passage: result.passage,
          combat: gameState.getPlayerCombatState(joinedPlayerId),
        });
      };

      const pendingUpdate = gameStateWrites.then(continueResult, continueResult);
      gameStateWrites = pendingUpdate.catch(() => {});
      await pendingUpdate;
    });

    // Validate, persist, and broadcast an authenticated dashboard mode transition.
    socket.on('dashboard:mode:set', async (payload, acknowledge) => {
      if (typeof acknowledge !== 'function') return;
      if (!socket.data.dashboardAuthenticated) {
        acknowledge({ ok: false, error: 'unauthorized' });
        return;
      }
      if (gameResetInProgress) {
        acknowledge({ ok: false, error: 'reset_in_progress' });
        return;
      }
      if (typeof saveGameState !== 'function') {
        acknowledge({ ok: false, error: 'state_save_unavailable' });
        return;
      }

      const changeMode = async () => {
        if (gameResetInProgress) {
          acknowledge({ ok: false, error: 'reset_in_progress' });
          return;
        }

        const previousModeState = gameState.getModeTransitionState();
        const previousPlayerStates = typeof gameState.getPlayerRunSnapshot === 'function'
          ? new Map(gameState.getDashboardState().players.map((player) => [
            player.playerId,
            gameState.getPlayerRunSnapshot(player.playerId),
          ]))
          : null;
        const result = gameState.setMode(payload?.modeId);
        if (!result.ok) {
          acknowledge(result);
          return;
        }
        if (!result.changed) {
          acknowledge({ ...result, food: gameState.getCurrentFood() });
          return;
        }

        const food = result.mode.id === 'feeding-1'
          ? gameState.chooseFoodForFeeding()
          : null;
        const feedingTwoOffers = {};
        const players = gameState.getDashboardState().players;
        if (result.mode.id === 'feeding-1') {
          for (const player of players) {
            if (player.status !== 'joined'
              || !playerHasStartedRun(player.playerId)
              || !playerIsAlive(player.playerId)) continue;
            if (food) gameState.setPlayerPendingFood(player.playerId, result.mode.id, food);
          }
        } else if (result.mode.id === 'feeding-2') {
          for (const player of players) {
            if (player.status !== 'joined'
              || !playerHasStartedRun(player.playerId)
              || !playerIsAlive(player.playerId)) continue;
            const offer = gameState.offerFeedingTwoFood(player.playerId);
            if (offer) {
              gameState.setPlayerPendingFood(player.playerId, result.mode.id, offer);
              feedingTwoOffers[player.playerId] = offer;
            }
          }
        } else if (result.mode.id === 'combat-1') {
          const activePlayerIds = players
            .filter((player) => player.status === 'joined'
              && playerHasStartedRun(player.playerId)
              && playerIsAlive(player.playerId))
            .map((player) => player.playerId);
          const encounter = gameState.startCombatRound(activePlayerIds);
          const combatants = new Set(
            encounter ? [encounter.predatorId, encounter.preyId] : [],
          );
          for (const playerId of activePlayerIds) {
            if (combatants.has(playerId)) continue;
            const offer = gameState.offerFeedingTwoFood(playerId);
            if (offer) {
              gameState.setPlayerPendingFood(playerId, 'feeding-2', offer);
              feedingTwoOffers[playerId] = offer;
            }
          }
        }
        const progress = gameState.getFeedingProgress();
        try {
          await saveGameState(gameState.getPersistentState());
        } catch (error) {
          gameState.restoreModeTransitionState(previousModeState);
          if (previousPlayerStates) {
            for (const [playerId, previousState] of previousPlayerStates) {
              gameState.restorePlayerRunSnapshot(playerId, previousState);
            }
          }
          console.error(`[Game ${gameState.gameID}] Unable to persist mode transition.`, error);
          acknowledge({ ok: false, error: 'state_save_failed' });
          return;
        }

        const mode = gameState.getModeState();
        io.to('dashboard:admins').emit('dashboard:mode-state', mode);
        io.to('dashboard:admins').emit('dashboard:feeding-food', { food, progress });
        io.to('dashboard:admins').emit('dashboard:state', gameState.getDashboardState());
        for (const player of gameState.getDashboardState().players) {
          if (player.status === 'joined' && playerIsAlive(player.playerId)) {
            io.to(`player:${player.playerId}`).emit('game:mode:changed', {
              mode,
              food: ['feeding-2', 'combat-1'].includes(mode.id)
                ? getPlayerModeFood(player.playerId, mode.id)
                : food,
              combat: gameState.getPlayerCombatState?.(player.playerId) ?? null,
              lifecycle: gameState.getPlayerLifecycle?.(player.playerId),
              playerPassage: getPlayerPassage(player.playerId, mode),
            });
          } else if (player.status === 'joined' && !playerHasStartedRun(player.playerId)) {
            io.to(`player:${player.playerId}`).emit('game:mode:changed', {
              mode,
              food: null,
              playerPassage: '00-Enter-Name',
            });
          }
        }
        acknowledge({
          ok: true,
          changed: true,
          mode,
          food,
          progress,
          offers: feedingTwoOffers,
          combatEncounter: gameState.cloneCombatEncounter?.() ?? null,
        });
      };

      const pendingUpdate = gameStateWrites.then(changeMode, changeMode);
      gameStateWrites = pendingUpdate.catch(() => {});
      await pendingUpdate;
    });

    // Choose the next unserved Feeding 1 item and send it to joined players.
    socket.on('dashboard:feeding-time', async (acknowledge) => {
      if (typeof acknowledge !== 'function') acknowledge = () => {};
      if (!socket.data.dashboardAuthenticated) {
        acknowledge({ ok: false, error: 'unauthorized' });
        return;
      }
      if (gameResetInProgress) {
        acknowledge({ ok: false, error: 'reset_in_progress' });
        return;
      }
      if (typeof saveGameState !== 'function') {
        acknowledge({ ok: false, error: 'state_save_unavailable' });
        return;
      }
      if (!['feeding-1', 'feeding-2', 'combat-1'].includes(gameState.getModeState().id)) {
        acknowledge({ ok: false, error: 'mode_not_active' });
        return;
      }

      const startFeeding = async () => {
        if (gameResetInProgress) {
          acknowledge({ ok: false, error: 'reset_in_progress' });
          return;
        }
        const modeId = gameState.getModeState().id;
        if (!['feeding-1', 'feeding-2', 'combat-1'].includes(modeId)) {
          acknowledge({ ok: false, error: 'mode_not_active' });
          return;
        }
        if (modeId === 'feeding-2' || modeId === 'combat-1') {
          const previousFeedingTwoState = gameState.getFeedingTwoState();
          const previousModeState = modeId === 'combat-1'
            ? gameState.getModeTransitionState()
            : null;
          const previousPlayerStates = typeof gameState.getPlayerRunSnapshot === 'function'
            ? new Map(gameState.getDashboardState().players.map((player) => [
              player.playerId,
              gameState.getPlayerRunSnapshot(player.playerId),
            ]))
            : null;
          const joinedPlayerIds = gameState.getDashboardState().players
            .filter((player) => player.status === 'joined'
              && playerHasStartedRun(player.playerId)
              && playerIsAlive(player.playerId))
            .map((player) => player.playerId);
          let feedingPlayerIds = joinedPlayerIds;
          if (modeId === 'combat-1') {
            const encounter = gameState.startCombatRound(joinedPlayerIds);
            const combatants = new Set(
              encounter ? [encounter.predatorId, encounter.preyId] : [],
            );
            feedingPlayerIds = joinedPlayerIds.filter((playerId) => !combatants.has(playerId));
          }
          const result = gameState.advanceFeedingTwo(feedingPlayerIds);
          if (!result.changed && modeId === 'feeding-2') {
            acknowledge({
              ok: true,
              changed: false,
              exhausted: true,
              progress: result.progress,
            });
            return;
          }

          for (const [playerId, food] of Object.entries(result.offers)) {
            gameState.setPlayerPendingFood(playerId, 'feeding-2', food);
          }
          try {
            await saveGameState(gameState.getPersistentState());
          } catch (error) {
            if (previousModeState) {
              gameState.restoreModeTransitionState(previousModeState);
            } else {
              gameState.restoreFeedingTwoState(previousFeedingTwoState);
            }
            if (previousPlayerStates) {
              for (const [playerId, previousState] of previousPlayerStates) {
                gameState.restorePlayerRunSnapshot(playerId, previousState);
              }
            }
            console.error(`[Game ${gameState.gameID}] Unable to persist Feeding 2 offers.`, error);
            acknowledge({ ok: false, error: 'state_save_failed' });
            return;
          }

          const state = gameState.getDashboardState();
          io.to('dashboard:admins').emit('dashboard:state', state);
          io.to('dashboard:admins').emit('dashboard:mode-state', gameState.getModeState());
          if (modeId === 'combat-1') {
            for (const player of state.players) {
              if (player.status !== 'joined') continue;
              const playerId = player.playerId;
              io.to(`player:${playerId}`).emit('game:combat:round', {
                combat: gameState.getPlayerCombatState(playerId),
                food: getPlayerModeFood(playerId, 'combat-1'),
                lifecycle: gameState.getPlayerLifecycle?.(playerId),
                playerPassage: getPlayerPassage(playerId, gameState.getModeState()),
              });
            }
          } else {
            for (const [playerId, food] of Object.entries(result.offers)) {
              io.to(`player:${playerId}`).emit('feeding:food', {
                modeId: 'feeding-2',
                food,
                passage: gameState.getModeState().passage,
              });
            }
          }
          acknowledge({
            ok: true,
            changed: result.changed || modeId === 'combat-1',
            offers: result.offers,
            progress: result.progress,
            ...(modeId === 'combat-1'
              ? { combatEncounter: gameState.cloneCombatEncounter() }
              : {}),
          });
          return;
        }

        const previousFeedingState = gameState.getFeedingState();
        const previousPlayerStates = typeof gameState.getPlayerRunSnapshot === 'function'
          ? new Map(gameState.getDashboardState().players.map((player) => [
            player.playerId,
            gameState.getPlayerRunSnapshot(player.playerId),
          ]))
          : null;
        const food = gameState.chooseFoodForFeeding();
        if (!food) {
          acknowledge({ ok: false, error: 'no_food_available' });
          return;
        }
        for (const player of gameState.getDashboardState().players) {
          if (player.status === 'joined'
            && playerHasStartedRun(player.playerId)
            && playerIsAlive(player.playerId)) {
            gameState.setPlayerPendingFood(player.playerId, 'feeding-1', food);
          }
        }
        const progress = gameState.getFeedingProgress();

        try {
          await saveGameState(gameState.getPersistentState());
        } catch (error) {
          gameState.restoreFeedingState(previousFeedingState);
          if (previousPlayerStates) {
            for (const [playerId, previousState] of previousPlayerStates) {
              gameState.restorePlayerRunSnapshot(playerId, previousState);
            }
          }
          console.error(`[Game ${gameState.gameID}] Unable to persist feeding selection.`, error);
          acknowledge({ ok: false, error: 'state_save_failed' });
          return;
        }

        io.to('dashboard:admins').emit('dashboard:feeding-food', { food, progress });
        for (const player of gameState.getDashboardState().players) {
          if (player.status === 'joined'
            && playerHasStartedRun(player.playerId)
            && playerIsAlive(player.playerId)) {
            io.to(`player:${player.playerId}`).emit('feeding:food', {
              modeId: 'feeding-1',
              food,
            });
          }
        }
        acknowledge({
          ok: true,
          food,
          foodSize: food.foodSize,
          progress,
        });
      };

      const pendingUpdate = gameStateWrites.then(startFeeding, startFeeding);
      gameStateWrites = pendingUpdate.catch(() => {});
      await pendingUpdate;
    });

    // Start a fresh game after dashboard authentication, clearing all claims.
    socket.on('game:new', async (acknowledge) => {
      if (typeof acknowledge !== 'function') return;
      if (!socket.data.dashboardAuthenticated) {
        acknowledge({ ok: false, error: 'unauthorized' });
        return;
      }
      if (gameResetInProgress) {
        acknowledge({ ok: false, error: 'reset_in_progress' });
        return;
      }
      if (typeof readGameDataFromGSheet !== 'function') {
        acknowledge({ ok: false, error: 'sync_unavailable' });
        return;
      }
      if (typeof saveGameState !== 'function') {
        acknowledge({ ok: false, error: 'state_save_unavailable' });
        return;
      }

      gameResetInProgress = true;
      await gameStateWrites;
      let refreshedGameData;
      try {
        const sheetData = await readGameDataFromGSheet();
        refreshedGameData = {
          players: gameState.normalizePlayers(sheetData?.players),
          foodDatabase: gameState.normalizeFoodDatabase(sheetData?.foodDatabase),
          feedingTwoFoodDatabase: gameState.normalizeFoodDatabase(
            sheetData?.feedingTwoFoodDatabase,
          ),
          fishPartsDatabase: gameState.normalizeFishPartsDatabase(
            sheetData?.fishPartsDatabase,
          ),
        };
      } catch (error) {
        console.error(`[Game ${gameState.gameID}] Unable to reload game data from Google Sheets.`, error);
        gameResetInProgress = false;
        acknowledge({ ok: false, error: 'sync_failed' });
        return;
      }

      const joinedPlayerIds = gameState.getDashboardState().players
        .filter((player) => player.status === 'joined')
        .map((player) => player.playerId);
      const previousState = gameState.getPersistentState();
      let newStateSaved = false;

      try {
        gameState.startNewGame(
          refreshedGameData.players,
          refreshedGameData.foodDatabase,
          refreshedGameData.feedingTwoFoodDatabase,
          refreshedGameData.fishPartsDatabase,
        );
        const state = gameState.getDashboardState();
        await saveGameState(gameState.getPersistentState());
        newStateSaved = true;
        stopEverything = false;
        playerPassagesBeforeStop.clear();
        for (const playerId of joinedPlayerIds) {
          const room = `player:${playerId}`;
          io.to(room).emit('game:reset', { gameID: state.gameID });
          await io.in(room).socketsLeave(room);
        }

        io.to('dashboard:admins').emit('dashboard:feeding-food', {
          food: null,
          progress: gameState.getFeedingProgress(),
        });
        io.to('dashboard:admins').emit('dashboard:holding', { held: false });
        io.to('dashboard:admins').emit('dashboard:mode-state', gameState.getModeState());
        io.to('dashboard:admins').emit('dashboard:state', state);
        console.info(`[Google Sheets] Sync successful for game ${state.gameID}: loaded ${state.players.length} player IDs, ${refreshedGameData.fishPartsDatabase.length} fish parts, ${refreshedGameData.foodDatabase.length} Feeding 1 foods, and ${refreshedGameData.feedingTwoFoodDatabase.length} Feeding 2 foods.`);
        console.info(`[Game ${state.gameID}] New game started with ${state.players.length} player IDs.`);
        acknowledge({ ok: true, state });
      } catch (error) {
        if (!newStateSaved) gameState.restorePersistentState(previousState);
        console.error(`[Game ${gameState.gameID}] Unable to reset player rooms after refreshing player IDs.`, error);
        acknowledge({ ok: false, error: 'reset_failed' });
      } finally {
        gameResetInProgress = false;
      }
    });

    // Validate a submitted Player ID and place the connection in that player's room.
    socket.on('game:join', async (payload, acknowledge) => {
      if (typeof acknowledge !== 'function') return;
      if (typeof saveGameState !== 'function') {
        acknowledge({ ok: false, error: 'state_save_unavailable' });
        return;
      }
      if (gameResetInProgress) {
        acknowledge({ ok: false, error: 'reset_in_progress' });
        return;
      }

      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        acknowledge({ ok: false, error: 'invalid_request' });
        return;
      }

      const requestedPlayerId = gameState.findPlayerId(payload.playerId);
      if (!requestedPlayerId) {
        acknowledge({ ok: false, error: 'invalid_player_id' });
        return;
      }

      if (joinedPlayerId && joinedPlayerId !== requestedPlayerId) {
        acknowledge({ ok: false, error: 'already_joined' });
        return;
      }

      const claim = gameState.claimPlayerId(requestedPlayerId, payload.playerToken);
      if (!claim.ok) {
        if (claim.error === 'invalid_player_token') {
          acknowledge({ ok: false, error: claim.error });
          return;
        }
        acknowledge({ ok: false, error: claim.error });
        return;
      }

      const previousFeedingTwoState = typeof gameState.getFeedingTwoState === 'function'
        ? gameState.getFeedingTwoState()
        : null;
      try {
        await socket.join(`player:${claim.playerId}`);
        if (!gameState.markPlayerConnected(claim.playerId, claim.playerToken, socket.id)) {
          await socket.leave(`player:${claim.playerId}`);
          if (claim.newlyClaimed) {
            gameState.releasePlayerClaim(claim.playerId, claim.playerToken, socket.id);
          }
          acknowledge({ ok: false, error: 'join_failed' });
          return;
        }
        joinedPlayerId = claim.playerId;
        joinedPlayerToken = claim.playerToken;
        const modeBeforeJoinSave = gameState.getModeState?.();
        if (claim.newlyClaimed
          && modeBeforeJoinSave?.id === 'feeding-2'
          && playerHasStartedRun(claim.playerId)
          && playerIsAlive(claim.playerId)) {
          gameState.offerFeedingTwoFood(claim.playerId);
        }
        try {
          await saveGameState(gameState.getPersistentState());
        } catch (error) {
          if (claim.newlyClaimed && previousFeedingTwoState) {
            gameState.restoreFeedingTwoState(previousFeedingTwoState);
          }
          if (claim.newlyClaimed) {
            gameState.releasePlayerClaim(claim.playerId, claim.playerToken, socket.id);
          } else {
            gameState.markPlayerDisconnected(claim.playerId, claim.playerToken, socket.id);
          }
          joinedPlayerId = null;
          joinedPlayerToken = null;
          try {
            await socket.leave(`player:${claim.playerId}`);
          } catch (leaveError) {
            console.error(`[Game ${gameState.gameID}] Unable to leave player room after state-save failure.`, leaveError);
          }
          console.error(`[Game ${gameState.gameID}] Unable to persist player ID ${claim.playerId} claim.`, error);
          acknowledge({ ok: false, error: 'state_save_failed' });
          io.to('dashboard:admins').emit('dashboard:state', gameState.getDashboardState());
          return;
        }
        if (claim.newlyClaimed) {
          console.info(`[Game ${gameState.gameID}] Player ID ${claim.playerId} claimed by socket ${socket.id}.`);
        } else {
          console.info(`[Game ${gameState.gameID}] Player ID ${claim.playerId} reconnected on socket ${socket.id}.`);
        }
        const mode = typeof gameState.getModeState === 'function'
          ? { mode: gameState.getModeState() }
          : {};
        const lifecycle = gameState.getPlayerLifecycle?.(claim.playerId);
        const playerPassage = mode.mode
          ? getPlayerPassage(claim.playerId, mode.mode)
          : undefined;
        if (stopEverything && !playerPassagesBeforeStop.has(claim.playerId)) {
          playerPassagesBeforeStop.set(
            claim.playerId,
            playerPassage || '00-Enter-Name',
          );
        }
        const passageForJoin = stopEverything ? '00-Holding' : playerPassage;
        const currentFood = lifecycle?.hasStartedRun && !lifecycle.alive
          ? lifecycle.deathCause === 'eating' ? lifecycle.deathFood : null
          : getPlayerModeFood(claim.playerId, mode.mode?.id);
        acknowledge({
          ok: true,
          gameID: gameState.gameID,
          playerId: claim.playerId,
          playerToken: claim.playerToken,
          variables: gameState.getPlayerVariables(claim.playerId),
          currentFood,
          ...(lifecycle ? { lifecycle, playerPassage: passageForJoin } : {}),
          ...(stopEverything
            ? { holding: true, playerPassage: '00-Holding' }
            : {}),
          ...(gameState.getPlayerCombatState?.(claim.playerId)
            ? { combat: gameState.getPlayerCombatState(claim.playerId) }
            : {}),
          ...mode,
        });
        io.to('dashboard:admins').emit('dashboard:state', gameState.getDashboardState());
      } catch (error) {
        if (claim.newlyClaimed && previousFeedingTwoState) {
          gameState.restoreFeedingTwoState(previousFeedingTwoState);
        }
        if (claim.newlyClaimed) {
          gameState.releasePlayerClaim(claim.playerId, claim.playerToken, socket.id);
        } else {
          gameState.markPlayerDisconnected(claim.playerId, claim.playerToken, socket.id);
        }
        joinedPlayerId = null;
        joinedPlayerToken = null;
        try {
          await socket.leave(`player:${claim.playerId}`);
        } catch (leaveError) {
          console.error(`[Game ${gameState.gameID}] Unable to leave player room after join failure.`, leaveError);
        }
        console.error(`[Game ${gameState.gameID}] Unable to join player ID ${claim.playerId} for socket ${socket.id}.`, error);
        acknowledge({ ok: false, error: 'join_failed' });
      }
    });

    // Clear this socket's old game association after it receives a reset notice.
    socket.on('game:reset:ack', async () => {
      if (!joinedPlayerId) return;

      try {
        await socket.leave(`player:${joinedPlayerId}`);
        joinedPlayerId = null;
        joinedPlayerToken = null;
      } catch (error) {
        console.error(`[Game ${gameState.gameID}] Unable to remove reset socket ${socket.id} from its player room.`, error);
      }
    });

    // Log why this client's connection ended for server-side diagnostics.
    socket.on('disconnect', (reason) => {
      if (joinedPlayerId
        && gameState.markPlayerDisconnected(joinedPlayerId, joinedPlayerToken, socket.id)) {
        io.to('dashboard:admins').emit('dashboard:state', gameState.getDashboardState());
      }
      console.info(`[Game ${gameState.gameID}] [Socket.IO] Client disconnected: ${socket.id} (${reason}).`);
    });
  });
}

module.exports = registerSocketHandlers;
