const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const GameState = require('./game_state');
const { defaults: playerVariableDefaults } = require('../../shared/player-variables');

const codes = Array.from({ length: 10 }, (_, index) => `FISH${index + 1}`);

function createCombatGame() {
  const gameState = new GameState();
  gameState.startNewGame(['FISH1', 'FISH2']);
  const claims = {};
  for (const playerId of ['FISH1', 'FISH2']) {
    claims[playerId] = gameState.claimPlayerId(playerId);
    gameState.startPlayerRun(playerId, playerId === 'FISH1' ? 'Fin' : 'Gill');
  }
  gameState.setMode('combat-1');
  const encounter = gameState.startCombatRound(['FISH1', 'FISH2']);
  return { gameState, claims, encounter };
}

function setCombatStats(gameState, claims, playerId, { strength, speed }) {
  const variables = gameState.getPlayerVariables(playerId);
  gameState.setPlayerVariables(playerId, claims[playerId].playerToken, {
    ...variables,
    strength,
    speed,
  });
}

test('keeps SugarCube StoryInit player variables aligned with the shared contract', () => {
  const storyInit = fs.readFileSync(
    path.resolve(__dirname, '../../client/project/twee/00-Start.twee'),
    'utf8',
  );

  for (const [key, value] of Object.entries(playerVariableDefaults)) {
    const sugarCubeValue = typeof value === 'string' ? JSON.stringify(value) : String(value);
    assert.ok(
      storyInit.includes(`<<set $${key} to ${sugarCubeValue}>>`),
      `StoryInit must initialize $${key} to ${sugarCubeValue}`,
    );
  }
});

test('migrates legacy food size fields and derives fish size from current run history', () => {
  const gameState = new GameState();
  const legacyFood = {
    name: 'Old Kelp',
    size: 2,
    speedModifier: 0,
    strengthModifier: 0,
    mutationModifier: 0,
    flavorText: '',
  };
  gameState.restorePersistentState({
    version: 1,
    gameID: 'ABC123',
    players: [{
      playerId: 'FISH1',
      playerToken: 'fish-token',
      variables: {
        name: 'Fin',
        strength: playerVariableDefaults.strength,
        speed: playerVariableDefaults.speed,
        mutation: 0,
        status: 'Eating',
      },
      lifeState: {
        mutation: 0,
        runs: [{
          name: 'Fin',
          foodsEaten: [
            { name: 'Kelp', foodSize: 10 },
            { name: 'Clam', foodSize: 10 },
          ],
        }],
        currentRunIndex: 0,
        alive: true,
        pendingFood: {
          modeId: 'feeding-1',
          food: legacyFood,
        },
      },
    }],
    foodDatabase: [legacyFood],
    feedingTwoFoodDatabase: [legacyFood],
    currentFood: legacyFood,
    feedingTwoState: {
      currentSize: 2,
      clicksAtSize: 0,
      offers: {},
      encountered: { FISH1: [] },
    },
  });

  const canonicalFood = { ...legacyFood, foodSize: 2 };
  delete canonicalFood.size;
  assert.deepEqual(gameState.getFoodDatabase(), [canonicalFood]);
  assert.deepEqual(gameState.getCurrentFood(), canonicalFood);
  assert.deepEqual(gameState.getPlayerPendingFood('FISH1').food, canonicalFood);
  assert.equal(gameState.getPlayerVariables('FISH1').size, 3);
  assert.equal(gameState.getFeedingTwoProgress().currentFoodSize, 2);

  const token = 'fish-token';
  gameState.setPlayerVariables('FISH1', token, {
    ...gameState.getPlayerVariables('FISH1'),
    size: 99,
  });
  assert.equal(gameState.getPlayerVariables('FISH1').size, 3);

  const restored = new GameState();
  restored.restorePersistentState(gameState.getPersistentState());
  assert.equal(restored.getPlayerVariables('FISH1').size, 3);
  assert.deepEqual(restored.getFoodDatabase(), [canonicalFood]);
  assert.equal(restored.getPersistentState().feedingTwoState.currentFoodSize, 2);
  assert.equal('currentSize' in restored.getPersistentState().feedingTwoState, false);
});

test('stores ten unique player IDs and finds them case-insensitively', () => {
  const gameState = new GameState();

  gameState.startNewGame(codes);

  assert.equal(gameState.findPlayerId(' fish1 '), 'FISH1');
  assert.equal(gameState.findPlayerId('unknown'), null);
  assert.match(gameState.gameID, /^[A-Z0-9]{6}$/);
});

test('tracks death, structured run history, and persistent mutation', () => {
  const gameState = new GameState();
  const foods = [
    { name: 'Kelp', foodSize: 5, speedModifier: 0, strengthModifier: 0, mutationModifier: 2, flavorText: '' },
    { name: 'Clam', foodSize: 5, speedModifier: 0, strengthModifier: 0, mutationModifier: -1, flavorText: '' },
    { name: 'Puffer', foodSize: 5, speedModifier: 0, strengthModifier: -5, mutationModifier: 1, flavorText: '' },
  ];
  gameState.startNewGame(['FISH1'], foods);
  const claim = gameState.claimPlayerId('FISH1');
  const firstRun = gameState.startPlayerRun('FISH1', 'Ada');
  assert.equal(firstRun.ok, true);
  assert.equal(gameState.getPlayerVariables('FISH1').size, 1);
  assert.deepEqual(gameState.getPlayerVariables('FISH1'), {
    name: 'Ada',
    strength: playerVariableDefaults.strength,
    speed: playerVariableDefaults.speed,
    size: 1,
    mutation: 0,
    status: 'welcome',
  });

  gameState.setMode('feeding-1');
  for (const [index, expectedPassage] of [
    [0, '02-Ate-It'],
    [1, '02-Ate-It'],
    [2, '01-Death-By-Eating'],
  ]) {
    const food = gameState.chooseFoodForFeeding();
    gameState.setPlayerPendingFood('FISH1', 'feeding-1', food);
    if (index === 0) {
      assert.deepEqual(
        gameState.resolvePlayerFood('FISH1', 'eat', { ...food, name: 'Stale food' }),
        { ok: false, error: 'no_food_offer' },
      );
    }
    const result = gameState.resolvePlayerFood('FISH1', 'eat', food);
    assert.equal(result.passage, expectedPassage, `food ${index + 1} passage`);
  }

  assert.equal(gameState.getPlayerVariables('FISH1').strength, 0);
  assert.equal(gameState.getPlayerVariables('FISH1').mutation, 2);
  assert.deepEqual(gameState.getPlayerLifecycle('FISH1').runs, [
    { name: 'Ada', foodsEaten: [
      { name: 'Kelp', foodSize: 5 },
      { name: 'Clam', foodSize: 5 },
      { name: 'Puffer', foodSize: 5 },
    ] },
  ]);
  assert.equal(gameState.getPlayerVariables('FISH1').size, 2);
  assert.equal(gameState.isPlayerAlive('FISH1'), false);
  assert.equal(gameState.getPlayerLifecycle('FISH1').deathCause, 'eating');
  assert.equal(gameState.getPlayerLifecycle('FISH1').deathFood.name, 'Puffer');
  assert.equal(gameState.getPlayerDeathPassage('FISH1'), '01-Death-By-Eating');
  gameState.setPlayerVariables('FISH1', claim.playerToken, {
    name: 'Bubbles',
    strength: 12,
    speed: 10,
    mutation: 999,
    status: 'alive',
  });
  assert.equal(gameState.getPlayerVariables('FISH1').name, 'Ada');
  assert.equal(gameState.getPlayerVariables('FISH1').mutation, 2);
  assert.equal(gameState.getPlayerVariables('FISH1').strength, 0);
  assert.equal(gameState.getPlayerVariables('FISH1').status, 'dead');
  assert.equal(gameState.getPlayerVariables('FISH1').size, 2);
  assert.equal(gameState.getDashboardState().players[0].dead, true);

  gameState.setMode('feeding-2');
  const secondRun = gameState.startPlayerRun('FISH1', 'Bubbles');
  assert.equal(secondRun.ok, true);
  assert.equal(gameState.getPlayerVariables('FISH1').name, 'Ada 2');
  assert.equal(gameState.getPlayerLifecycle('FISH1').lastActionResult, null);
  assert.equal(gameState.getDashboardState().players[0].dead, undefined);
  gameState.resetPlayerFeedingTwoEncountered('FISH1');
  const offer = gameState.offerFeedingTwoFood('FISH1');
  gameState.setPlayerPendingFood('FISH1', 'feeding-2', offer);
  assert.equal(gameState.getPlayerFeedingTwoFood('FISH1').name, offer.name);
  assert.equal(gameState.getPlayerVariables('FISH1').strength, playerVariableDefaults.strength);
  assert.equal(gameState.getPlayerVariables('FISH1').speed, playerVariableDefaults.speed);
  assert.equal(gameState.getPlayerVariables('FISH1').size, 1);
  assert.equal(gameState.getPlayerVariables('FISH1').mutation, 2);
  assert.deepEqual(gameState.getPlayerLifecycle('FISH1').runs, [
    { name: 'Ada', foodsEaten: [
      { name: 'Kelp', foodSize: 5 },
      { name: 'Clam', foodSize: 5 },
      { name: 'Puffer', foodSize: 5 },
    ] },
    { name: 'Ada 2', foodsEaten: [] },
  ]);

  const savedState = gameState.getPersistentState();
  const restored = new GameState();
  restored.restorePersistentState(savedState);
  assert.deepEqual(restored.getPlayerLifecycle('FISH1').runs, [
    { name: 'Ada', foodsEaten: [
      { name: 'Kelp', foodSize: 5 },
      { name: 'Clam', foodSize: 5 },
      { name: 'Puffer', foodSize: 5 },
    ] },
    { name: 'Ada 2', foodsEaten: [] },
  ]);
  assert.equal(restored.getPlayerVariables('FISH1').mutation, 2);
  assert.equal(restored.isPlayerAlive('FISH1'), true);
  assert.equal(restored.getPlayerPendingFood('FISH1').food.name, offer.name);
});

