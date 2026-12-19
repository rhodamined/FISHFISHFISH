(() => {
  // Shared player defaults: keep StoryInit in client/project/twee/00-Start.twee
  // aligned (enforced by server/classes/game_state.test.js); server run resets
  // use these values, and the player/game-state catalogs document the contract.
  // `size` is fish size; food records use the separate `foodSize` field.
  const defaults = Object.freeze({
    name: 'nobody',
    strength: 3,
    speed: 3,
    size: 1,
    mutation: 0,
    status: 'welcome',
  });
  const contract = Object.freeze({
    defaults,
    keys: Object.freeze(Object.keys(defaults)),
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = contract;
  }
  globalThis.FishPlayerVariables = contract;
})();


(() => {
  const createSocketSyncCoordinator = ({ delay = 300 } = {}) => {
    if (!Number.isFinite(delay) || delay < 0) {
      throw new Error('Socket sync delay must be a non-negative number.');
    }

    const channels = new Map();

    const registerChannel = (name, { send, onError, onSuccess } = {}) => {
      if (typeof name !== 'string' || name.length === 0) {
        throw new Error('Socket sync channels require a name.');
      }
      if (channels.has(name)) {
        throw new Error(`Socket sync channel "${name}" is already registered.`);
      }
      if (typeof send !== 'function') {
        throw new Error(`Socket sync channel "${name}" requires a send function.`);
      }

      const state = {
        timer: null,
        pendingSnapshot: null,
        pendingKey: null,
        hasPending: false,
        inFlight: false,
        inFlightKey: null,
        failedSnapshot: null,
        failedKey: null,
        hasFailed: false,
        lastSavedKey: null,
      };

      const clearTimer = () => {
        if (state.timer !== null) {
          clearTimeout(state.timer);
          state.timer = null;
        }
      };

      const reportError = (error, response, snapshot) => {
        if (typeof onError === 'function') {
          onError(error, response, snapshot);
        } else {
          console.error(`Unable to sync socket channel "${name}".`, error);
        }
      };

      const dispatch = (retryFailed = false) => {
        if (state.inFlight) return;

        let snapshot;
        let snapshotKey;
        if (state.hasPending) {
          snapshot = state.pendingSnapshot;
          snapshotKey = state.pendingKey;
          state.pendingSnapshot = null;
          state.pendingKey = null;
          state.hasPending = false;
        } else if (retryFailed && state.hasFailed) {
          snapshot = state.failedSnapshot;
          snapshotKey = state.failedKey;
          state.failedSnapshot = null;
          state.failedKey = null;
          state.hasFailed = false;
        } else {
          return;
        }

        state.inFlight = true;
        state.inFlightKey = snapshotKey;
        const complete = (error, response) => {
          if (!state.inFlight) return;
          state.inFlight = false;
          state.inFlightKey = null;

          if (error || !response?.ok) {
            const syncError = error || new Error(response?.error || 'sync_rejected');
            if (!state.hasPending) {
              state.failedSnapshot = snapshot;
              state.failedKey = snapshotKey;
              state.hasFailed = true;
            }
            reportError(syncError, response, snapshot);
          } else {
            state.lastSavedKey = snapshotKey;
            state.failedSnapshot = null;
            state.failedKey = null;
            state.hasFailed = false;
            if (typeof onSuccess === 'function') onSuccess(response, snapshot);
          }

          if (state.hasPending && state.timer === null) dispatch();
        };

        try {
          send(snapshot, complete);
        } catch (error) {
          complete(error, null);
        }
      };

      const update = (snapshot) => {
        const snapshotKey = JSON.stringify(snapshot);
        if (snapshotKey === undefined) {
          throw new Error(`Socket sync channel "${name}" requires a JSON-serializable snapshot.`);
        }
        if (!state.hasPending && snapshotKey === state.lastSavedKey) return;
        if (!state.hasPending && state.inFlight && snapshotKey === state.inFlightKey) return;
        if (state.hasPending && snapshotKey === state.pendingKey) return;

        state.pendingSnapshot = snapshot;
        state.pendingKey = snapshotKey;
        state.hasPending = true;
        state.failedSnapshot = null;
        state.failedKey = null;
        state.hasFailed = false;
        clearTimer();
        state.timer = setTimeout(() => {
          state.timer = null;
          dispatch();
        }, delay);
      };

      const flush = () => {
        clearTimer();
        dispatch(true);
      };

      const cancel = () => {
        clearTimer();
        state.pendingSnapshot = null;
        state.pendingKey = null;
        state.hasPending = false;
        state.failedSnapshot = null;
        state.failedKey = null;
        state.hasFailed = false;
      };

      channels.set(name, { flush, cancel });
      return Object.freeze({ update, flush, cancel });
    };

    return Object.freeze({
      registerChannel,
      flushAll() {
        for (const channel of channels.values()) channel.flush();
      },
      cancelAll() {
        for (const channel of channels.values()) channel.cancel();
      },
    });
  };

  const api = Object.freeze({ createSocketSyncCoordinator });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  globalThis.FishSocketSyncCoordinator = api;
})();


(() => {
  // The shared contract is in shared/player-variables.js and is prepended by client/build.js.
  const playerVariableKeys = window.FishPlayerVariables.keys;
  // The reusable debounce/ack coordinator is bundled from src/modules/socket_sync_coordinator.js.

  // Update the story's connection indicator when it is present in the current passage.
  const setConnectionStatus = (message) => {
    const status = document.querySelector('[data-fish-connection]');
    if (status) status.textContent = message;
  };

  // Report the result of the most recent Player ID submission in the story.
  const setJoinStatus = (message) => {
    const status = document.querySelector('[data-game-join-status]');
    if (status) status.textContent = message;
  };

  if (typeof window.io !== 'function') {
    setConnectionStatus('Unable to load the game connection.');
    return;
  }

  const socket = window.io();
  const playerIdInput = () => document.querySelector('#game-join-form [name="playerId"]');
  const gameIdStorageKey = 'fishfishfish.gameID';
  let connectionCount = 0;
  let isHolding = false;
  let activeModeId = 'character-selection';
  let joinedPlayerId = sessionStorage.getItem('fishfishfish.playerId')
    || sessionStorage.getItem('fishfishfish.gameCode');
  let playerToken = sessionStorage.getItem('fishfishfish.playerToken');
  const syncCoordinator = window.FishSocketSyncCoordinator.createSocketSyncCoordinator({
    delay: 300,
  });
  const playerVariablesSync = syncCoordinator.registerChannel('player-variables', {
    send: (variables, acknowledge) => {
      socket.timeout(5000).emit('player:variables:update', { variables }, acknowledge);
    },
    onError: (error) => {
      console.error('[FISHFISHFISH] Unable to save player variables.', error);
      const status = document.querySelector('[data-player-sync-status]');
      if (status) status.textContent = 'Unable to save changes. Edit again to retry.';
    },
    onSuccess: () => {
      const status = document.querySelector('[data-player-sync-status]');
      if (status) status.textContent = '';
    },
  });

  const playPassage = (passage) => {
    if (typeof passage !== 'string' || (isHolding && passage !== '00-Holding')) return;
    window.SugarCube.Engine.play(passage);
  };

  const logGameIdEvaluation = (reason, details) => {
    console.info('[FISHFISHFISH] Game ID evaluation:', { reason, ...details });
  };

  const clearPlayerIdentity = () => {
    sessionStorage.removeItem('fishfishfish.gameCode');
    sessionStorage.removeItem('fishfishfish.playerId');
    sessionStorage.removeItem('fishfishfish.playerToken');
    joinedPlayerId = null;
    playerToken = null;
  };

  const restartForGame = (gameID, reason) => {
    const previousGameID = localStorage.getItem(gameIdStorageKey);
    logGameIdEvaluation('reinitializing SugarCube', {
      reason,
      previousGameID,
      newGameID: gameID,
    });
    localStorage.setItem(gameIdStorageKey, gameID);
    playerVariablesSync.cancel();
    clearPlayerIdentity();
    window.SugarCube.Engine.restart();
  };

  const getPlayerVariables = () => {
    const variables = window.SugarCube?.State?.variables;
    if (!variables) return null;

    return Object.fromEntries(playerVariableKeys.map((key) => [key, variables[key]]));
  };

  const syncPlayerVariables = () => {
    const variables = getPlayerVariables();
    if (!variables || !socket.connected || !joinedPlayerId || !playerToken) return;

    playerVariablesSync.update(variables);
  };

  const restorePlayerVariables = (variables) => {
    if (!variables || typeof variables !== 'object' || Array.isArray(variables)) return;
    Object.assign(
      window.SugarCube.State.variables,
      Object.fromEntries(playerVariableKeys.map((key) => [key, variables[key]])),
    );
  };

  const restorePlayerLifecycle = (lifecycle) => {
    if (!lifecycle || typeof lifecycle !== 'object') return;
    const variables = window.SugarCube?.State?.variables;
    if (!variables) return;
    if (Number.isInteger(lifecycle.mutation)) variables.mutation = lifecycle.mutation;
    variables.fishParts = Array.isArray(lifecycle.parts)
      ? lifecycle.parts.map((part) => ({ ...part }))
      : [];
    variables.deathCause = lifecycle.deathCause ?? null;
    variables.lastActionResult = lifecycle.lastActionResult
      ? {
        action: lifecycle.lastActionResult.action,
        food: lifecycle.lastActionResult.food
          ? { ...lifecycle.lastActionResult.food }
          : null,
        changes: { ...lifecycle.lastActionResult.changes },
        partChanges: Array.isArray(lifecycle.lastActionResult.partChanges)
          ? lifecycle.lastActionResult.partChanges.map((partChange) => ({ ...partChange }))
          : [],
      }
      : null;
    if (Array.isArray(lifecycle.runs)) {
      variables.runHistory = lifecycle.runs.map((run) => ({
        name: run.name,
        foodsEaten: [...run.foodsEaten],
      }));
    }
  };

  // Keep combat passage variables as a presentation-only copy of the server encounter.
  const restoreCombatState = (combat) => {
    const variables = window.SugarCube?.State?.variables;
    if (!variables) return;
    variables.combat = combat && typeof combat === 'object' ? { ...combat } : null;
    variables.otherFishName = combat?.role === 'predator' ? combat.preyName : '';
    variables.predator = combat?.predatorName || '';
    variables.preyName = combat?.preyName || '';
  };

  const showPlayerActionError = (message) => {
    const status = document.querySelector('[data-player-sync-status]');
    if (status) status.textContent = message;
  };

  const startRun = (name) => {
    if (!socket.connected || !joinedPlayerId || !playerToken) {
      showPlayerActionError('The server did not respond. Please try again.');
      return;
    }
    const normalizedName = typeof name === 'string' ? name.trim() : '';
    if (normalizedName === '' || normalizedName.length > 8) {
      showPlayerActionError('Hint: Enter a name!');
      document.querySelector('#player-name')?.focus();
      return;
    }

    socket.timeout(5000).emit('player:run:start', { name: normalizedName }, (timeoutError, response) => {
      if (timeoutError || !response?.ok) {
        showPlayerActionError(timeoutError
          ? 'The server did not respond. Please try again.'
          : response?.error === 'invalid_name'
            ? 'Hint: Enter a name!'
            : 'Error unknown.Please try again.');
        return;
      }

      restorePlayerVariables(response.variables);
      restorePlayerLifecycle(response.lifecycle);
      restoreCombatState(response.combat);
      window.SugarCube.State.variables.currentFood = response.currentFood ?? null;
      activeModeId = response.mode?.id || 'character-selection';
      playPassage(response.passage);
    });
  };

  const beginNewRun = () => {
    if (!socket.connected || !joinedPlayerId || !playerToken) {
      showPlayerActionError('The server did not respond. Please try again.');
      return;
    }
    socket.timeout(5000).emit('player:run:prepare', (timeoutError, response) => {
      if (timeoutError || !response?.ok) {
        showPlayerActionError(timeoutError
          ? 'The server did not respond. Please try again.'
          : 'Unable to start a new fish. Please try again.');
        return;
      }

      restorePlayerVariables(response.variables);
      restorePlayerLifecycle(response.lifecycle);
      restoreCombatState(response.combat);
      window.SugarCube.State.variables.currentFood = response.currentFood ?? null;
      activeModeId = response.mode?.id || 'character-selection';
      window.SugarCube.State.variables.newLifeNextPassage = response.passage;
      playPassage('01-Fish-New-Life');
    });
  };

  // Continue a generated-name retry into the mode passage selected by the server.
  const continueNewLife = () => {
    const variables = window.SugarCube?.State?.variables;
    const passage = variables?.newLifeNextPassage;
    if (typeof passage !== 'string' || passage === '') {
      showPlayerActionError('Unable to continue. Please reconnect to the game.');
      return;
    }
    variables.newLifeNextPassage = null;
    playPassage(passage);
  };

  const resolveFood = (action) => {
    if (!socket.connected || !joinedPlayerId || !playerToken) {
      showPlayerActionError('The server did not respond. Please try again.');
      return;
    }
    socket.timeout(5000).emit('player:food:resolve', {
      action,
      food: window.SugarCube.State.variables.currentFood,
    }, (timeoutError, response) => {
      if (timeoutError || !response?.ok) {
        showPlayerActionError(timeoutError
          ? 'The server did not respond. Please try again.'
          : response?.error === 'run_name_required'
            ? "Enter your fish's name before choosing food."
          : 'This food is no longer available. Wait for the next one.');
        return;
      }

      restorePlayerVariables(response.variables);
      restorePlayerLifecycle(response.lifecycle);
      window.SugarCube.State.variables.currentFood = response.food;
      playPassage(response.passage);
    });
  };

  // Submit one combat choice and navigate only after the server persists its response.
  const chooseCombatAction = (choice) => {
    const combat = window.SugarCube?.State?.variables?.combat;
    if (!socket.connected || !joinedPlayerId || !playerToken || !combat?.encounterId) {
      showPlayerActionError('The combat encounter is no longer available. Please wait for the next round.');
      return;
    }
    socket.timeout(5000).emit('player:combat:choose', {
      encounterId: combat.encounterId,
      choice,
    }, (timeoutError, response) => {
      if (timeoutError || !response?.ok) {
        showPlayerActionError(timeoutError
          ? 'The server did not respond. Please try again.'
          : 'Your combat choice could not be recorded. Wait for the next round.');
        return;
      }
      restorePlayerVariables(response.variables);
      restorePlayerLifecycle(response.lifecycle);
      restoreCombatState(response.combat);
      playPassage(response.passage);
    });
  };

  // Persist completion of a combat result before routing the participant onward.
  const continueCombat = () => {
    const combat = window.SugarCube?.State?.variables?.combat;
    if (!socket.connected || !joinedPlayerId || !playerToken || !combat?.encounterId) {
      showPlayerActionError('The combat result is no longer available. Please wait for the next round.');
      return;
    }
    socket.timeout(5000).emit('player:combat:continue', {
      encounterId: combat.encounterId,
    }, (timeoutError, response) => {
      if (timeoutError || !response?.ok) {
        showPlayerActionError(timeoutError
          ? 'The server did not respond. Please try again.'
          : 'Unable to continue. Please wait for the next round.');
        return;
      }
      restoreCombatState(response.combat);
      playPassage(response.passage);
    });
  };

  // Ask the server to validate a code and join its matching player room.
  const joinGame = (playerId) => {
    setJoinStatus('Checking Player ID...');
    const payload = { playerId };
    if (playerToken && joinedPlayerId === playerId.trim().toUpperCase()) {
      payload.playerToken = playerToken;
    }

    socket.timeout(5000).emit('game:join', payload, (timeoutError, response) => {
      if (timeoutError) {
        setJoinStatus('The server did not respond. Please try again.');
        return;
      }

      if (!response?.ok) {
        if (response?.error === 'invalid_player_token') {
          clearPlayerIdentity();
          setJoinStatus('The game has restarted. Please sign in with a Player ID again.');
          logGameIdEvaluation('reinitializing after rejected player token', {
            gameID: localStorage.getItem(gameIdStorageKey),
          });
          window.SugarCube.Engine.restart();
          return;
        }
        if (response?.error === 'player_id_taken') {
          const input = playerIdInput();
          if (input) {
            input.value = '';
            input.focus();
          }
          setJoinStatus('This code is taken. Please try a different one!');
          return;
        }
        setJoinStatus(response?.error === 'invalid_player_id'
          ? 'This code is not valid.'
          : 'Unable to join the game. Please try again.');
        return;
      }

      joinedPlayerId = response.playerId;
      playerToken = response.playerToken;
      isHolding = response.holding === true;
      if (typeof response.gameID === 'string') {
        const previousGameID = localStorage.getItem(gameIdStorageKey);
        logGameIdEvaluation('updating stored ID after successful player join', {
          previousGameID,
          serverGameID: response.gameID,
        });
        localStorage.setItem(gameIdStorageKey, response.gameID);
      }
      sessionStorage.setItem('fishfishfish.playerId', joinedPlayerId);
      sessionStorage.removeItem('fishfishfish.gameCode');
      sessionStorage.setItem('fishfishfish.playerToken', playerToken);
      restorePlayerVariables(response.variables);
      window.SugarCube.State.variables.currentFood = response.currentFood ?? null;
      activeModeId = response.mode?.id || 'character-selection';
      restorePlayerLifecycle(response.lifecycle);
      restoreCombatState(response.combat);
      setJoinStatus(`Joined as player ${response.playerId}.`);
      const playerPassage = response.playerPassage || response.mode?.passage;
      if (playerPassage) {
        playPassage(playerPassage);
        return;
      }

      const savedName = window.SugarCube.State.variables.name;
      const hasSavedName = typeof savedName === 'string'
        && savedName.trim() !== ''
        && savedName !== 'nobody';
      playPassage(hasSavedName ? '01-Fish-001' : '00-Enter-Name');
      const nameInput = document.querySelector('#player-name');
      if (nameInput) nameInput.value = savedName || '';
    });
  };

  document.addEventListener('input', (event) => {
    if (!(event.target instanceof HTMLInputElement) || event.target.id !== 'player-name') return;

    const name = event.target.value;
    const confirmation = document.querySelector('#name-confirmation');
    if (confirmation) {
      confirmation.classList.toggle('is-visible', name.trim().length > 3);
    }
    window.SugarCube.State.variables.name = name;
    syncPlayerVariables();
  });

  document.addEventListener('focusout', (event) => {
    if (event.target instanceof HTMLInputElement && event.target.id === 'player-name') {
      playerVariablesSync.flush();
    }
  });

  window.addEventListener('pagehide', () => playerVariablesSync.flush());

  if (window.jQuery) {
    window.jQuery(document).on(':passageinit', () => playerVariablesSync.flush());
    window.jQuery(document).on(':passageend', syncPlayerVariables);
  }

  socket.on('game:mode:changed', (payload) => {
    if (!payload?.mode || !window.SugarCube?.State?.variables) return;

    activeModeId = payload.mode.id;
    window.SugarCube.State.variables.currentFood = payload.food ?? null;
    restorePlayerLifecycle(payload.lifecycle);
    restoreCombatState(payload.combat);
    if (typeof payload.playerPassage === 'string') {
      playPassage(payload.playerPassage);
    } else if (typeof payload.mode.passage === 'string') {
      playPassage(payload.mode.passage);
    }
  });

  socket.on('feeding:food', (payload) => {
    if (payload?.modeId !== activeModeId
      || !['feeding-1', 'feeding-2'].includes(activeModeId)
      || !payload?.food
      || !window.SugarCube?.State?.variables) return;

    window.SugarCube.State.variables.currentFood = payload.food;
    const passage = payload.passage
      || (activeModeId === 'feeding-1' ? '02-Food-001' : '03-Food-001');
    playPassage(passage);
  });

  socket.on('game:combat:round', (payload) => {
    if (activeModeId !== 'combat-1' || !window.SugarCube?.State?.variables) return;
    window.SugarCube.State.variables.currentFood = payload.food ?? null;
    restorePlayerLifecycle(payload.lifecycle);
    restoreCombatState(payload.combat);
    if (typeof payload.playerPassage === 'string') {
      playPassage(payload.playerPassage);
    }
  });

  socket.on('game:combat:resolved', (payload) => {
    if (activeModeId !== 'combat-1' || !window.SugarCube?.State?.variables) return;
    restorePlayerVariables(payload.variables);
    restorePlayerLifecycle(payload.lifecycle);
    restoreCombatState(payload.combat);
    if (typeof payload.passage === 'string') {
      playPassage(payload.passage);
    }
  });

  socket.on('game:stop-everything', (payload) => {
    if (payload?.held === true) {
      isHolding = true;
      playPassage('00-Holding');
    } else if (payload?.held === false && typeof payload.passage === 'string') {
      isHolding = false;
      playPassage(payload.passage);
    }
  });

  // Show the pending state while Socket.IO establishes or restores a connection.
  socket.on('connect', () => {
    connectionCount += 1;
    logGameIdEvaluation(connectionCount === 1 ? 'initial socket connection' : 'socket reconnection', {
      connectionCount,
      storedGameID: localStorage.getItem(gameIdStorageKey),
    });
    setConnectionStatus('Connected to game server.');
  });
  // Mark the client ready only after the server's initial handshake event arrives.
  socket.on('server:ready', (payload) => {
    if (typeof payload?.gameID !== 'string') {
      logGameIdEvaluation('server:ready received without a valid Game ID', {
        storedGameID: localStorage.getItem(gameIdStorageKey),
        receivedGameID: payload?.gameID ?? null,
      });
      setConnectionStatus('Unable to verify the current game.');
      return;
    }

    const previousGameID = localStorage.getItem(gameIdStorageKey);
    const connectionReason = connectionCount > 1 ? 'server:ready after socket reconnection' : 'initial server:ready';
    logGameIdEvaluation(connectionReason, {
      previousGameID,
      serverGameID: payload.gameID,
      result: previousGameID && previousGameID !== payload.gameID
        ? 'game ID mismatch'
        : previousGameID ? 'game ID matches' : 'no previous game ID',
    });
    if (previousGameID && previousGameID !== payload.gameID) {
      restartForGame(payload.gameID, 'server Game ID mismatch');
      return;
    }

    localStorage.setItem(gameIdStorageKey, payload.gameID);
    setConnectionStatus('Connected to game server.');
    if (joinedPlayerId) joinGame(joinedPlayerId);
  });
  // Reflect connection loss; Socket.IO will continue attempting reconnection.
  socket.on('disconnect', () => setConnectionStatus('Disconnected from game server.'));
  // Surface connection failures in the story instead of leaving the status stale.
  socket.on('connect_error', () => setConnectionStatus('Unable to connect to game server.'));

  // Clear a player's saved identity and return them to the join form after a new game starts.
  socket.on('game:reset', (payload) => {
    if (typeof payload?.gameID !== 'string') {
      logGameIdEvaluation('game:reset received without a valid Game ID', {
        storedGameID: localStorage.getItem(gameIdStorageKey),
      });
      setJoinStatus('A new game has started. Please reload to continue.');
      return;
    }

    socket.emit('game:reset:ack');
    playerVariablesSync.cancel();
    restartForGame(payload.gameID, 'server game:reset event');
    activeModeId = 'character-selection';
  });

  // Delegate submit handling so the form continues to work after SugarCube redraws passages.
  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;

    if (form.id === 'player-name-form') {
      event.preventDefault();
      startRun(window.SugarCube?.State?.variables?.name);
      return;
    }

    if (form.id !== 'game-join-form') return;

    event.preventDefault();
    const playerId = form.elements.namedItem('playerId')?.value;
    if (typeof playerId !== 'string' || playerId.trim() === '') {
      setJoinStatus('Enter a player ID to continue.');
      return;
    }
    if (!socket.connected) {
      setJoinStatus('Not connected to the game server. Please try again.');
      return;
    }

    joinGame(playerId);
  });

  window.FishGame = Object.freeze({
    socket,
    syncPlayerVariables,
    startRun,
    beginNewRun,
    continueNewLife,
    resolveFood,
    chooseCombatAction,
    continueCombat,
  });
})();
