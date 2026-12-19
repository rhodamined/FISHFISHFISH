const test = require('node:test');
const assert = require('node:assert/strict');
const registerSocketHandlers = require('./socket_handlers');
const { defaults: playerVariableDefaults } = require('../shared/player-variables');

const registerHandlers = (
  io,
  gameState,
  readGameData,
  saveState = async () => {},
  dashboardConfig = { version: 1, statusDisplayMode: 'full' },
  saveDashboardConfig = async () => {},
) => (
  registerSocketHandlers(
    io,
    gameState,
    readGameData,
    saveState,
    dashboardConfig,
    saveDashboardConfig,
  )
);

class TestSocket {
  constructor() {
    this.id = 'test-socket';
    this.handlers = new Map();
    this.rooms = new Set();
    this.emitted = [];
    this.data = {};
  }

  on(event, handler) {
    this.handlers.set(event, handler);
  }

  emit(event, payload) {
    this.emitted.push({ event, payload });
  }

  async join(room) {
    this.rooms.add(room);
  }

  async leave(room) {
    this.rooms.delete(room);
  }
}

test('acknowledges valid Player IDs and rejects invalid IDs', async () => {
  let onConnection;
  const emittedByServer = [];
  const io = {
    on: (event, handler) => {
      assert.equal(event, 'connection');
      onConnection = handler;
    },
    to: (room) => ({
      emit: (event, payload) => emittedByServer.push({ room, event, payload }),
    }),
  };
  const gameState = {
    gameID: 'ABC123',
    findPlayerId: (code) => code === 'FISH1' ? 'FISH1' : null,
    claimPlayerId: (code, token) => code === 'FISH1'
      ? { ok: true, playerId: code, playerToken: token || 'player-1', newlyClaimed: !token }
      : { ok: false, error: 'invalid_player_id' },
    markPlayerConnected: () => true,
    markPlayerDisconnected: () => true,
    getPersistentState: () => ({ version: 1, gameID: 'ABC123', players: [] }),
    getPlayerVariables: () => ({
      name: 'nobody',
      strength: 5,
      speed: 5,
      size: 1,
      status: 'welcome',
    }),
    getCurrentFood: () => ({
      name: 'Seaweed',
      foodSize: 1,
      speedModifier: 1,
      strengthModifier: 0,
      mutationModifier: 0,
      flavorText: 'A crisp bite.',
    }),
    getDashboardState: () => ({
      gameID: 'ABC123',
      players: [{
        playerId: 'FISH1',
        cardState: 'welcome',
        playerName: '',
        playerVariableStatus: 'welcome',
        status: 'joined',
        connectionStatus: 'connected',
      }],
    }),
  };
  const socket = new TestSocket();

  registerHandlers(io, gameState);
  onConnection(socket);
  assert.deepEqual(socket.emitted[0], {
    event: 'server:ready',
    payload: { connected: true, gameID: 'ABC123' },
  });

  let response;
  await socket.handlers.get('game:join')({ playerId: 'FISH1' }, (result) => {
    response = result;
  });
  assert.deepEqual(response, {
    ok: true,
    gameID: 'ABC123',
    playerId: 'FISH1',
    playerToken: 'player-1',
    variables: {
      name: 'nobody',
      strength: 5,
      speed: 5,
      size: 1,
      status: 'welcome',
    },
    currentFood: {
      name: 'Seaweed',
      foodSize: 1,
      speedModifier: 1,
      strengthModifier: 0,
      mutationModifier: 0,
      flavorText: 'A crisp bite.',
    },
  });
  assert.equal(socket.rooms.has('player:FISH1'), true);
  assert.deepEqual(emittedByServer.at(-1), {
    room: 'dashboard:admins',
    event: 'dashboard:state',
    payload: {
      gameID: 'ABC123',
      players: [{
        playerId: 'FISH1',
        cardState: 'welcome',
        playerName: '',
        playerVariableStatus: 'welcome',
        status: 'joined',
        connectionStatus: 'connected',
      }],
    },
  });

  await socket.handlers.get('game:join')({ playerId: 'invalid' }, (result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'invalid_player_id' });
  assert.equal(socket.rooms.has('player:FISH1'), true);
});