test('declining food deaths use the ordinary death passage and persist their cause', () => {
  const gameState = new GameState();
  const food = {
    name: 'Tiny Shrimp',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: 0,
    mutationModifier: 0,
    flavorText: '',
  };
  gameState.startNewGame(['FISH1'], [food]);
  gameState.startPlayerRun('FISH1', 'Fin');
  const player = gameState.players.get('FISH1');
  player.variables.strength = 1;
  gameState.setMode('feeding-1');
  const offer = gameState.chooseFoodForFeeding();
  gameState.setPlayerPendingFood('FISH1', 'feeding-1', offer);

  const result = gameState.resolvePlayerFood('FISH1', 'decline', offer);
  assert.equal(result.passage, '01-Death-001');
  assert.equal(gameState.getPlayerLifecycle('FISH1').deathCause, 'declining');
  assert.equal(gameState.getPlayerLifecycle('FISH1').deathFood, null);
  assert.equal(gameState.getPlayerDeathPassage('FISH1'), '01-Death-001');

  const restored = new GameState();
  restored.restorePersistentState(gameState.getPersistentState());
  assert.equal(restored.getPlayerDeathPassage('FISH1'), '01-Death-001');
  assert.equal(restored.getPlayerLifecycle('FISH1').deathCause, 'declining');
});

test('returns run history as independent structured data', () => {
  const gameState = new GameState();
  gameState.startNewGame(['FISH1']);
  gameState.startPlayerRun('FISH1', 'Jasper');
  const lifecycle = gameState.getPlayerLifecycle('FISH1');

  assert.deepEqual(lifecycle.runs, [{ name: 'Jasper', foodsEaten: [] }]);
  lifecycle.runs[0].name = 'Changed';
  lifecycle.runs[0].foodsEaten.push('Fake food');
  assert.deepEqual(gameState.getPlayerLifecycle('FISH1').runs, [
    { name: 'Jasper', foodsEaten: [] },
  ]);
});

test('requires a non-blank name when starting or naming a fish run', () => {
  const gameState = new GameState();
  gameState.startNewGame(['FISH1']);

  assert.deepEqual(gameState.startPlayerRun('FISH1', '   '), {
    ok: false,
    error: 'invalid_name',
  });

  assert.equal(gameState.preparePlayerRun('FISH1').ok, true);
  assert.deepEqual(gameState.setPlayerRunName('FISH1', '   '), {
    ok: false,
    error: 'invalid_name',
  });
  assert.equal(gameState.getPlayerLifecycle('FISH1').needsName, true);
  assert.equal(gameState.setPlayerRunName('FISH1', 'Fin').ok, true);
  assert.equal(gameState.getPlayerLifecycle('FISH1').runs[0].name, 'Fin');
});

test('does not resolve food or kill a fish before its run has a name', () => {
  const gameState = new GameState();
  const food = {
    name: 'Tiny Shrimp',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: -5,
    mutationModifier: 0,
    flavorText: '',
  };
  gameState.startNewGame(['FISH1'], [food]);
  gameState.setMode('feeding-1');
  assert.equal(gameState.preparePlayerRun('FISH1').ok, true);
  const offer = gameState.chooseFoodForFeeding();
  gameState.setPlayerPendingFood('FISH1', 'feeding-1', offer);

  assert.deepEqual(gameState.resolvePlayerFood('FISH1', 'eat', offer), {
    ok: false,
    error: 'run_name_required',
  });
  assert.equal(gameState.getPlayerVariables('FISH1').strength, playerVariableDefaults.strength);
  assert.equal(gameState.getPlayerVariables('FISH1').size, 1);
  assert.equal(gameState.isPlayerAlive('FISH1'), true);

  assert.equal(gameState.setPlayerRunName('FISH1', 'Fin').ok, true);
  assert.equal(gameState.resolvePlayerFood('FISH1', 'eat', offer).dead, true);
  assert.deepEqual(gameState.getPlayerLifecycle('FISH1').runs, [
    { name: 'Fin', foodsEaten: [{ name: 'Tiny Shrimp', foodSize: 1 }] },
  ]);
});

test('fish size uses food-size points and declines cost current fish size', () => {
  const gameState = new GameState();
  const foods = ['Kelp', 'Clam'].map((name, index) => ({
    name,
    foodSize: 10,
    speedModifier: index === 0 ? -1 : 0,
    strengthModifier: index === 0 ? 2 : 0,
    mutationModifier: index === 0 ? 3 : 0,
    flavorText: '',
  }));
  gameState.startNewGame(['FISH1'], foods);
  gameState.setMode('feeding-1');
  gameState.startPlayerRun('FISH1', 'Fin');

  const eatenFood = gameState.chooseFoodForFeeding();
  gameState.setPlayerPendingFood('FISH1', 'feeding-1', eatenFood);
  const eatResult = gameState.resolvePlayerFood('FISH1', 'eat', eatenFood);
  assert.deepEqual(eatResult.lifecycle.lastActionResult.changes, {
    strength: 2,
    speed: -1,
    mutation: 3,
    size: 1,
  });
  assert.equal(gameState.getPlayerVariables('FISH1').size, 2);

  const declinedFood = gameState.chooseFoodForFeeding();
  gameState.setPlayerPendingFood('FISH1', 'feeding-1', declinedFood);
  const declineResult = gameState.resolvePlayerFood('FISH1', 'decline', declinedFood);
  assert.equal(declineResult.lifecycle.lastActionResult.action, 'decline');
  assert.equal(declineResult.lifecycle.lastActionResult.food.name, 'Clam');
  assert.deepEqual(declineResult.lifecycle.lastActionResult.changes, {
    strength: -2,
    speed: 0,
    mutation: 0,
    size: 0,
  });
  assert.equal(gameState.getPlayerVariables('FISH1').size, 2);
  assert.deepEqual(gameState.getPlayerLifecycle('FISH1').runs[0].foodsEaten, [
    { name: 'Kelp', foodSize: 10 },
  ]);

  const restored = new GameState();
  restored.restorePersistentState(gameState.getPersistentState());
  assert.deepEqual(
    restored.getPlayerLifecycle('FISH1').lastActionResult,
    declineResult.lifecycle.lastActionResult,
  );

  const legacyState = gameState.getPersistentState();
  legacyState.players[0].lifeState.lastFoodResult =
    legacyState.players[0].lifeState.lastActionResult;
  delete legacyState.players[0].lifeState.lastActionResult;
  delete legacyState.players[0].lifeState.lastFoodResult.changes.size;
  const restoredLegacy = new GameState();
  restoredLegacy.restorePersistentState(legacyState);
  assert.equal(
    restoredLegacy.getPlayerLifecycle('FISH1').lastActionResult.changes.size,
    0,
  );
});

test('fish size is 1 plus the floored food-size total divided by 10', () => {
  const gameState = new GameState();
  gameState.startNewGame(['FISH1']);
  gameState.startPlayerRun('FISH1', 'Fin');
  const player = gameState.players.get('FISH1');

  for (const [foodSizeTotal, expectedSize] of [
    [0, 1],
    [9, 1],
    [10, 2],
    [19, 2],
    [20, 3],
  ]) {
    player.lifeState.runs[0].foodsEaten = foodSizeTotal === 0
      ? []
      : [{ name: 'Test food', foodSize: foodSizeTotal }];
    gameState.syncPlayerSize(player);
    assert.equal(gameState.getPlayerVariables('FISH1').size, expectedSize);
  }
});

