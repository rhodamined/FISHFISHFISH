const test = require('node:test');
const assert = require('node:assert/strict');
const registerSocketHandlers = require('./socket_handlers');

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
      strength: 1,
      speed: 1,
      status: 'init',
    }),
    getCurrentFood: () => ({
      name: 'Seaweed',
      size: 1,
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
      strength: 1,
      speed: 1,
      status: 'init',
    },
    currentFood: {
      name: 'Seaweed',
      size: 1,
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

test('authenticated feeding time advances size after five clicks without repeating food', async () => {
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
    size: index < 5 ? 1 : 2,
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

  const dashboard = new TestSocket();
  dashboard.id = 'dashboard-socket';
  onConnection(dashboard);
  let response;
  await dashboard.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});
  await dashboard.handlers.get('dashboard:feeding-time')((result) => {
    response = result;
  });
  assert.equal(response.ok, true);
  assert.equal(response.size, 1);
  const servedFoods = [response.food];
  assert.deepEqual(savedStates.at(-1).currentFood, response.food);

  for (let click = 1; click < 5; click += 1) {
    await dashboard.handlers.get('dashboard:feeding-time')((result) => {
      response = result;
    });
    assert.equal(response.ok, true);
    assert.equal(response.size, 1);
    servedFoods.push(response.food);
  }
  assert.equal(new Set(servedFoods.map((food) => food.name)).size, 5);

  await dashboard.handlers.get('dashboard:feeding-time')((result) => {
    response = result;
  });
  assert.equal(response.ok, true);
  assert.equal(response.size, 2);
  assert.equal(servedFoods.some((food) => food.name === response.food.name), false);
  assert.deepEqual(savedStates.at(-1).currentFood, response.food);
  assert.ok(broadcasts.some(({ room, event, payload }) => (
    room === 'player:FISH1' && event === 'feeding:started'
      && payload.food.name === response.food.name
      && payload.size === 2
  )));
  assert.equal(broadcasts.some(({ room, event }) => (
    room === 'player:FISH2' && event === 'feeding:started'
  )), false);
});

test('feeding time requires dashboard authentication and an eligible food item', async () => {
  let onConnection;
  const io = { on: (_event, handler) => { onConnection = handler; } };
  const GameState = require('./classes/game_state');
  const gameState = new GameState();
  gameState.startNewGame(['FISH1'], [{
    name: 'Big kelp',
    size: 2,
    speedModifier: 0,
    strengthModifier: 0,
    mutationModifier: 0,
    flavorText: 'Too big.',
  }]);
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
  assert.deepEqual(response, {
    ok: false,
    error: 'no_food_available',
    size: 1,
    feedingClickCount: 1,
  });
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
    strength: 1,
    speed: 1,
    status: 'init',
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
      strength: 1,
      speed: 1,
      status: 'init',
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
    findPlayerId: () => null,
    claimPlayerId: () => ({ ok: false, error: 'invalid_player_id' }),
  };
  const socket = new TestSocket();

  registerHandlers(io, gameState);
  onConnection(socket);
  await socket.handlers.get('dashboard:authenticate')({ password: 'jasper' }, () => {});
  socket.handlers.get('dashboard:subscribe')();

  assert.deepEqual(socket.emitted.slice(-3), [
    { event: 'dashboard:state', payload: state },
    { event: 'dashboard:status-style', payload: { mode: 'full' } },
    { event: 'dashboard:feeding-food', payload: { food: null } },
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
    size: 2,
    speedModifier: 1,
    strengthModifier: 0,
    mutationModifier: 0,
    flavorText: 'A crisp bite.',
  }];
  const savedStates = [];
  registerHandlers(io, gameState, async () => ({
    players: refreshedPlayers,
    foodDatabase: refreshedFood,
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
  assert.deepEqual(savedStates.at(-1).players[0].variables, {
    name: 'nobody',
    strength: 1,
    speed: 1,
    status: 'init',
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
    async () => ({ players: ['NEW1'], foodDatabase: [] }),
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