test('resolves food on the server, routes death, and keeps dead players out of new modes', async () => {
  let onConnection;
  const broadcasts = [];
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: (room) => ({
      emit: (event, payload) => broadcasts.push({ room, event, payload }),
    }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  const food = {
    name: 'Sharp Kelp',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: -5,
    mutationModifier: 2,
    flavorText: 'A dangerous bite.',
  };
  gameState.startNewGame(['FISH1'], [food], [food]);
  const player = new TestSocket();
  const dashboard = new TestSocket();
  const savedStates = [];
  registerHandlers(io, gameState, undefined, async (state) => {
    savedStates.push(state);
  });

  {
    let onConnection;
    const broadcasts = [];
    const io = {
      on: (_event, handler) => { onConnection = handler; },
      to: (room) => ({
        emit: (event, payload) => broadcasts.push({ room, event, payload }),
      }),
    };
    const GameState = require('./classes/game_state');
    const gameState = new GameState();
    const playerIds = ['FISH1', 'FISH2', 'FISH3', 'FISH4'];
    const feedingTwoFoods = [1, 2].flatMap((foodSize) => (
      playerIds.map((playerId) => ({
        name: `${playerId} food ${foodSize}`,
        foodSize,
        speedModifier: 0,
        strengthModifier: 0,
        mutationModifier: 0,
        flavorText: '',
      }))
    ));
    gameState.startNewGame(playerIds, [], feedingTwoFoods);
    const playerSockets = new Map();
    const saveStates = [];
    let failNextSave = false;
    registerHandlers(io, gameState, undefined, async (state) => {
      if (failNextSave) {
        failNextSave = false;
        throw new Error('disk unavailable');
      }
      saveStates.push(state);
    });
    for (const [index, playerId] of playerIds.entries()) {
      const socket = new TestSocket();
      playerSockets.set(playerId, socket);
      onConnection(socket);
      let response;
      await socket.handlers.get('game:join')({ playerId }, (result) => {
        response = result;
      });
      assert.equal(response.ok, true);
      await socket.handlers.get('player:run:start')({ name: `Fish${index + 1}` }, (result) => {
        response = result;
      });
      assert.equal(response.ok, true);
    }

    const dashboard = new TestSocket();
    onConnection(dashboard);
    await dashboard.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});
    let response;
    const previousFeedingTwoState = gameState.getFeedingTwoState();
    failNextSave = true;
    await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'combat-1' }, (result) => {
      response = result;
    });
    assert.deepEqual(response, { ok: false, error: 'state_save_failed' });
    assert.equal(gameState.getModeState().id, 'character-selection');
    assert.equal(gameState.cloneCombatEncounter(), null);
    assert.deepEqual(gameState.getFeedingTwoState(), previousFeedingTwoState);

    await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'combat-1' }, (result) => {
      response = result;
    });
    assert.equal(response.ok, true);
    assert.equal(response.mode.hasFeedingControl, true);
    assert.ok(response.combatEncounter);
    const firstEncounter = response.combatEncounter;
    const zeroCombatChanges = { strength: 0, speed: 0, mutation: 0, size: 0 };
    const combatEntryEvent = broadcasts.find((event) => (
      event.event === 'game:mode:changed'
      && event.room === `player:${firstEncounter.predatorId}`
    ));
    assert.equal(combatEntryEvent.payload.lifecycle.lastActionResult.action, 'combat');
    assert.deepEqual(
      combatEntryEvent.payload.lifecycle.lastActionResult.changes,
      zeroCombatChanges,
    );
    const firstRoles = gameState.getDashboardState().players
      .filter((player) => player.combatRole);
    const firstOffers = gameState.getDashboardState().players
      .filter((player) => player.feedingTwoOffer);
    assert.equal(firstRoles.length, 2);
    assert.equal(firstOffers.length, 2);
    assert.notEqual(firstEncounter.predatorId, firstEncounter.preyId);

    const predatorSocket = playerSockets.get(firstEncounter.predatorId);
    failNextSave = true;
    await predatorSocket.handlers.get('player:combat:choose')({
      encounterId: firstEncounter.id,
      choice: 'gulp',
    }, (result) => {
      response = result;
    });
    assert.deepEqual(response, { ok: false, error: 'state_save_failed' });
    assert.equal(gameState.getPlayerCombatState(firstEncounter.predatorId).ownChoice, null);

    await predatorSocket.handlers.get('player:combat:choose')({
      encounterId: firstEncounter.id,
      choice: 'gulp',
    }, (result) => {
      response = result;
    });
    assert.equal(response.resolved, false);

    await dashboard.handlers.get('dashboard:feeding-time')((result) => {
      response = result;
    });
    assert.equal(response.ok, true);
    assert.equal(response.changed, true);
    assert.notEqual(response.combatEncounter.id, firstEncounter.id);
    assert.equal(response.progress.clicksAtSize, 1);
    for (const playerId of [
      response.combatEncounter.predatorId,
      response.combatEncounter.preyId,
    ]) {
      const roundEvent = broadcasts
        .filter((event) => (
          event.event === 'game:combat:round'
          && event.room === `player:${playerId}`
        ))
        .at(-1);
      assert.equal(roundEvent.payload.lifecycle.lastActionResult.action, 'combat');
      assert.deepEqual(roundEvent.payload.lifecycle.lastActionResult.changes, zeroCombatChanges);
    }
    assert.ok(broadcasts.some((event) => (
      event.event === 'game:combat:round'
      && event.room === `player:${firstEncounter.preyId}`
    )));

    let staleChoice;
    await playerSockets.get(firstEncounter.preyId).handlers.get('player:combat:choose')({
      encounterId: firstEncounter.id,
      choice: 'fight',
    }, (result) => {
      staleChoice = result;
    });
    assert.deepEqual(staleChoice, { ok: false, error: 'combat_encounter_unavailable' });

    const currentEncounter = response.combatEncounter;
    await playerSockets.get(currentEncounter.predatorId).handlers.get('player:combat:choose')({
      encounterId: currentEncounter.id,
      choice: 'hear-it-out',
    }, (result) => {
      response = result;
    });
    assert.equal(response.resolved, false);
    await playerSockets.get(currentEncounter.preyId).handlers.get('player:combat:choose')({
      encounterId: currentEncounter.id,
      choice: 'flee',
    }, (result) => {
      response = result;
    });
    assert.equal(response.resolved, true);
    assert.equal(response.combat.outcome, 'escaped');
    assert.deepEqual(response.lifecycle.lastActionResult.changes, zeroCombatChanges);
    const predatorResolutionEvent = broadcasts.find((event) => (
      event.event === 'game:combat:resolved'
      && event.room === `player:${currentEncounter.predatorId}`
    ));
    assert.equal(
      predatorResolutionEvent.payload.lifecycle.lastActionResult.changes.strength,
      -1,
    );
    assert.ok(broadcasts.some((event) => (
      event.event === 'game:combat:resolved'
      && event.room === `player:${currentEncounter.predatorId}`
    )));
    assert.ok(!broadcasts.some((event) => (
      event.event === 'game:combat:resolved'
      && event.room === `player:${currentEncounter.preyId}`
    )));
    assert.equal(response.passage, '04-Combat-Hear-It-Out-Flee-001');

    const nonCombatantId = playerIds.find((playerId) => (
      playerId !== currentEncounter.predatorId && playerId !== currentEncounter.preyId
    ));
    const pendingFood = gameState.getPlayerPendingFood(nonCombatantId).food;
    await playerSockets.get(nonCombatantId).handlers.get('player:food:resolve')({
      action: 'eat',
      food: pendingFood,
    }, (result) => {
      response = result;
    });
    assert.equal(response.ok, true);
    assert.equal(response.passage, '03-Ate-It');
    assert.ok(saveStates.at(-1).combatEncounter);
  }
  onConnection(player);
  onConnection(dashboard);
  let response;
  let playerToken;
  await player.handlers.get('game:join')({ playerId: 'FISH1' }, (result) => {
    response = result;
    playerToken = result.playerToken;
  });
  await player.handlers.get('player:run:start')({ name: 'Fin' }, (result) => {
    response = result;
  });
  assert.equal(response.passage, '01-Fish-001');

  await dashboard.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});
  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'feeding-1' }, () => {});
  await player.handlers.get('player:food:resolve')({ action: 'eat', food }, (result) => {
    response = result;
  });
  assert.deepEqual({
    ok: response.ok,
    passage: response.passage,
    dead: response.dead,
    strength: response.variables.strength,
    mutation: response.variables.mutation,
    runs: response.lifecycle.runs,
  }, {
    ok: true,
    passage: '01-Death-By-Eating',
    dead: true,
    strength: 0,
    mutation: 2,
    runs: [{ name: 'Fin', foodsEaten: [{ name: 'Sharp Kelp', foodSize: 1 }] }],
  });
  assert.deepEqual(response.lifecycle.lastActionResult.changes, {
    strength: -playerVariableDefaults.strength,
    speed: food.speedModifier,
    mutation: food.mutationModifier,
    size: 0,
  });
  assert.equal(savedStates.at(-1).players[0].lifeState.alive, false);
  assert.equal(gameState.getDashboardState().players[0].dead, true);

  await player.handlers.get('player:food:resolve')({ action: 'eat', food }, (result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'player_not_alive' });

  const playerModeEventsBeforeTransition = broadcasts.filter((event) => (
    event.room === 'player:FISH1' && event.event === 'game:mode:changed'
  )).length;
  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'feeding-2' }, () => {});
  assert.equal(
    broadcasts.filter((event) => (
      event.room === 'player:FISH1' && event.event === 'game:mode:changed'
    )).length,
    playerModeEventsBeforeTransition,
  );

  player.handlers.get('disconnect')('transport close');
  const reconnect = new TestSocket();
  onConnection(reconnect);
  await reconnect.handlers.get('game:join')({
    playerId: 'FISH1',
    playerToken,
  }, (result) => {
    response = result;
  });
  assert.equal(response.playerPassage, '01-Death-By-Eating');
  assert.deepEqual(response.currentFood, food);
  assert.deepEqual(response.lifecycle.lastActionResult.changes, {
    strength: -playerVariableDefaults.strength,
    speed: food.speedModifier,
    mutation: food.mutationModifier,
    size: 0,
  });
  assert.deepEqual(response.lifecycle.runs, [
    { name: 'Fin', foodsEaten: [{ name: 'Sharp Kelp', foodSize: 1 }] },
  ]);
  assert.equal(response.variables.strength, 0);

  await reconnect.handlers.get('player:run:prepare')((result) => {
    response = result;
  });
  assert.equal(response.ok, true);
  assert.equal(response.passage, '03-Food-001');
  assert.equal(response.lifecycle.needsName, false);
  assert.equal(response.variables.name, 'Fin 2');
  assert.equal(response.variables.strength, playerVariableDefaults.strength);
  assert.equal(gameState.getDashboardState().players[0].dead, undefined);
  assert.ok(broadcasts.some(({ room, event, payload }) => (
    room === 'dashboard:admins'
      && event === 'dashboard:state'
      && payload.players[0].dead === undefined
  )));

  assert.equal(response.currentFood.name, 'Sharp Kelp');
  assert.equal(gameState.getDashboardState().players[0].dead, undefined);
});