test('combat pairs assign predator by size, food count, then random tie-break', () => {
  const { gameState } = createCombatGame();
  const firstPlayer = gameState.players.get('FISH1');
  const secondPlayer = gameState.players.get('FISH2');
  firstPlayer.lifeState.runs[0].foodsEaten = [{ name: 'Kelp', foodSize: 20 }];
  secondPlayer.lifeState.runs[0].foodsEaten = [
    { name: 'Kelp', foodSize: 1 },
    { name: 'Algae', foodSize: 1 },
  ];
  gameState.syncPlayerSize(firstPlayer);
  gameState.syncPlayerSize(secondPlayer);
  const sizeEncounter = gameState.startCombatRound(['FISH1', 'FISH2', 'FISH1']);

  assert.equal(sizeEncounter.predatorId, 'FISH1');

  firstPlayer.lifeState.runs[0].foodsEaten = [
    { name: 'Kelp', foodSize: 2 },
    { name: 'Algae', foodSize: 3 },
  ];
  secondPlayer.lifeState.runs[0].foodsEaten = [{ name: 'Kelp', foodSize: 5 }];
  gameState.syncPlayerSize(firstPlayer);
  gameState.syncPlayerSize(secondPlayer);
  const countEncounter = gameState.startCombatRound(['FISH1', 'FISH2']);
  assert.equal(countEncounter.predatorId, 'FISH1');

  firstPlayer.lifeState.runs[0].foodsEaten = [];
  secondPlayer.lifeState.runs[0].foodsEaten = [];
  gameState.syncPlayerSize(firstPlayer);
  gameState.syncPlayerSize(secondPlayer);
  const tieEncounter = gameState.startCombatRound(['FISH1', 'FISH2']);
  assert.ok(['FISH1', 'FISH2'].includes(tieEncounter.predatorId));
  assert.ok(['FISH1', 'FISH2'].includes(tieEncounter.preyId));
  assert.notEqual(tieEncounter.predatorId, tieEncounter.preyId);
});

test('starting a combat round clears only the selected fish action results', () => {
  const gameState = new GameState();
  const playerIds = ['FISH1', 'FISH2', 'FISH3'];
  gameState.startNewGame(playerIds);
  const previousActionResult = {
    action: 'eat',
    food: null,
    changes: { strength: 2, speed: 1, mutation: 0, size: 0 },
    partChanges: [],
  };
  for (const [index, playerId] of playerIds.entries()) {
    gameState.claimPlayerId(playerId);
    gameState.startPlayerRun(playerId, `Fish${index + 1}`);
    gameState.players.get(playerId).lifeState.lastActionResult = previousActionResult;
  }

  const encounter = gameState.startCombatRound(playerIds);
  const noChangeCombatResult = {
    action: 'combat',
    food: null,
    changes: { strength: 0, speed: 0, mutation: 0, size: 0 },
    partChanges: [],
  };
  for (const playerId of [encounter.predatorId, encounter.preyId]) {
    assert.deepEqual(
      gameState.getPlayerLifecycle(playerId).lastActionResult,
      noChangeCombatResult,
    );
  }
  const nonCombatantId = playerIds.find((playerId) => (
    playerId !== encounter.predatorId && playerId !== encounter.preyId
  ));
  assert.deepEqual(
    gameState.getPlayerLifecycle(nonCombatantId).lastActionResult,
    previousActionResult,
  );
});

test('combat waits for both choices and routes both participants to their matchup passage', () => {
  const { gameState, claims, encounter } = createCombatGame();
  setCombatStats(gameState, claims, encounter.predatorId, { strength: 4, speed: 4 });
  setCombatStats(gameState, claims, encounter.preyId, { strength: 5, speed: 5 });

  const firstChoice = gameState.chooseCombatAction(
    encounter.predatorId,
    encounter.id,
    'gulp',
  );
  assert.deepEqual(firstChoice, { ok: true, resolved: false });
  assert.equal(gameState.getPlayerCombatPassage(encounter.predatorId), '04-Combat-Waiting-001');
  const result = gameState.chooseCombatAction(encounter.preyId, encounter.id, 'fight');
  assert.equal(result.outcome, 'escaped');
  assert.equal(gameState.getPlayerCombatPassage(encounter.predatorId), '04-Combat-Gulp-Fight-001');
  assert.equal(gameState.getPlayerCombatPassage(encounter.preyId), '04-Combat-Gulp-Fight-001');
  assert.equal(gameState.isPlayerAlive(encounter.preyId), true);

  const saved = gameState.getPersistentState();
  const restored = new GameState();
  restored.restorePersistentState(saved);
  assert.equal(
    restored.getPlayerCombatPassage(encounter.predatorId),
    '04-Combat-Gulp-Fight-001',
  );
  assert.equal(
    restored.getPlayerCombatPassage(encounter.preyId),
    '04-Combat-Gulp-Fight-001',
  );

  const fleeGame = createCombatGame();
  setCombatStats(fleeGame.gameState, fleeGame.claims, fleeGame.encounter.predatorId, {
    strength: 5,
    speed: 3,
  });
  setCombatStats(fleeGame.gameState, fleeGame.claims, fleeGame.encounter.preyId, {
    strength: 1,
    speed: 4,
  });
  fleeGame.gameState.chooseCombatAction(fleeGame.encounter.predatorId, fleeGame.encounter.id, 'slurp');
  const fleeResult = fleeGame.gameState.chooseCombatAction(
    fleeGame.encounter.preyId,
    fleeGame.encounter.id,
    'flee',
  );
  assert.equal(fleeResult.outcome, 'escaped');
  assert.equal(fleeGame.gameState.getPlayerCombatState(fleeGame.encounter.preyId).preySpeed, 4);
  assert.equal(
    fleeGame.gameState.getPlayerCombatPassage(fleeGame.encounter.preyId),
    '04-Combat-Slurp-Flee-001',
  );
});

test('all nine combat choice pairs use their dedicated passage and defined outcome', () => {
  const matchups = [
    {
      predatorChoice: 'gulp',
      preyChoice: 'fight',
      predatorStats: { strength: 4, speed: 10 },
      preyStats: { strength: 5, speed: 1 },
      outcome: 'escaped',
    },
    {
      predatorChoice: 'gulp',
      preyChoice: 'flee',
      predatorStats: { strength: 5, speed: 1 },
      preyStats: { strength: 10, speed: 4 },
      outcome: 'eaten',
    },
    {
      predatorChoice: 'gulp',
      preyChoice: 'give-up',
      outcome: 'surrendered',
    },
    {
      predatorChoice: 'slurp',
      preyChoice: 'fight',
      predatorStats: { strength: 10, speed: 4 },
      preyStats: { strength: 5, speed: 1 },
      outcome: 'escaped',
    },
    {
      predatorChoice: 'slurp',
      preyChoice: 'flee',
      predatorStats: { strength: 10, speed: 5 },
      preyStats: { strength: 1, speed: 4 },
      outcome: 'eaten',
    },
    {
      predatorChoice: 'slurp',
      preyChoice: 'give-up',
      outcome: 'surrendered',
    },
    {
      predatorChoice: 'hear-it-out',
      preyChoice: 'fight',
      outcome: 'escaped',
    },
    {
      predatorChoice: 'hear-it-out',
      preyChoice: 'flee',
      outcome: 'escaped',
    },
    {
      predatorChoice: 'hear-it-out',
      preyChoice: 'give-up',
      predatorStats: { strength: 5, speed: 5 },
      preyStats: { strength: 7, speed: 5 },
      outcome: 'spared',
    },
  ];

  for (const matchup of matchups) {
    const { gameState, claims, encounter } = createCombatGame();
    const passage = `04-Combat-${matchup.predatorChoice === 'hear-it-out'
      ? 'Hear-It-Out'
      : matchup.predatorChoice[0].toUpperCase() + matchup.predatorChoice.slice(1)}-${
      matchup.preyChoice === 'give-up'
        ? 'Give-Up'
        : matchup.preyChoice[0].toUpperCase() + matchup.preyChoice.slice(1)
    }-001`;
    setCombatStats(gameState, claims, encounter.predatorId, {
      strength: 5,
      speed: 5,
      ...matchup.predatorStats,
    });
    setCombatStats(gameState, claims, encounter.preyId, {
      strength: 5,
      speed: 5,
      ...matchup.preyStats,
    });

    gameState.chooseCombatAction(
      encounter.predatorId,
      encounter.id,
      matchup.predatorChoice,
    );
    const result = gameState.chooseCombatAction(
      encounter.preyId,
      encounter.id,
      matchup.preyChoice,
    );

    assert.equal(result.outcome, matchup.outcome);
    assert.equal(gameState.getPlayerCombatPassage(encounter.predatorId), passage);
    assert.equal(gameState.getPlayerCombatPassage(encounter.preyId), passage);
  }
});