test('persists retry mutations before acknowledgement and rolls them back on save failure', async () => {
  let onConnection;
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: () => ({ emit: () => {} }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  const food = {
    name: 'Puffer',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: -20,
    mutationModifier: 10,
    flavorText: '',
  };
  gameState.startNewGame(['FISH1'], [food], [food], [{
    part: 'fin',
    defaultCount: 1,
    minimumMutationScore: 0,
    mutationWeight: 1,
    minChange: 1,
    maxChange: 1,
  }]);
  const player = new TestSocket();
  let failNextSave = false;
  registerHandlers(io, gameState, undefined, async () => {
    if (failNextSave) {
      failNextSave = false;
      throw new Error('disk unavailable');
    }
  });
  onConnection(player);

  let response;
  await player.handlers.get('game:join')({ playerId: 'FISH1' }, (result) => {
    response = result;
  });
  await player.handlers.get('player:run:start')({ name: 'Fin' }, (result) => {
    response = result;
  });
  gameState.setMode('feeding-1');
  const offeredFood = gameState.chooseFoodForFeeding();
  gameState.setPlayerPendingFood('FISH1', 'feeding-1', offeredFood);
  await player.handlers.get('player:food:resolve')({
    action: 'eat',
    food: offeredFood,
  }, (result) => {
    response = result;
  });
  assert.equal(response.dead, true);

  const stateBeforeRetry = gameState.getPersistentState();
  failNextSave = true;
  await player.handlers.get('player:run:prepare')((result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'state_save_failed' });
  assert.deepEqual(gameState.getPersistentState(), stateBeforeRetry);

  await player.handlers.get('player:run:prepare')((result) => {
    response = result;
  });
  assert.equal(response.ok, true);
  assert.equal(response.lifecycle.lastActionResult.action, 'mutation');
  assert.deepEqual(response.lifecycle.lastActionResult.partChanges, [{
    part: 'fin',
    before: 1,
    delta: response.lifecycle.parts[0].count - 1,
    after: response.lifecycle.parts[0].count,
  }]);
  assert.deepEqual(
    response.lifecycle.parts.map(({ part, count }) => ({ part, count })),
    gameState.getPersistentState().players[0].lifeState.parts,
  );
});

test('only the joined player can persist and broadcast initialized variables', async () => {
  let onConnection;
  const broadcasts = [];
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: (room) => ({
      emit: (event, payload) => broadcasts.push({ room, event, payload }),
    }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(['FISH1', 'FISH2']);
  const socket = new TestSocket();
  const savedStates = [];
  registerHandlers(io, gameState, undefined, async (state) => {
    savedStates.push(state);
  });
  onConnection(socket);

  let response;
  const variables = {
    name: 'Ada Lovelace',
    strength: 3,
    speed: 5,
    size: 1,
    mutation: 0,
    status: 'ready',
  };
  await socket.handlers.get('player:variables:update')({ variables }, (result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'not_joined' });

  await socket.handlers.get('game:join')({ playerId: 'FISH1' }, () => {});
  await socket.handlers.get('player:variables:update')({ variables }, (result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: true });
  assert.deepEqual(gameState.getPlayerVariables('FISH1'), variables);
  assert.equal(gameState.getDashboardState().players[0].playerName, 'Ada Lovelace');
  assert.deepEqual(savedStates.at(-1).players[0].variables, variables);
  assert.equal(broadcasts.at(-1).room, 'dashboard:admins');
  assert.equal(broadcasts.at(-1).event, 'dashboard:state');

  await socket.handlers.get('player:variables:update')({
    variables: { ...variables, name: 'x'.repeat(81) },
  }, (result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'invalid_player_variables' });
  assert.equal(gameState.getDashboardState().players[0].playerName, 'Ada Lovelace');
});

test('authenticated feeding time sends each food in database order without repeats', async () => {
  let onConnection;
  const broadcasts = [];
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: (room) => ({
      emit: (event, payload) => broadcasts.push({ room, event, payload }),
    }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  const foods = Array.from({ length: 10 }, (_, index) => ({
    name: `Food ${index + 1}`,
    foodSize: index + 1,
    speedModifier: 0,
    strengthModifier: index,
    mutationModifier: 0,
    flavorText: `Flavor ${index + 1}`,
  }));
  gameState.startNewGame(['FISH1', 'FISH2'], foods);
  const savedStates = [];
  const registerPlayer = new TestSocket();
  registerPlayer.id = 'player-socket';
  registerHandlers(io, gameState, undefined, async (state) => {
    savedStates.push(state);
  });
  onConnection(registerPlayer);
  await registerPlayer.handlers.get('game:join')({ playerId: 'FISH1' }, () => {});
  await registerPlayer.handlers.get('player:run:start')({ name: 'Ada' }, () => {});

  const dashboard = new TestSocket();
  dashboard.id = 'dashboard-socket';
  onConnection(dashboard);
  let response;
  await dashboard.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});
  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'feeding-1' }, (result) => {
    response = result;
  });
  assert.equal(response.ok, true);
  assert.deepEqual(response.food, foods[0]);
  assert.deepEqual(response.progress, { index: 1, total: foods.length });
  assert.equal(savedStates.at(-1).modeId, 'feeding-1');
  assert.equal(savedStates.at(-1).nextFoodIndex, 1);

  for (let index = 1; index < foods.length; index += 1) {
    await dashboard.handlers.get('dashboard:feeding-time')((result) => {
      response = result;
    });
    assert.equal(response.ok, true);
    assert.deepEqual(response.food, foods[index]);
    assert.equal(response.foodSize, foods[index].foodSize);
    assert.deepEqual(response.progress, { index: index + 1, total: foods.length });
    assert.deepEqual(savedStates.at(-1).currentFood, foods[index]);
    assert.equal(savedStates.at(-1).nextFoodIndex, index + 1);
  }
  assert.ok(broadcasts.some(({ room, event, payload }) => (
    room === 'player:FISH1' && event === 'feeding:food'
      && payload.food.name === foods[9].name
  )));
  assert.equal(broadcasts.some(({ room, event }) => (
    room === 'player:FISH2' && event === 'feeding:food'
  )), false);

  await dashboard.handlers.get('dashboard:feeding-time')((result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'no_food_available' });
  assert.equal(savedStates.at(-1).nextFoodIndex, foods.length);
  assert.equal(gameState.getCurrentFood().name, foods.at(-1).name);
});

test('Feeding 2 assigns an initial offer on entry, advances unique offers by size, and handles late joins', async () => {
  let onConnection;
  const broadcasts = [];
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: (room) => ({
      emit: (event, payload) => broadcasts.push({ room, event, payload }),
    }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  const food = (name, foodSize) => ({
    name,
    foodSize,
    speedModifier: 0,
    strengthModifier: 0,
    mutationModifier: 0,
    flavorText: `${name} flavor`,
  });
  gameState.startNewGame(
    ['FISH1', 'FISH2', 'FISH3'],
    [],
    [food('Small A', 1), food('Small B', 1), food('Large A', 2), food('Large B', 2)],
  );
  const savedStates = [];
  registerHandlers(io, gameState, undefined, async (state) => {
    savedStates.push(state);
  });

  const playerOne = new TestSocket();
  const playerTwo = new TestSocket();
  const dashboard = new TestSocket();
  onConnection(playerOne);
  onConnection(playerTwo);
  onConnection(dashboard);
  await playerOne.handlers.get('game:join')({ playerId: 'FISH1' }, () => {});
  await playerTwo.handlers.get('game:join')({ playerId: 'FISH2' }, () => {});
  await playerOne.handlers.get('player:run:start')({ name: 'One' }, () => {});
  await playerTwo.handlers.get('player:run:start')({ name: 'Two' }, () => {});
  await dashboard.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});

  let response;
  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'feeding-2' }, (result) => {
    response = result;
  });
  assert.equal(response.mode.passage, '03-Food-001');
  assert.equal(response.mode.hasFeedingControl, true);
  const initialOffers = {
    FISH1: gameState.getPlayerFeedingTwoFood('FISH1'),
    FISH2: gameState.getPlayerFeedingTwoFood('FISH2'),
  };
  assert.ok(initialOffers.FISH1);
  assert.ok(initialOffers.FISH2);
  assert.deepEqual(response.offers, initialOffers);
  assert.deepEqual(savedStates.at(-1).feedingTwoState.offers, {
    FISH1: gameState.feedingTwoFoodDatabase.findIndex((entry) => (
      entry.name === initialOffers.FISH1.name
    )),
    FISH2: gameState.feedingTwoFoodDatabase.findIndex((entry) => (
      entry.name === initialOffers.FISH2.name
    )),
  });
  assert.ok(broadcasts.some(({ room, event, payload }) => (
    room === 'player:FISH1'
      && event === 'game:mode:changed'
      && payload.mode.id === 'feeding-2'
      && payload.food.name === initialOffers.FISH1.name
  )));

  const offersByPlayer = {
    FISH1: [initialOffers.FISH1.name],
    FISH2: [initialOffers.FISH2.name],
  };
  for (let click = 0; click < 2; click += 1) {
    await dashboard.handlers.get('dashboard:feeding-time')((result) => {
      response = result;
    });
    assert.equal(response.ok, true);
    for (const [playerId, offer] of Object.entries(response.offers)) {
      offersByPlayer[playerId].push(offer.name);
    }
    assert.equal(response.progress.currentFoodSize, click === 0 ? 1 : 2);
    assert.deepEqual(savedStates.at(-1).feedingTwoState.offers, {
      FISH1: gameState.feedingTwoFoodDatabase.findIndex((entry) => (
        entry.name === offersByPlayer.FISH1.at(-1)
      )),
      FISH2: gameState.feedingTwoFoodDatabase.findIndex((entry) => (
        entry.name === offersByPlayer.FISH2.at(-1)
      )),
    });
  }
  assert.equal(new Set(offersByPlayer.FISH1).size, 2);
  assert.equal(new Set(offersByPlayer.FISH2).size, 2);
  assert.ok(broadcasts.some(({ room, event, payload }) => (
    room === 'player:FISH1'
      && event === 'feeding:food'
      && payload.modeId === 'feeding-2'
      && payload.food.name === gameState.getPlayerFeedingTwoFood('FISH1').name
  )));

  let lateJoinResponse;
  const playerThree = new TestSocket();
  onConnection(playerThree);
  await playerThree.handlers.get('game:join')({ playerId: 'FISH3' }, (result) => {
    lateJoinResponse = result;
  });
  assert.equal(lateJoinResponse.mode.id, 'feeding-2');
  assert.equal(lateJoinResponse.playerPassage, '00-Enter-Name');
  await playerThree.handlers.get('player:run:start')({ name: 'Three' }, (result) => {
    lateJoinResponse = result;
  });
  assert.equal(lateJoinResponse.passage, '03-Food-001');
  assert.equal(lateJoinResponse.currentFood.foodSize, 2);
  assert.deepEqual(
    gameState.getPlayerFeedingTwoFood('FISH3'),
    lateJoinResponse.currentFood,
  );

  await dashboard.handlers.get('dashboard:feeding-time')((result) => {
    response = result;
  });
  await dashboard.handlers.get('dashboard:feeding-time')((result) => {
    response = result;
  });
  assert.equal(response.progress.complete, true);
  const completedState = gameState.getPersistentState();
  await dashboard.handlers.get('dashboard:feeding-time')((result) => {
    response = result;
  });
  assert.deepEqual(response, {
    ok: true,
    changed: false,
    exhausted: true,
    progress: gameState.getFeedingTwoProgress(),
  });
  assert.deepEqual(gameState.getPersistentState(), completedState);
});