test('combat misses cost predator size, spared prey keeps half strength, and starvation kills', () => {
  const failedCombat = createCombatGame();
  const failedPredator = failedCombat.gameState.players.get(
    failedCombat.encounter.predatorId,
  );
  failedPredator.lifeState.runs[failedPredator.lifeState.currentRunIndex]
    .foodsEaten.push({ name: 'Clam', foodSize: 10 });
  failedCombat.gameState.syncPlayerSize(failedPredator);
  setCombatStats(failedCombat.gameState, failedCombat.claims, failedCombat.encounter.predatorId, {
    strength: 5,
    speed: 1,
  });
  setCombatStats(failedCombat.gameState, failedCombat.claims, failedCombat.encounter.preyId, {
    strength: 3,
    speed: 3,
  });
  failedCombat.gameState.chooseCombatAction(
    failedCombat.encounter.predatorId,
    failedCombat.encounter.id,
    'hear-it-out',
  );
  const escaped = failedCombat.gameState.chooseCombatAction(
    failedCombat.encounter.preyId,
    failedCombat.encounter.id,
    'fight',
  );
  assert.equal(escaped.outcome, 'escaped');
  assert.equal(
    failedCombat.gameState.getPlayerVariables(failedCombat.encounter.predatorId).strength,
    3,
  );
  assert.equal(
    failedCombat.gameState.getPlayerLifecycle(failedCombat.encounter.predatorId)
      .lastActionResult.changes.strength,
    -2,
  );
  assert.equal(failedCombat.gameState.isPlayerAlive(failedCombat.encounter.predatorId), true);

  const sparedCombat = createCombatGame();
  setCombatStats(sparedCombat.gameState, sparedCombat.claims, sparedCombat.encounter.predatorId, {
    strength: 4,
    speed: 5,
  });
  setCombatStats(sparedCombat.gameState, sparedCombat.claims, sparedCombat.encounter.preyId, {
    strength: 7,
    speed: 5,
  });
  sparedCombat.gameState.chooseCombatAction(
    sparedCombat.encounter.predatorId,
    sparedCombat.encounter.id,
    'hear-it-out',
  );
  const spared = sparedCombat.gameState.chooseCombatAction(
    sparedCombat.encounter.preyId,
    sparedCombat.encounter.id,
    'give-up',
  );
  assert.equal(spared.outcome, 'spared');
  assert.equal(
    sparedCombat.gameState.getPlayerVariables(sparedCombat.encounter.preyId).strength,
    3,
  );
  assert.equal(
    sparedCombat.gameState.getPlayerLifecycle(sparedCombat.encounter.preyId)
      .lastActionResult.changes.strength,
    -4,
  );
  assert.equal(
    sparedCombat.gameState.getPlayerVariables(sparedCombat.encounter.predatorId).strength,
    3,
  );
  assert.equal(sparedCombat.gameState.isPlayerAlive(sparedCombat.encounter.preyId), true);
  assert.equal(sparedCombat.gameState.isPlayerAlive(sparedCombat.encounter.predatorId), true);
  assert.equal(
    sparedCombat.gameState.getPlayerLifecycle(sparedCombat.encounter.predatorId)
      .runs[0].foodsEaten.length,
    0,
  );
  const sparedState = new GameState();
  sparedState.restorePersistentState(sparedCombat.gameState.getPersistentState());
  assert.equal(
    sparedState.getPlayerCombatState(sparedCombat.encounter.preyId).outcome,
    'spared',
  );
  assert.equal(
    sparedState.getPlayerCombatPassage(sparedCombat.encounter.preyId),
    '04-Combat-Hear-It-Out-Give-Up-001',
  );

  const starvationCombat = createCombatGame();
  const starvingPredator = starvationCombat.gameState.players.get(
    starvationCombat.encounter.predatorId,
  );
  starvingPredator.lifeState.runs[starvingPredator.lifeState.currentRunIndex]
    .foodsEaten.push({ name: 'Clam', foodSize: 10 });
  starvationCombat.gameState.syncPlayerSize(starvingPredator);
  setCombatStats(
    starvationCombat.gameState,
    starvationCombat.claims,
    starvationCombat.encounter.predatorId,
    { strength: 2, speed: 1 },
  );
  setCombatStats(
    starvationCombat.gameState,
    starvationCombat.claims,
    starvationCombat.encounter.preyId,
    { strength: 3, speed: 1 },
  );
  starvationCombat.gameState.chooseCombatAction(
    starvationCombat.encounter.predatorId,
    starvationCombat.encounter.id,
    'slurp',
  );
  const escapedPredator = starvationCombat.gameState.chooseCombatAction(
    starvationCombat.encounter.preyId,
    starvationCombat.encounter.id,
    'fight',
  );
  assert.equal(escapedPredator.outcome, 'escaped');
  assert.equal(starvationCombat.gameState.isPlayerAlive(starvationCombat.encounter.predatorId), false);
  assert.equal(starvationCombat.gameState.isPlayerAlive(starvationCombat.encounter.preyId), true);
  assert.equal(
    starvationCombat.gameState.getPlayerLifecycle(starvationCombat.encounter.predatorId)
      .lastActionResult.changes.strength,
    -2,
  );
  assert.equal(
    starvationCombat.gameState.getPlayerLifecycle(starvationCombat.encounter.predatorId)
      .deathCause,
    'declining',
  );
  const restoredStarvationState = new GameState();
  restoredStarvationState.restorePersistentState(
    starvationCombat.gameState.getPersistentState(),
  );
  assert.equal(
    restoredStarvationState.getPlayerLifecycle(starvationCombat.encounter.predatorId)
      .deathCause,
    'declining',
  );
  assert.equal(
    starvationCombat.gameState.continueCombatResult(
      starvationCombat.encounter.predatorId,
      starvationCombat.encounter.id,
    ).passage,
    '01-Death-001',
  );
});

test('combat deaths record prey bonuses; give-up always dies', () => {
  const { gameState, claims, encounter } = createCombatGame();
  const predator = gameState.players.get(encounter.predatorId);
  const prey = gameState.players.get(encounter.preyId);
  predator.lifeState.runs[0].foodsEaten = [
    { name: 'Kelp', foodSize: 20 },
    { name: 'Clam', foodSize: 19 },
  ];
  prey.lifeState.runs[0].foodsEaten = [{ name: 'Shrimp', foodSize: 30 }];
  gameState.syncPlayerSize(predator);
  gameState.syncPlayerSize(prey);
  gameState.startCombatRound([encounter.predatorId, encounter.preyId]);
  const currentEncounter = gameState.cloneCombatEncounter();
  setCombatStats(gameState, claims, currentEncounter.predatorId, { strength: 5, speed: 5 });
  setCombatStats(gameState, claims, currentEncounter.preyId, { strength: 8, speed: 12 });

  gameState.chooseCombatAction(currentEncounter.predatorId, currentEncounter.id, 'gulp');
  const giveUp = gameState.chooseCombatAction(
    currentEncounter.preyId,
    currentEncounter.id,
    'give-up',
  );
  assert.equal(giveUp.outcome, 'surrendered');
  assert.equal(gameState.isPlayerAlive(currentEncounter.preyId), false);
  assert.equal(gameState.getPlayerVariables(currentEncounter.predatorId).size, 5);
  assert.equal(gameState.getPlayerVariables(currentEncounter.predatorId).strength, 7);
  assert.equal(gameState.getPlayerVariables(currentEncounter.predatorId).speed, 8);
  assert.equal(
    gameState.getPlayerLifecycle(currentEncounter.predatorId).lastActionResult.changes.size,
    1,
  );
  assert.equal(
    gameState.getPlayerLifecycle(currentEncounter.predatorId).lastActionResult.changes.strength,
    2,
  );
  assert.equal(
    gameState.getPlayerLifecycle(currentEncounter.predatorId).lastActionResult.changes.speed,
    3,
  );
  assert.equal(
    gameState.getPlayerLifecycle(currentEncounter.preyId).lastActionResult.changes.size,
    0,
  );
  assert.deepEqual(gameState.getPlayerLifecycle(currentEncounter.predatorId).runs[0].foodsEaten.at(-1), {
    name: gameState.getPlayerVariables(currentEncounter.preyId).name,
    foodSize: currentEncounter.preySize,
  });
  assert.equal(
    gameState.getPlayerCombatPassage(currentEncounter.predatorId),
    '04-Combat-Gulp-Give-Up-001',
  );
  assert.equal(
    gameState.getPlayerCombatPassage(currentEncounter.preyId),
    '04-Combat-Gulp-Give-Up-001',
  );
  assert.equal(
    gameState.continueCombatResult(currentEncounter.preyId, currentEncounter.id).passage,
    '01-Death-001',
  );
  assert.equal(gameState.getPlayerCombatPassage(currentEncounter.preyId), '01-Death-001');

  const failedFight = createCombatGame();
  setCombatStats(failedFight.gameState, failedFight.claims, failedFight.encounter.predatorId, {
    strength: 5,
    speed: 5,
  });
  setCombatStats(failedFight.gameState, failedFight.claims, failedFight.encounter.preyId, {
    strength: 3,
    speed: 3,
  });
  failedFight.gameState.chooseCombatAction(
    failedFight.encounter.predatorId,
    failedFight.encounter.id,
    'gulp',
  );
  const failedResult = failedFight.gameState.chooseCombatAction(
    failedFight.encounter.preyId,
    failedFight.encounter.id,
    'fight',
  );
  assert.equal(failedResult.outcome, 'eaten');
  assert.equal(failedFight.gameState.isPlayerAlive(failedFight.encounter.preyId), false);
  assert.equal(failedFight.gameState.getPlayerVariables(failedFight.encounter.predatorId).size, 1);
  assert.equal(failedFight.gameState.getPlayerVariables(failedFight.encounter.predatorId).strength, 6);
  assert.equal(failedFight.gameState.getPlayerVariables(failedFight.encounter.predatorId).speed, 6);
  assert.equal(
    failedFight.gameState.getPlayerLifecycle(failedFight.encounter.predatorId)
      .lastActionResult.changes.strength,
    1,
  );
  assert.equal(
    failedFight.gameState.getPlayerLifecycle(failedFight.encounter.predatorId)
      .lastActionResult.changes.size,
    0,
  );
  assert.equal(
    failedFight.gameState.getPlayerLifecycle(failedFight.encounter.predatorId)
      .lastActionResult.changes.speed,
    1,
  );
  assert.equal(
    failedFight.gameState.getPlayerLifecycle(failedFight.encounter.predatorId)
      .runs[0].foodsEaten.at(-1).foodSize,
    failedFight.encounter.preySize,
  );
  const restoredFailedFight = new GameState();
  restoredFailedFight.restorePersistentState(failedFight.gameState.getPersistentState());
  assert.equal(
    restoredFailedFight.getPlayerLifecycle(failedFight.encounter.predatorId)
      .runs[0].foodsEaten.at(-1).foodSize,
    failedFight.encounter.preySize,
  );
});