test('restores Feeding 2 offers and size progress when saving an offer fails', async () => {
  let onConnection;
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: () => ({ emit: () => {} }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(['FISH1'], [], [{
    name: 'Pearl',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: 0,
    mutationModifier: 0,
    flavorText: 'Sweet.',
  }]);
  const player = new TestSocket();
  let failOfferSave = false;
  const dashboard = new TestSocket();
  registerHandlers(io, gameState, undefined, async () => {
    if (failOfferSave) throw new Error('disk unavailable');
  });
  onConnection(player);
  onConnection(dashboard);
  await player.handlers.get('game:join')({ playerId: 'FISH1' }, () => {});
  await player.handlers.get('player:run:start')({ name: 'Pearl' }, () => {});
  await dashboard.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});
  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'feeding-2' }, () => {});

  const previousState = gameState.getPersistentState();
  failOfferSave = true;
  let response;
  await dashboard.handlers.get('dashboard:feeding-time')((result) => {
    response = result;
  });

  assert.deepEqual(response, { ok: false, error: 'state_save_failed' });
  assert.deepEqual(gameState.getPersistentState(), previousState);
});

test('rolls back initial Feeding 2 offers when saving mode entry fails', async () => {
  let onConnection;
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: () => ({ emit: () => {} }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(['FISH1'], [], [{
    name: 'Pearl',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: 0,
    mutationModifier: 0,
    flavorText: 'Sweet.',
  }]);
  const player = new TestSocket();
  const dashboard = new TestSocket();
  let failModeSave = false;
  registerHandlers(io, gameState, undefined, async () => {
    if (failModeSave) throw new Error('disk unavailable');
  });
  onConnection(player);
  onConnection(dashboard);
  await player.handlers.get('game:join')({ playerId: 'FISH1' }, () => {});
  await player.handlers.get('player:run:start')({ name: 'Pearl' }, () => {});
  await dashboard.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});
  const stateBeforeEntry = gameState.getPersistentState();

  let response;
  failModeSave = true;
  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'feeding-2' }, (result) => {
    response = result;
  });

  assert.deepEqual(response, { ok: false, error: 'state_save_failed' });
  const rolledBackState = gameState.getPersistentState();
  assert.equal(rolledBackState.modeId, stateBeforeEntry.modeId);
  assert.deepEqual(rolledBackState.feedingTwoState, stateBeforeEntry.feedingTwoState);
  assert.equal(gameState.getPlayerFeedingTwoFood('FISH1'), null);
});

test('mode changes are validated, persisted, broadcast, and lock character selection', async () => {
  let onConnection;
  const broadcasts = [];
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: (room) => ({
      emit: (event, payload) => broadcasts.push({ room, event, payload }),
    }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  const foods = [{
    name: 'Kelp',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: 1,
    mutationModifier: 0,
    flavorText: 'A crisp bite.',
  }];
  gameState.startNewGame(['FISH1', 'FISH2'], foods);
  const savedStates = [];
  const playerSocket = new TestSocket();
  const dashboard = new TestSocket();
  registerHandlers(io, gameState, undefined, async (state) => {
    savedStates.push(state);
  });
  onConnection(playerSocket);
  onConnection(dashboard);
  await playerSocket.handlers.get('game:join')({ playerId: 'FISH1' }, () => {});
  await playerSocket.handlers.get('player:run:start')({ name: 'Ada' }, () => {});
  await dashboard.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});

  let response;
  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'unknown' }, (result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'invalid_mode' });

  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'feeding-1' }, (result) => {
    response = result;
  });
  assert.equal(response.ok, true);
  assert.equal(response.changed, true);
  assert.deepEqual(response.food, foods[0]);
  assert.equal(savedStates.at(-1).modeId, 'feeding-1');
  assert.equal(savedStates.at(-1).characterSelectionLocked, true);
  assert.ok(broadcasts.some(({ room, event, payload }) => (
    room === 'player:FISH1'
      && event === 'game:mode:changed'
      && payload.mode.id === 'feeding-1'
      && payload.food.name === foods[0].name
  )));
  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'feeding-1' }, (result) => {
    response = result;
  });
  assert.equal(response.changed, false);
  assert.deepEqual(response.food, foods[0]);
  assert.equal(gameState.getPersistentState().nextFoodIndex, 1);

  const reconnectingPlayer = new TestSocket();
  onConnection(reconnectingPlayer);
  await reconnectingPlayer.handlers.get('game:join')({ playerId: 'FISH2' }, (result) => {
    response = result;
  });
  assert.equal(response.mode.id, 'feeding-1');
  assert.equal(response.mode.passage, '02-Food-001');
  assert.deepEqual(response.currentFood, foods[0]);

  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'feeding-2' }, (result) => {
    response = result;
  });
  assert.equal(response.ok, true);
  assert.equal(response.food, null);
  assert.equal(gameState.getCurrentFood(), null);
  assert.equal(gameState.getPersistentState().nextFoodIndex, 0);

  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'character-selection' }, (result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'character_selection_locked' });

  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'feeding-1' }, (result) => {
    response = result;
  });
  assert.equal(response.ok, true);
  assert.deepEqual(response.food, foods[0]);
  assert.equal(gameState.getPersistentState().nextFoodIndex, 1);
});

test('restores the previous mode and feeding list when saving a mode change fails', async () => {
  let onConnection;
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: () => ({ emit: () => {} }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(['FISH1'], [{
    name: 'Kelp',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: 0,
    mutationModifier: 0,
    flavorText: 'A crisp bite.',
  }]);
  const previousState = gameState.getPersistentState();
  const dashboard = new TestSocket();
  registerHandlers(io, gameState, undefined, async () => {
    throw new Error('disk unavailable');
  });
  onConnection(dashboard);
  await dashboard.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});

  let response;
  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'feeding-1' }, (result) => {
    response = result;
  });

  assert.deepEqual(response, { ok: false, error: 'state_save_failed' });
  assert.deepEqual(gameState.getPersistentState(), previousState);
});

test('feeding time requires dashboard authentication and the active Feeding 1 mode', async () => {
  let onConnection;
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: () => ({ emit: () => {} }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(['FISH1'], []);
  const dashboard = new TestSocket();
  registerHandlers(io, gameState);
  onConnection(dashboard);

  let response;
  await dashboard.handlers.get('dashboard:feeding-time')((result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'unauthorized' });

  await dashboard.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});
  await dashboard.handlers.get('dashboard:feeding-time')((result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'mode_not_active' });

  await dashboard.handlers.get('dashboard:mode:set')({ modeId: 'feeding-1' }, (result) => {
    response = result;
  });
  assert.equal(response.ok, true);
  assert.equal(response.food, null);
  await dashboard.handlers.get('dashboard:feeding-time')((result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'no_food_available' });
});

test('restores player variables when the JSON-state save fails', async () => {
  let onConnection;
  const broadcasts = [];
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: (room) => ({
      emit: (event, payload) => broadcasts.push({ room, event, payload }),
    }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(['FISH1']);
  const socket = new TestSocket();
  let saveCount = 0;
  registerHandlers(io, gameState, undefined, async () => {
    saveCount += 1;
    if (saveCount > 1) throw new Error('disk unavailable');
  });
  onConnection(socket);
  await socket.handlers.get('game:join')({ playerId: 'FISH1' }, () => {});
  const broadcastCountAfterJoin = broadcasts.length;

  let response;
  await socket.handlers.get('player:variables:update')({
    variables: {
      name: 'Unsaved',
      strength: 2,
      speed: 3,
      status: 'ready',
    },
  }, (result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'state_save_failed' });
  assert.deepEqual(gameState.getPlayerVariables('FISH1'), {
    name: '',
    strength: playerVariableDefaults.strength,
    speed: playerVariableDefaults.speed,
    size: 1,
    mutation: 0,
    status: 'welcome',
  });
  assert.equal(broadcasts.length, broadcastCountAfterJoin);
});

test('prevents one socket from joining a second Player ID', async () => {
  let onConnection;
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: () => ({ emit: () => {} }),
  };
  const gameState = {
    gameID: 'ABC123',
    findPlayerId: (code) => code,
    claimPlayerId: (code, token) => ({
      ok: true,
      playerId: code,
      playerToken: token || code,
      newlyClaimed: !token,
    }),
    markPlayerConnected: () => true,
    markPlayerDisconnected: () => true,
    getPersistentState: () => ({ version: 1, gameID: 'ABC123', players: [] }),
    getPlayerVariables: () => ({
      name: 'nobody',
      strength: 5,
      speed: 5,
      size: 1,
      status: 'welcome',
    }),
    getCurrentFood: () => null,
    getDashboardState: () => ({ gameID: 'ABC123', players: [] }),
  };
  const socket = new TestSocket();

  registerHandlers(io, gameState);
  onConnection(socket);
  const join = socket.handlers.get('game:join');

  await join({ playerId: 'FISH1' }, () => {});
  let response;
  await join({ playerId: 'FISH2' }, (result) => {
    response = result;
  });

  assert.equal(socket.rooms.has('player:FISH1'), true);
  assert.equal(socket.rooms.has('player:FISH2'), false);
  assert.deepEqual(response, { ok: false, error: 'already_joined' });
});

test('rejects a second socket trying to claim an occupied Player ID', async () => {
  const GameState = require('./classes/game_state');
  let onConnection;
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: () => ({ emit: () => {} }),
  };
  const gameState = new GameState();
  gameState.startNewGame(Array.from({ length: 10 }, (_, index) => `FISH${index + 1}`));
  registerHandlers(io, gameState);

  const firstSocket = new TestSocket();
  const secondSocket = new TestSocket();
  onConnection(firstSocket);
  onConnection(secondSocket);

  let firstResponse;
  let secondResponse;
  await firstSocket.handlers.get('game:join')({ playerId: 'FISH1' }, (response) => {
    firstResponse = response;
  });
  await secondSocket.handlers.get('game:join')({ playerId: 'FISH1' }, (response) => {
    secondResponse = response;
  });

  assert.equal(firstResponse.ok, true);
  assert.deepEqual(secondResponse, { ok: false, error: 'player_id_taken' });
  assert.equal(firstSocket.rooms.has('player:FISH1'), true);
  assert.equal(secondSocket.rooms.has('player:FISH1'), false);
});

test('sends a dashboard snapshot to dashboard subscribers', async () => {
  let onConnection;
  const io = { on: (_event, handler) => { onConnection = handler; } };
  const state = {
    gameID: 'ABC123',
    players: [{ playerId: 'FISH1', status: 'available', connectionStatus: 'not joined' }],
  };
  const gameState = {
    gameID: 'ABC123',
    getDashboardState: () => state,
    getCurrentFood: () => null,
    getFeedingProgress: () => ({ index: 0, total: 0 }),
    getModeOptions: () => [{ id: 'character-selection', label: 'Character Selection' }],
    getModeState: () => ({
      id: 'character-selection',
      label: 'Character Selection',
      passage: null,
      infoText: null,
      hasFeedingControl: false,
      characterSelectionLocked: false,
    }),
    findPlayerId: () => null,
    claimPlayerId: () => ({ ok: false, error: 'invalid_player_id' }),
  };
  const socket = new TestSocket();

  registerHandlers(io, gameState);
  onConnection(socket);
  await socket.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});
  socket.handlers.get('dashboard:subscribe')();

  assert.deepEqual(socket.emitted.slice(-6), [
    { event: 'dashboard:state', payload: state },
    { event: 'dashboard:status-style', payload: { mode: 'full' } },
    {
      event: 'dashboard:feeding-food',
      payload: { food: null, progress: { index: 0, total: 0 } },
    },
    { event: 'dashboard:mode-options', payload: gameState.getModeOptions() },
    { event: 'dashboard:mode-state', payload: gameState.getModeState() },
    { event: 'dashboard:holding', payload: { held: false } },
  ]);
});

test('loads and persists the authenticated dashboard status display preference', async () => {
  let onConnection;
  const broadcasts = [];
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: (room) => ({
      emit: (event, payload) => broadcasts.push({ room, event, payload }),
    }),
  };
  const dashboardConfig = { version: 1, statusDisplayMode: 'dots' };
  const savedConfigs = [];
  const gameState = {
    gameID: 'ABC123',
    getDashboardState: () => ({ gameID: 'ABC123', players: [] }),
    getCurrentFood: () => null,
    getFeedingProgress: () => ({ index: 0, total: 0 }),
    getModeOptions: () => [{ id: 'character-selection', label: 'Character Selection' }],
    getModeState: () => ({
      id: 'character-selection',
      label: 'Character Selection',
      passage: null,
      infoText: null,
      hasFeedingControl: false,
      characterSelectionLocked: false,
    }),
    findPlayerId: () => null,
    claimPlayerId: () => ({ ok: false, error: 'invalid_player_id' }),
  };
  const socket = new TestSocket();
  registerHandlers(io, gameState, undefined, undefined, dashboardConfig, async (config) => {
    savedConfigs.push(config);
  });
  onConnection(socket);
  await socket.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});

  socket.handlers.get('dashboard:subscribe')();
  assert.ok(socket.emitted.some((entry) => JSON.stringify(entry) === JSON.stringify({
    event: 'dashboard:status-style',
    payload: { mode: 'dots' },
  })));

  let response;
  await socket.handlers.get('dashboard:status-style:set')({ mode: 'hidden' }, (result) => {
    response = result;
  });

  assert.deepEqual(response, { ok: true, mode: 'hidden' });
  assert.deepEqual(savedConfigs, [{ version: 1, statusDisplayMode: 'hidden' }]);
  assert.equal(dashboardConfig.statusDisplayMode, 'hidden');
  assert.deepEqual(broadcasts.at(-1), {
    room: 'dashboard:admins',
    event: 'dashboard:status-style',
    payload: { mode: 'hidden' },
  });
});