test('resets Feeding 2 encountered foods when a player starts another run', () => {
  const gameState = new GameState();
  const food = {
    name: 'Tiny Shrimp',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: -5,
    mutationModifier: 0,
    flavorText: '',
  };
  gameState.startNewGame(['FISH1'], [], [food]);
  gameState.setMode('feeding-2');
  gameState.startPlayerRun('FISH1', 'First');
  const firstOffer = gameState.offerFeedingTwoFood('FISH1');
  gameState.setPlayerPendingFood('FISH1', 'feeding-2', firstOffer);
  assert.equal(gameState.offerFeedingTwoFood('FISH1'), null);
  gameState.resolvePlayerFood('FISH1', 'eat', firstOffer);
  assert.equal(gameState.isPlayerAlive('FISH1'), false);

  gameState.startPlayerRun('FISH1', 'Second');
  assert.equal(gameState.getPlayerVariables('FISH1').name, 'First 2');
  gameState.resetPlayerFeedingTwoEncountered('FISH1');
  const secondOffer = gameState.offerFeedingTwoFood('FISH1');
  assert.deepEqual(secondOffer, firstOffer);
});

test('rejects invalid player-ID lists without replacing the current game', () => {
  const gameState = new GameState();
  gameState.startNewGame(codes);

  assert.throws(() => gameState.startNewGame([]), /at least one/);
  assert.throws(() => gameState.startNewGame([...codes.slice(0, 9), '']), /non-empty/);
  assert.throws(() => gameState.startNewGame([...codes.slice(0, 9), 'fish1']), /unique/);
  assert.equal(gameState.findPlayerId('FISH1'), 'FISH1');
});

test('accepts a growing list of valid player IDs', () => {
  const gameState = new GameState();
  const expandedCodes = [...codes, 'FISH11'];

  gameState.startNewGame(expandedCodes);

  assert.equal(gameState.getDashboardState().players.length, 11);
  assert.equal(gameState.findPlayerId('fish11'), 'FISH11');
});

test('stores, validates, and returns a copy of the food database', () => {
  const gameState = new GameState();
  const foodDatabase = [{
    name: ' Seaweed ',
    foodSize: 2,
    speedModifier: 1,
    strengthModifier: -1,
    mutationModifier: 0,
    flavorText: 'A crisp bite.',
  }];

  gameState.startNewGame(codes, foodDatabase);

  assert.deepEqual(gameState.getFoodDatabase(), [{
    ...foodDatabase[0],
    name: 'Seaweed',
  }]);
  assert.deepEqual(gameState.getPersistentState().foodDatabase, gameState.getFoodDatabase());
  gameState.getFoodDatabase()[0].name = 'Changed';
  assert.equal(gameState.getFoodDatabase()[0].name, 'Seaweed');
  assert.throws(() => gameState.startNewGame(codes, [{
    ...foodDatabase[0],
    mutationModifier: 1.5,
  }]), /integer food size and modifiers/);
  assert.equal(gameState.getFoodDatabase()[0].name, 'Seaweed');
});

test('persists separate Feeding 2 data and resets randomized per-player offers on entry', () => {
  const gameState = new GameState();
  const feedingOne = [{
    name: 'Kelp',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: 1,
    mutationModifier: 0,
    flavorText: 'Green.',
  }];
  const feedingTwo = [
    { ...feedingOne[0], name: 'Pearl', foodSize: 1 },
    { ...feedingOne[0], name: 'Clam', foodSize: 1 },
    { ...feedingOne[0], name: 'Coral', foodSize: 2 },
  ];
  gameState.startNewGame(['FISH1', 'FISH2'], feedingOne, feedingTwo);
  assert.deepEqual(gameState.getFeedingTwoFoodDatabase(), feedingTwo);

  gameState.setMode('feeding-2');
  assert.deepEqual(gameState.getFeedingTwoProgress(), {
    currentFoodSize: 1,
    clicksAtSize: 0,
    clicksPerSize: 2,
    complete: false,
  });
  const initialOffer = gameState.offerFeedingTwoFood('FISH1');
  assert.ok(['Pearl', 'Clam'].includes(initialOffer.name));
  assert.deepEqual(gameState.getPlayerFeedingTwoFood('FISH1'), initialOffer);

  const firstClick = gameState.advanceFeedingTwo(['FISH1', 'FISH2']);
  assert.equal(firstClick.changed, true);
  assert.equal(firstClick.progress.currentFoodSize, 1);
  assert.equal(firstClick.progress.clicksAtSize, 1);
  assert.notEqual(firstClick.offers.FISH1.name, initialOffer.name);

  const savedState = gameState.getPersistentState();
  const restored = new GameState();
  restored.restorePersistentState(savedState);
  assert.deepEqual(restored.getFeedingTwoFoodDatabase(), feedingTwo);
  assert.deepEqual(restored.getPlayerFeedingTwoFood('FISH1'), firstClick.offers.FISH1);
  assert.deepEqual(restored.getFeedingTwoProgress(), firstClick.progress);

  const secondClick = restored.advanceFeedingTwo(['FISH1', 'FISH2']);
  assert.equal(secondClick.progress.currentFoodSize, 2);
  assert.equal(secondClick.progress.clicksAtSize, 0);
  assert.equal(secondClick.offers.FISH1, undefined);
  assert.ok(secondClick.offers.FISH2);

  restored.advanceFeedingTwo(['FISH1', 'FISH2']);
  const finalClick = restored.advanceFeedingTwo(['FISH1', 'FISH2']);
  assert.equal(finalClick.progress.complete, true);
  assert.equal(finalClick.progress.currentFoodSize, 2);
  assert.equal(finalClick.progress.clicksAtSize, 2);
  assert.equal(restored.advanceFeedingTwo(['FISH1', 'FISH2']).changed, false);

  restored.setMode('feeding-1');
  restored.setMode('feeding-2');
  assert.deepEqual(restored.getFeedingTwoProgress(), {
    currentFoodSize: 1,
    clicksAtSize: 0,
    clicksPerSize: 2,
    complete: false,
  });
  assert.equal(restored.getPlayerFeedingTwoFood('FISH1'), null);
});