test('rejects unauthorized dashboard preference changes and preserves config on save failure', async () => {
  let onConnection;
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: () => ({ emit: () => {} }),
  };
  const dashboardConfig = { version: 1, statusDisplayMode: 'full' };
  const gameState = {
    gameID: 'ABC123',
    getDashboardState: () => ({ gameID: 'ABC123', players: [] }),
    getCurrentFood: () => null,
    findPlayerId: () => null,
    claimPlayerId: () => ({ ok: false, error: 'invalid_player_id' }),
  };
  const socket = new TestSocket();
  registerHandlers(io, gameState, undefined, undefined, dashboardConfig, async () => {
    throw new Error('disk unavailable');
  });
  onConnection(socket);

  let response;
  await socket.handlers.get('dashboard:status-style:set')({ mode: 'hidden' }, (result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'unauthorized' });

  await socket.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});
  await socket.handlers.get('dashboard:status-style:set')({ mode: 'hidden' }, (result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'config_save_failed' });
  assert.equal(dashboardConfig.statusDisplayMode, 'full');
});

test('updates authenticated dashboard room on join and disconnect', async () => {
  let onConnection;
  const broadcasts = [];
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: (room) => ({
      emit: (event, payload) => broadcasts.push({ room, event, payload }),
    }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(Array.from({ length: 10 }, (_, index) => `FISH${index + 1}`));
  const socket = new TestSocket();
  registerHandlers(io, gameState);
  onConnection(socket);

  let response;
  await socket.handlers.get('game:join')({ playerId: 'FISH1' }, (result) => {
    response = result;
  });
  assert.equal(response.ok, true);
  assert.equal(broadcasts.at(-1).room, 'dashboard:admins');
  assert.equal(broadcasts.at(-1).payload.players[0].status, 'joined');
  assert.equal(broadcasts.at(-1).payload.players[0].connectionStatus, 'connected');

  socket.handlers.get('disconnect')('transport close');
  assert.equal(broadcasts.at(-1).payload.players[0].status, 'joined');
  assert.equal(broadcasts.at(-1).payload.players[0].connectionStatus, 'disconnected');
});

test('requires dashboard authentication to subscribe or start a new game', async () => {
  let onConnection;
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: () => ({ emit: () => {} }),
    in: () => ({ socketsLeave: async () => {} }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(Array.from({ length: 10 }, (_, index) => `FISH${index + 1}`));
  const socket = new TestSocket();
  registerHandlers(io, gameState);
  onConnection(socket);

  let response;
  socket.handlers.get('dashboard:subscribe')((result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'unauthorized' });

  await socket.handlers.get('dashboard:authenticate')({ password: 'wrong' }, (result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'invalid_password' });

  socket.handlers.get('game:new')((result) => {
    response = result;
  });
  assert.deepEqual(response, { ok: false, error: 'unauthorized' });
});

test('authenticated new-game resets claims and notifies players', async () => {
  let onConnection;
  const roomNotifications = [];
  const broadcasts = [];
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: (room) => ({
      emit: (event, payload) => {
        if (room.startsWith('player:')) roomNotifications.push({ room, event, payload });
        else broadcasts.push({ room, event, payload });
      },
    }),
    in: () => ({ socketsLeave: async () => {} }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(Array.from({ length: 10 }, (_, index) => `FISH${index + 1}`));
  const playerSocket = new TestSocket();
  const adminSocket = new TestSocket();
  const refreshedPlayers = Array.from({ length: 11 }, (_, index) => `NEW${index + 1}`);
  const refreshedFood = [{
    name: 'Seaweed',
    foodSize: 2,
    speedModifier: 1,
    strengthModifier: 0,
    mutationModifier: 0,
    flavorText: 'A crisp bite.',
  }];
  const refreshedFeedingTwoFood = [{
    ...refreshedFood[0],
    name: 'Pearl',
  }];
  const refreshedFishParts = [{
    part: 'fin',
    defaultCount: 2,
    minimumMutationScore: 3,
    mutationWeight: 1,
    minChange: 1,
    maxChange: 2,
  }];
  const savedStates = [];
  registerHandlers(io, gameState, async () => ({
    players: refreshedPlayers,
    fishPartsDatabase: refreshedFishParts,
    foodDatabase: refreshedFood,
    feedingTwoFoodDatabase: refreshedFeedingTwoFood,
  }), async (state) => {
    savedStates.push(state);
  });
  onConnection(playerSocket);
  onConnection(adminSocket);

  const previousGameID = gameState.gameID;
  await playerSocket.handlers.get('game:join')({ playerId: 'FISH1' }, () => {});
  await adminSocket.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});

  let response;
  await adminSocket.handlers.get('game:new')((result) => {
    response = result;
  });

  assert.equal(response.ok, true);
  assert.match(response.state.gameID, /^[A-Z0-9]{6}$/);
  assert.notEqual(response.state.gameID, previousGameID);
  assert.equal(response.state.players[0].status, 'available');
  assert.equal(response.state.players[0].connectionStatus, 'not joined');
  assert.equal(response.state.players.length, 11);
  assert.equal(response.state.players[0].playerId, 'NEW1');
  assert.deepEqual(savedStates.at(-1).foodDatabase, refreshedFood);
  assert.equal(savedStates[0].players[0].cardState, 'welcome');
  assert.equal(savedStates.at(-1).players[0].cardState, 'available');
  assert.deepEqual(savedStates.at(-1).feedingTwoFoodDatabase, refreshedFeedingTwoFood);
  assert.deepEqual(savedStates.at(-1).fishPartsDatabase, refreshedFishParts);
  assert.deepEqual(savedStates.at(-1).players[0].lifeState.parts, [{ part: 'fin', count: 2 }]);
  assert.deepEqual(savedStates.at(-1).players[0].variables, {
    name: 'nobody',
    strength: playerVariableDefaults.strength,
    speed: playerVariableDefaults.speed,
    size: 1,
    mutation: 0,
    status: 'welcome',
  });
  assert.deepEqual(roomNotifications, [{
    room: 'player:FISH1',
    event: 'game:reset',
    payload: { gameID: response.state.gameID },
  }]);
  assert.equal(broadcasts.at(-1).room, 'dashboard:admins');
  assert.equal(broadcasts.at(-1).event, 'dashboard:state');
});

test('does not replace the active game when saving a new game fails', async () => {
  let onConnection;
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: () => ({ emit: () => {} }),
    in: () => ({ socketsLeave: async () => {} }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(['FISH1']);
  const previousState = gameState.getPersistentState();
  const adminSocket = new TestSocket();
  registerHandlers(
    io,
    gameState,
    async () => ({
      players: ['NEW1'],
      fishPartsDatabase: [],
      foodDatabase: [],
      feedingTwoFoodDatabase: [],
    }),
    async () => { throw new Error('disk unavailable'); },
  );
  onConnection(adminSocket);
  await adminSocket.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});

  let response;
  await adminSocket.handlers.get('game:new')((result) => {
    response = result;
  });

  assert.deepEqual(response, { ok: false, error: 'reset_failed' });
  assert.deepEqual(gameState.getPersistentState(), previousState);
});