test('associates validated color hex codes with player IDs and persists them', () => {
  const gameState = new GameState();
  gameState.startNewGame([
    { playerId: 'fish1', color: '#aBc' },
    { playerId: 'fish2', color: '112233' },
  ]);

  assert.deepEqual(gameState.getDashboardState().players.map(({ playerId, color }) => ({
    playerId,
    color,
  })), [
    { playerId: 'FISH1', color: '#ABC' },
    { playerId: 'FISH2', color: '#112233' },
  ]);
  assert.deepEqual(gameState.getPersistentState().players.map(({ playerId, color }) => ({
    playerId,
    color,
  })), [
    { playerId: 'FISH1', color: '#ABC' },
    { playerId: 'FISH2', color: '#112233' },
  ]);
});

test('rejects invalid player color codes without replacing the active game', () => {
  const gameState = new GameState();
  gameState.startNewGame(codes);
  const gameID = gameState.gameID;

  assert.throws(() => gameState.startNewGame([
    { playerId: 'FISH1', color: 'red' },
  ]), /invalid hexadecimal color/);
  assert.equal(gameState.gameID, gameID);
  assert.equal(gameState.findPlayerId('FISH1'), 'FISH1');
});

test('generates a different game ID when starting a new game', () => {
  const gameState = new GameState();
  gameState.startNewGame(codes);
  const firstGameID = gameState.gameID;

  gameState.startNewGame(codes);

  assert.match(gameState.gameID, /^[A-Z0-9]{6}$/);
  assert.notEqual(gameState.gameID, firstGameID);
});

test('restores persisted game state with claims disconnected and preserves its Game ID', () => {
  const original = new GameState();
  original.startNewGame(codes.map((playerId, index) => ({
    playerId,
    color: index === 0 ? '#123456' : null,
  })));
  const claim = original.claimPlayerId('FISH1');
  original.markPlayerConnected('FISH1', claim.playerToken, 'socket-1');
  const savedState = original.getPersistentState();

  const restored = new GameState();
  restored.restorePersistentState(savedState);

  assert.equal(restored.gameID, original.gameID);
  assert.equal(restored.getDashboardState().players[0].color, '#123456');
  assert.deepEqual(restored.getDashboardState().players[0], {
    playerId: 'FISH1',
    color: '#123456',
    cardState: 'welcome',
    playerName: '',
    playerVariableStatus: 'welcome',
    status: 'joined',
    connectionStatus: 'disconnected',
  });
  assert.deepEqual(restored.claimPlayerId('FISH1', claim.playerToken), {
    ok: true,
    playerId: 'FISH1',
    playerToken: claim.playerToken,
    newlyClaimed: false,
  });
});

test('rejects invalid persisted game state', () => {
  const gameState = new GameState();

  assert.throws(() => gameState.restorePersistentState({}), /invalid Game ID/);
  assert.throws(() => gameState.restorePersistentState({
    gameID: 'ABC123',
    players: [{ playerId: 'FISH1', playerToken: 42 }],
  }), /invalid player token/);
  assert.throws(() => gameState.restorePersistentState({
    gameID: 'ABC123',
    players: [{ playerId: 'FISH1', playerToken: null }, { playerId: 'fish1', playerToken: null }],
  }), /unique/);
});

test('restores previous saved states without color fields', () => {
  const gameState = new GameState();
  gameState.restorePersistentState({
    version: 1,
    gameID: 'ABC123',
    players: [{ playerId: 'FISH1', playerToken: null }],
  });

  assert.equal(gameState.getDashboardState().players[0].color, null);
  assert.deepEqual(gameState.getFoodDatabase(), []);
});

test('upgrades the previous initialized status value to welcome', () => {
  const gameState = new GameState();
  gameState.restorePersistentState({
    version: 1,
    gameID: 'ABC123',
    players: [{
      playerId: 'FISH1',
      playerToken: 'existing-token',
      variables: {
        name: 'Ada',
        strength: 1,
        speed: 1,
        status: 'init',
      },
    }],
  });

  assert.equal(gameState.getPlayerVariables('FISH1').status, 'welcome');
  assert.equal(gameState.getDashboardState().players[0].playerVariableStatus, 'welcome');
});

test('restores persisted food database and rejects invalid food data', () => {
  const gameState = new GameState();
  const foodDatabase = [{
    name: 'Kelp',
    foodSize: 3,
    speedModifier: 0,
    strengthModifier: 2,
    mutationModifier: 1,
    flavorText: 'Salty and strong.',
  }];
  const persistedState = {
    version: 1,
    gameID: 'ABC123',
    players: [{ playerId: 'FISH1', playerToken: null }],
    foodDatabase,
  };

  gameState.restorePersistentState(persistedState);

  assert.deepEqual(gameState.getFoodDatabase(), foodDatabase);
  assert.deepEqual(gameState.getPersistentState().foodDatabase, foodDatabase);
  assert.throws(() => gameState.restorePersistentState({
    ...persistedState,
    foodDatabase: [{ ...foodDatabase[0], foodSize: 'large' }],
  }), /integer food size and modifiers/);
  assert.deepEqual(gameState.getFoodDatabase(), foodDatabase);
});

test('chooses food in database order and persists progress without repeats', () => {
  const gameState = new GameState();
  const foods = [
    {
      name: 'Large kelp',
      foodSize: 2,
      speedModifier: 1,
      strengthModifier: 1,
      mutationModifier: 0,
      flavorText: 'Too big.',
    },
    {
      name: 'Tiny pearl',
      foodSize: 1,
      speedModifier: 2,
      strengthModifier: 0,
      mutationModifier: 1,
      flavorText: 'A tiny treat.',
    },
  ];
  gameState.startNewGame(codes, foods);

  assert.deepEqual(gameState.chooseFoodForFeeding(), foods[0]);
  assert.deepEqual(gameState.getCurrentFood(), foods[0]);
  assert.deepEqual(gameState.getPersistentState().currentFood, foods[0]);
  assert.equal(gameState.getPersistentState().nextFoodIndex, 1);
  assert.deepEqual(gameState.chooseFoodForFeeding(), foods[1]);
  assert.equal(gameState.chooseFoodForFeeding(), null);

  const restored = new GameState();
  restored.restorePersistentState(gameState.getPersistentState());
  assert.deepEqual(restored.getCurrentFood(), foods[1]);
  assert.equal(restored.chooseFoodForFeeding(), null);
  restored.startNewGame(codes, foods);
  assert.equal(restored.getCurrentFood(), null);
});

test('validates modes, locks character selection, and restarts Feeding 1 after leaving', () => {
  const gameState = new GameState();
  const foods = Array.from({ length: 3 }, (_, index) => ({
    name: `Food ${index + 1}`,
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: 0,
    mutationModifier: 0,
    flavorText: `Flavor ${index + 1}`,
  }));
  gameState.startNewGame(codes, foods);

  assert.deepEqual(gameState.getModeOptions().map(({ id }) => id), [
    'character-selection',
    'feeding-1',
    'feeding-2',
    'combat-1',
  ]);
  assert.equal(gameState.getModeState().id, 'character-selection');
  assert.deepEqual(gameState.setMode('unknown'), { ok: false, error: 'invalid_mode' });

  const firstFeeding = gameState.setMode('feeding-1');
  assert.equal(firstFeeding.ok, true);
  assert.equal(firstFeeding.changed, true);
  assert.equal(gameState.getModeState().characterSelectionLocked, true);
  assert.deepEqual(gameState.chooseFoodForFeeding(), foods[0]);
  assert.deepEqual(gameState.getFeedingProgress(), { index: 1, total: foods.length });
  assert.equal(gameState.setMode('feeding-1').changed, false);
  assert.equal(gameState.getPersistentState().nextFoodIndex, 1);

  gameState.setMode('feeding-2');
  assert.equal(gameState.getCurrentFood(), null);
  assert.equal(gameState.getPersistentState().nextFoodIndex, 0);
  assert.deepEqual(gameState.setMode('character-selection'), {
    ok: false,
    error: 'character_selection_locked',
  });

  gameState.setMode('feeding-1');
  assert.equal(gameState.getPersistentState().nextFoodIndex, 0);
  assert.deepEqual(gameState.getFeedingProgress(), { index: 0, total: foods.length });
  assert.deepEqual(gameState.chooseFoodForFeeding(), foods[0]);
});

test('persists active mode and selection lock and resets both for a new game', () => {
  const gameState = new GameState();
  gameState.startNewGame(codes);
  gameState.setMode('combat-1');

  const restored = new GameState();
  restored.restorePersistentState(gameState.getPersistentState());
  assert.equal(restored.getModeState().id, 'combat-1');
  assert.equal(restored.getModeState().characterSelectionLocked, true);

  restored.startNewGame(codes);
  assert.equal(restored.getModeState().id, 'character-selection');
  assert.equal(restored.getModeState().characterSelectionLocked, false);
});