test('releases a newly claimed Player ID when saving the claim fails', async () => {
  let onConnection;
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: () => ({ emit: () => {} }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(['FISH1']);
  const socket = new TestSocket();
  registerHandlers(io, gameState, undefined, async () => {
    throw new Error('disk unavailable');
  });
  onConnection(socket);

  let response;
  await socket.handlers.get('game:join')({ playerId: 'FISH1' }, (result) => {
    response = result;
  });

  assert.deepEqual(response, { ok: false, error: 'state_save_failed' });
  assert.equal(socket.rooms.has('player:FISH1'), false);
  assert.equal(gameState.getDashboardState().players[0].status, 'available');
});

test('marks a reconnect disconnected when saving its claim fails', async () => {
  let onConnection;
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: () => ({ emit: () => {} }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(['FISH1']);
  gameState.restorePersistentState({
    version: 1,
    gameID: gameState.gameID,
    players: [{ playerId: 'FISH1', playerToken: 'existing-token' }],
  });
  const socket = new TestSocket();
  registerHandlers(io, gameState, undefined, async () => {
    throw new Error('disk unavailable');
  });
  onConnection(socket);

  await socket.handlers.get('game:join')({
    playerId: 'FISH1',
    playerToken: 'existing-token',
  }, () => {});

  assert.equal(socket.rooms.has('player:FISH1'), false);
  assert.deepEqual(gameState.getDashboardState().players[0], {
    playerId: 'FISH1',
    color: null,
    cardState: 'welcome',
    playerName: 'nobody',
    playerVariableStatus: 'welcome',
    status: 'joined',
    connectionStatus: 'disconnected',
  });
});

test('releases a new claim when joining its socket room fails', async () => {
  let onConnection;
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: () => ({ emit: () => {} }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(['FISH1']);
  const socket = new TestSocket();
  socket.join = async () => {
    throw new Error('room unavailable');
  };
  registerHandlers(io, gameState);
  onConnection(socket);

  let response;
  await socket.handlers.get('game:join')({ playerId: 'FISH1' }, (result) => {
    response = result;
  });

  assert.deepEqual(response, { ok: false, error: 'join_failed' });
  assert.equal(gameState.getDashboardState().players[0].status, 'available');
});

test('keeps the active game intact when refreshing codes fails', async () => {
  let onConnection;
  const roomNotifications = [];
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: (room) => ({
      emit: (event) => roomNotifications.push({ room, event }),
    }),
    in: () => ({ socketsLeave: async () => {} }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(Array.from({ length: 10 }, (_, index) => `FISH${index + 1}`));
  const adminSocket = new TestSocket();
  registerHandlers(io, gameState, async () => {
    throw new Error('Sheets unavailable');
  });
  onConnection(adminSocket);
  await adminSocket.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});

  let response;
  await adminSocket.handlers.get('game:new')((result) => {
    response = result;
  });

  assert.deepEqual(response, { ok: false, error: 'sync_failed' });
  assert.equal(gameState.findPlayerId('FISH1'), 'FISH1');
  assert.equal(gameState.getDashboardState().players.length, 10);
  assert.deepEqual(roomNotifications, []);
});

test('dashboard stop-everything redirects joined players, handles joins and reconnects, and restores saved passages', async () => {
  let onConnection;
  const roomEvents = [];
  const io = {
    on: (_event, handler) => { onConnection = handler; },
    to: (room) => ({
      emit: (event, payload) => roomEvents.push({ room, event, payload }),
    }),
  };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(['FISH1', 'FISH2', 'FISH3']);
  assert.equal(gameState.startPlayerRun('FISH2', 'Nemo').ok, true);

  const dashboard = new TestSocket();
  const playerOne = new TestSocket();
  const playerTwo = new TestSocket();
  playerOne.id = 'player-one';
  playerTwo.id = 'player-two';
  registerHandlers(io, gameState);
  onConnection(dashboard);
  onConnection(playerOne);
  onConnection(playerTwo);

  let response;
  await dashboard.handlers.get('dashboard:stop-everything:set')(
    { held: true },
    (result) => { response = result; },
  );
  assert.deepEqual(response, { ok: false, error: 'unauthorized' });

  await dashboard.handlers.get('dashboard:authenticate')(
    { password: 'jasper' },
    () => {},
  );

  const join = async (socket, playerId, playerToken) => {
    let joinResponse;
    await socket.handlers.get('game:join')(
      { playerId, ...(playerToken ? { playerToken } : {}) },
      (result) => { joinResponse = result; },
    );
    return joinResponse;
  };
  const firstJoin = await join(playerOne, 'FISH1');
  const secondJoin = await join(playerTwo, 'FISH2');
  assert.equal(firstJoin.ok, true);
  assert.equal(secondJoin.ok, true);

  const originalPassages = {
    FISH1: '00-Enter-Name',
    FISH2: gameState.getModeState().passage || '01-Fish-001',
  };
  await dashboard.handlers.get('dashboard:stop-everything:set')(
    { held: true },
    (result) => { response = result; },
  );
  assert.deepEqual(response, { ok: true, held: true });
  assert.deepEqual(
    roomEvents
      .filter(({ event }) => event === 'game:stop-everything')
      .map(({ room, payload }) => [room, payload]),
    [
      ['player:FISH1', { held: true, passage: '00-Holding' }],
      ['player:FISH2', { held: true, passage: '00-Holding' }],
    ],
  );

  const disconnected = playerTwo.handlers.get('disconnect');
  disconnected('client disconnect');
  const playerTwoReconnect = new TestSocket();
  playerTwoReconnect.id = 'player-two-reconnect';
  onConnection(playerTwoReconnect);
  const reconnectResponse = await join(
    playerTwoReconnect,
    'FISH2',
    secondJoin.playerToken,
  );
  assert.equal(reconnectResponse.ok, true);
  assert.equal(reconnectResponse.holding, true);
  assert.equal(reconnectResponse.playerPassage, '00-Holding');

  const playerThree = new TestSocket();
  playerThree.id = 'player-three';
  onConnection(playerThree);
  const lateJoinResponse = await join(playerThree, 'FISH3');
  assert.equal(lateJoinResponse.ok, true);
  assert.equal(lateJoinResponse.holding, true);
  assert.equal(lateJoinResponse.playerPassage, '00-Holding');

  assert.equal(gameState.setMode('feeding-1').ok, true);
  await dashboard.handlers.get('dashboard:stop-everything:set')(
    { held: false },
    (result) => { response = result; },
  );
  assert.deepEqual(response, { ok: true, held: false });

  const restoredPassages = roomEvents
    .filter(({ event, payload }) => (
      event === 'game:stop-everything' && payload?.held === false
    ))
    .map(({ room, payload }) => [room, payload.passage]);
  assert.deepEqual(restoredPassages, [
    ['player:FISH1', originalPassages.FISH1],
    ['player:FISH2', originalPassages.FISH2],
    ['player:FISH3', '00-Enter-Name'],
  ]);
});