test('migrates a previous random-selection save to its first unserved food row', () => {
  const gameState = new GameState();
  const foods = Array.from({ length: 4 }, (_, index) => ({
    name: `Food ${index + 1}`,
    foodSize: index % 2 + 1,
    speedModifier: 0,
    strengthModifier: 0,
    mutationModifier: 0,
    flavorText: `Flavor ${index + 1}`,
  }));
  gameState.restorePersistentState({
    version: 1,
    gameID: 'ABC123',
    players: [{ playerId: 'FISH1', playerToken: null }],
    foodDatabase: foods,
    currentFood: foods[2],
    fedFoodIndexes: [0, 2],
    feedingClickCount: 2,
  });

  assert.equal(gameState.getModeState().id, 'feeding-1');
  assert.equal(gameState.getModeState().characterSelectionLocked, true);
  assert.equal(gameState.getPersistentState().nextFoodIndex, 1);
  assert.deepEqual(gameState.chooseFoodForFeeding(), foods[1]);
  assert.deepEqual(gameState.chooseFoodForFeeding(), foods[3]);
  assert.equal(gameState.chooseFoodForFeeding(), null);
});

test('allows one player token per ID and reports dashboard status', () => {
  const gameState = new GameState();
  gameState.startNewGame(codes);

  const claim = gameState.claimPlayerId('fish1');
  assert.equal(claim.ok, true);
  assert.equal(typeof claim.playerToken, 'string');
  assert.deepEqual(gameState.claimPlayerId('FISH1', 'another-player'), {
    ok: false,
    error: 'player_id_taken',
  });
  assert.deepEqual(gameState.claimPlayerId('FISH1', claim.playerToken), {
    ...claim,
    newlyClaimed: false,
  });

  const dashboardState = gameState.getDashboardState();
  assert.equal(dashboardState.gameID, gameState.gameID);
  assert.deepEqual(dashboardState.players[0], {
    playerId: 'FISH1',
    color: null,
    cardState: 'welcome',
    playerName: '',
    playerVariableStatus: 'welcome',
    status: 'joined',
    connectionStatus: 'disconnected',
  });
  assert.deepEqual(dashboardState.players[1], {
    playerId: 'FISH2',
    color: null,
    cardState: 'available',
    playerName: 'nobody',
    playerVariableStatus: 'welcome',
    status: 'available',
    connectionStatus: 'not joined',
  });
});

test('stores initialized player variables only for the active claim', () => {
  const gameState = new GameState();
  gameState.startNewGame(codes);
  const claim = gameState.claimPlayerId('FISH1');
  const variables = {
    name: 'Ada Lovelace',
    strength: 8,
    speed: 4,
    size: 1,
    mutation: 0,
    status: 'ready',
  };

  assert.deepEqual(gameState.setPlayerVariables('FISH1', claim.playerToken, variables), {
    name: '',
    strength: playerVariableDefaults.strength,
    speed: playerVariableDefaults.speed,
    size: 1,
    mutation: 0,
    status: 'welcome',
  });
  assert.deepEqual(gameState.getPlayerVariables('FISH1'), variables);
  assert.equal(gameState.getDashboardState().players[0].cardState, 'welcome');
  assert.equal(gameState.getDashboardState().players[0].playerName, 'Ada Lovelace');
  assert.equal(gameState.getDashboardState().players[0].playerVariableStatus, 'ready');
  assert.equal(gameState.setPlayerVariables('FISH1', 'wrong-token', variables), null);
  assert.throws(() => gameState.setPlayerVariables('FISH1', claim.playerToken, {
    ...variables,
    name: 'x'.repeat(81),
  }), /invalid value/);
  assert.throws(() => gameState.setPlayerVariables('FISH1', claim.playerToken, {
    ...variables,
    strength: Number.NaN,
  }), /invalid value/);
  assert.throws(() => gameState.setPlayerVariables('FISH1', claim.playerToken, {
    ...variables,
    unsupported: true,
  }), /unsupported field/);
  assert.deepEqual(gameState.getPlayerVariables('FISH1'), variables);
});

test('persists and restores initialized player variables', () => {
  const gameState = new GameState();
  gameState.startNewGame(codes);
  const claim = gameState.claimPlayerId('FISH1');
  const variables = {
    name: 'Ada',
    strength: 12,
    speed: 7,
    size: 1,
    mutation: 0,
    status: 'in-game',
  };
  gameState.setPlayerVariables('FISH1', claim.playerToken, variables);

  const savedPlayer = gameState.getPersistentState().players[0];
  assert.equal(savedPlayer.cardState, 'welcome');
  assert.deepEqual(savedPlayer.variables, variables);

  const restored = new GameState();
  restored.restorePersistentState(gameState.getPersistentState());
  assert.deepEqual(restored.getPlayerVariables('FISH1'), variables);
  assert.deepEqual(restored.getDashboardState().players[0], {
    playerId: 'FISH1',
    color: null,
    cardState: 'welcome',
    playerName: 'Ada',
    playerVariableStatus: 'in-game',
    status: 'joined',
    connectionStatus: 'disconnected',
  });
});

test('migrates an unnamed retry to the next generated name when restoring a save', () => {
  const gameState = new GameState();
  gameState.startNewGame(['FISH1']);
  gameState.startPlayerRun('FISH1', 'Bob');
  const savedState = gameState.getPersistentState();
  const savedPlayer = savedState.players[0];
  savedPlayer.lifeState.runs.push({ name: '', foodsEaten: [] });
  savedPlayer.lifeState.currentRunIndex = 1;
  savedPlayer.lifeState.alive = true;
  savedPlayer.variables.name = '';
  savedPlayer.variables.strength = playerVariableDefaults.strength;
  savedPlayer.variables.status = 'welcome';

  const restored = new GameState();
  restored.restorePersistentState(savedState);

  assert.equal(restored.getPlayerLifecycle('FISH1').needsName, false);
  assert.equal(restored.getPlayerVariables('FISH1').name, 'Bob 2');
  assert.equal(restored.getPlayerLifecycle('FISH1').runs[1].name, 'Bob 2');
});

test('initializes fish parts and applies eligible weighted mutations on a prepared retry', () => {
  const gameState = new GameState();
  const food = {
    name: 'Mutagenic Kelp',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: -20,
    mutationModifier: 10,
    flavorText: '',
  };
  const partsDatabase = [
    {
      part: 'fin',
      defaultCount: 1,
      minimumMutationScore: 2,
      mutationWeight: 2,
      minChange: 2,
      maxChange: 2,
    },
    {
      part: 'scale',
      defaultCount: 0,
      minimumMutationScore: 2,
      mutationWeight: 1,
      minChange: 1,
      maxChange: 1,
    },
    {
      part: 'gill',
      defaultCount: 4,
      minimumMutationScore: 0,
      mutationWeight: 0,
      minChange: 1,
      maxChange: 1,
    },
  ];
  gameState.startNewGame(['FISH1'], [food], [food], partsDatabase);
  assert.deepEqual(gameState.getPlayerLifecycle('FISH1').parts, [
    { part: 'fin', count: 1, defaultCount: 1 },
    { part: 'scale', count: 0, defaultCount: 0 },
    { part: 'gill', count: 4, defaultCount: 4 },
  ]);
  gameState.claimPlayerId('FISH1');
  assert.equal(gameState.startPlayerRun('FISH1', 'Fin').ok, true);

  gameState.setMode('feeding-1');
  const offeredFood = gameState.chooseFoodForFeeding();
  gameState.setPlayerPendingFood('FISH1', 'feeding-1', offeredFood);
  assert.equal(gameState.resolvePlayerFood('FISH1', 'eat', offeredFood).dead, true);
  assert.equal(gameState.getPlayerLifecycle('FISH1').mutation, 10);

  let probabilityRollCount = 0;
  const controlledRandom = (...args) => {
    if (args.length === 1 && args[0] === 2 ** 32) {
      probabilityRollCount += 1;
      return probabilityRollCount === 1 ? 0 : (2 ** 32) - 1;
    }
    if (args.length === 2) return args[0];
    if (args.length === 1 && args[0] === 2) return 1;
    throw new Error(`Unexpected random bounds: ${args.join(', ')}`);
  };
  const prepared = gameState.preparePlayerRun('FISH1', controlledRandom);

  assert.equal(prepared.ok, true);
  assert.equal(probabilityRollCount, 2);
  assert.deepEqual(gameState.getPlayerLifecycle('FISH1').parts, [
    { part: 'fin', count: 0, defaultCount: 1 },
    { part: 'scale', count: 0, defaultCount: 0 },
    { part: 'gill', count: 4, defaultCount: 4 },
  ]);
  assert.deepEqual(gameState.getPlayerLifecycle('FISH1').lastActionResult, {
    action: 'mutation',
    food: null,
    changes: { strength: 0, speed: 0, mutation: 0, size: 0 },
    partChanges: [{ part: 'fin', before: 1, delta: -1, after: 0 }],
  });

  const savedState = gameState.getPersistentState();
  const restored = new GameState();
  restored.restorePersistentState(savedState);
  assert.deepEqual(restored.getFishPartsDatabase(), partsDatabase);
  assert.deepEqual(restored.getPlayerLifecycle('FISH1').parts, [
    { part: 'fin', count: 0, defaultCount: 1 },
    { part: 'scale', count: 0, defaultCount: 0 },
    { part: 'gill', count: 4, defaultCount: 4 },
  ]);
  assert.deepEqual(
    restored.getPlayerLifecycle('FISH1').lastActionResult.partChanges,
    [{ part: 'fin', before: 1, delta: -1, after: 0 }],
  );
});

test('preserves default fish part counts when mutation score is below ten', () => {
  const gameState = new GameState();
  const food = {
    name: 'Mutagenic Kelp',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: -20,
    mutationModifier: 9,
    flavorText: '',
  };
  const partsDatabase = [
    {
      part: 'fin',
      defaultCount: 2,
      minimumMutationScore: 0,
      mutationWeight: 1,
      minChange: 1,
      maxChange: 1,
    },
    {
      part: 'scale',
      defaultCount: 0,
      minimumMutationScore: 0,
      mutationWeight: 1,
      minChange: 1,
      maxChange: 1,
    },
  ];
  gameState.startNewGame(['FISH1'], [food], [food], partsDatabase);
  gameState.claimPlayerId('FISH1');
  gameState.startPlayerRun('FISH1', 'Fin');
  gameState.setMode('feeding-1');
  const offeredFood = gameState.chooseFoodForFeeding();
  gameState.setPlayerPendingFood('FISH1', 'feeding-1', offeredFood);
  assert.equal(gameState.resolvePlayerFood('FISH1', 'eat', offeredFood).dead, true);

  const prepared = gameState.preparePlayerRun('FISH1', () => {
    throw new Error('Mutation rolls must be skipped below ten.');
  });

  assert.equal(prepared.ok, true);
  assert.equal(gameState.getPlayerLifecycle('FISH1').mutation, 9);
  assert.deepEqual(gameState.getPlayerLifecycle('FISH1').parts, [
    { part: 'fin', count: 2, defaultCount: 2 },
    { part: 'scale', count: 0, defaultCount: 0 },
  ]);
  assert.equal(gameState.getPlayerLifecycle('FISH1').lastActionResult, null);
});

test('guarantees a part change at mutation score ten when ordinary rolls miss', () => {
  const gameState = new GameState();
  const food = {
    name: 'Mutagenic Puffer',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: -20,
    mutationModifier: 10,
    flavorText: '',
  };
  gameState.startNewGame(['FISH1'], [food], [food], [
    {
      part: 'fin',
      defaultCount: 0,
      minimumMutationScore: 10,
      mutationWeight: 1,
      minChange: 1,
      maxChange: 1,
    },
    {
      part: 'tail',
      defaultCount: 0,
      minimumMutationScore: 10,
      mutationWeight: 1,
      minChange: 0,
      maxChange: 0,
    },
  ]);
  gameState.claimPlayerId('FISH1');
  gameState.startPlayerRun('FISH1', 'Fin');
  gameState.setMode('feeding-1');
  const offeredFood = gameState.chooseFoodForFeeding();
  gameState.setPlayerPendingFood('FISH1', 'feeding-1', offeredFood);
  assert.equal(gameState.resolvePlayerFood('FISH1', 'eat', offeredFood).dead, true);

  let probabilityRollCount = 0;
  const controlledRandom = (...args) => {
    if (args.length === 1 && args[0] === 2 ** 32) {
      probabilityRollCount += 1;
      return probabilityRollCount <= 2 ? (2 ** 32) - 1 : 0;
    }
    if (args.length === 2) return args[0];
    throw new Error(`Unexpected random bounds: ${args.join(', ')}`);
  };
  const prepared = gameState.preparePlayerRun('FISH1', controlledRandom);

  assert.equal(prepared.ok, true);
  assert.equal(gameState.getPlayerLifecycle('FISH1').mutation, 10);
  assert.equal(gameState.getPlayerLifecycle('FISH1').parts[0].count, 1);
  assert.deepEqual(gameState.getPlayerLifecycle('FISH1').lastActionResult.partChanges, [
    { part: 'fin', before: 0, delta: 1, after: 1 },
  ]);
});

test('skips the guarantee when eligible sheet bounds cannot change a part', () => {
  const gameState = new GameState();
  const food = {
    name: 'Mutagenic Puffer',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: -20,
    mutationModifier: 10,
    flavorText: '',
  };
  gameState.startNewGame(['FISH1'], [food], [food], [{
    part: 'fin',
    defaultCount: 0,
    minimumMutationScore: 10,
    mutationWeight: 1,
    minChange: 0,
    maxChange: 0,
  }]);
  gameState.claimPlayerId('FISH1');
  gameState.startPlayerRun('FISH1', 'Fin');
  gameState.setMode('feeding-1');
  const offeredFood = gameState.chooseFoodForFeeding();
  gameState.setPlayerPendingFood('FISH1', 'feeding-1', offeredFood);
  gameState.resolvePlayerFood('FISH1', 'eat', offeredFood);

  const prepared = gameState.preparePlayerRun('FISH1');
  const lifecycle = gameState.getPlayerLifecycle('FISH1');

  assert.equal(prepared.ok, true);
  assert.equal(lifecycle.parts[0].count, 0);
  assert.deepEqual(lifecycle.lastActionResult.partChanges, [
    { part: 'fin', before: 0, delta: 0, after: 0 },
  ]);
});

test('skips mutation on the alternate direct retry-start path below ten', () => {
  const gameState = new GameState();
  const food = {
    name: 'Puffer',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: -20,
    mutationModifier: 0,
    flavorText: '',
  };
  gameState.startNewGame(['FISH1'], [food], [food], [{
    part: 'fin',
    defaultCount: 2,
    minimumMutationScore: 0,
    mutationWeight: 1,
    minChange: 0,
    maxChange: 0,
  }]);
  gameState.claimPlayerId('FISH1');
  gameState.startPlayerRun('FISH1', 'Fin');
  gameState.setMode('feeding-1');
  const offeredFood = gameState.chooseFoodForFeeding();
  gameState.setPlayerPendingFood('FISH1', 'feeding-1', offeredFood);
  gameState.resolvePlayerFood('FISH1', 'eat', offeredFood);

  const retry = gameState.startPlayerRun('FISH1', 'Ignored');

  assert.equal(retry.ok, true);
  assert.equal(gameState.getPlayerLifecycle('FISH1').parts[0].count, 2);
  assert.equal(gameState.getPlayerLifecycle('FISH1').lastActionResult, null);
});

test('disconnecting retains the claim and stale socket disconnects do not override reconnects', () => {
  const gameState = new GameState();
  gameState.startNewGame(codes);
  const claim = gameState.claimPlayerId('FISH1');

  assert.equal(gameState.markPlayerConnected('FISH1', claim.playerToken, 'socket-1'), true);
  assert.equal(gameState.markPlayerDisconnected('FISH1', claim.playerToken, 'socket-1'), true);
  assert.equal(gameState.findPlayerId('FISH1'), 'FISH1');
  assert.equal(gameState.getDashboardState().players[0].status, 'joined');
  assert.equal(gameState.getDashboardState().players[0].connectionStatus, 'disconnected');

  assert.equal(gameState.markPlayerConnected('FISH1', claim.playerToken, 'socket-2'), true);
  assert.equal(gameState.markPlayerDisconnected('FISH1', claim.playerToken, 'socket-1'), false);
  assert.equal(gameState.getDashboardState().players[0].connectionStatus, 'connected');
});

test('reset preserves player IDs but invalidates player claims and tokens', () => {
  const gameState = new GameState();
  gameState.startNewGame(codes.map((playerId, index) => ({
    playerId,
    color: index === 0 ? '#ABCDEF' : null,
  })));
  const claim = gameState.claimPlayerId('FISH1');
  gameState.markPlayerConnected('FISH1', claim.playerToken, 'socket-1');

  gameState.resetGame();

  assert.equal(gameState.findPlayerId('FISH1'), 'FISH1');
  assert.equal(gameState.getDashboardState().players[0].color, '#ABCDEF');
  assert.deepEqual(gameState.getDashboardState().players[0], {
    playerId: 'FISH1',
    color: '#ABCDEF',
    cardState: 'available',
    playerName: 'nobody',
    playerVariableStatus: 'welcome',
    status: 'available',
    connectionStatus: 'not joined',
  });
  assert.deepEqual(gameState.claimPlayerId('FISH1', claim.playerToken), {
    ok: false,
    error: 'invalid_player_token',
  });
});
