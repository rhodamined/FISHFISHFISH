const { randomInt, randomUUID } = require('node:crypto');
// Shared player-variable defaults and keys are defined in shared/player-variables.js.
const { defaults: DEFAULT_PLAYER_VARIABLES } = require('../../shared/player-variables');
const { getGameMode, getModeOptions } = require('../game_modes');

const GAME_ID_CHARACTERS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const PLAYER_CARD_STATES = new Set(['available', 'welcome']);
const COMBAT_MATCHUP_PASSAGES = {
  gulp: {
    fight: '04-Combat-Gulp-Fight-001',
    flee: '04-Combat-Gulp-Flee-001',
    'give-up': '04-Combat-Gulp-Give-Up-001',
  },
  slurp: {
    fight: '04-Combat-Slurp-Fight-001',
    flee: '04-Combat-Slurp-Flee-001',
    'give-up': '04-Combat-Slurp-Give-Up-001',
  },
  'hear-it-out': {
    fight: '04-Combat-Hear-It-Out-Fight-001',
    flee: '04-Combat-Hear-It-Out-Flee-001',
    'give-up': '04-Combat-Hear-It-Out-Give-Up-001',
  },
};

class GameState {
  constructor() {
    this.players = new Map();
    this.fishPartsDatabase = [];
    this.foodDatabase = [];
    this.feedingTwoFoodDatabase = [];
    this.currentFood = null;
    this.fedFoodIndexes = new Set();
    this.nextFoodIndex = 0;
    this.feedingTwoCurrentFoodSize = null;
    this.feedingTwoClicksAtSize = 0;
    this.feedingTwoOffers = new Map();
    this.feedingTwoEncountered = new Map();
    this.combatEncounter = null;
    this.modeId = 'character-selection';
    this.characterSelectionLocked = false;
    this.gameID = null;
    this.issuedGameIDs = new Set();
  }

  // Start a game only after validating its full player-ID list.
  startNewGame(
    players,
    foodDatabase = [],
    feedingTwoFoodDatabase = foodDatabase,
    fishPartsDatabase = [],
  ) {
    const normalizedPlayers = this.normalizePlayers(players);
    const normalizedFoodDatabase = this.normalizeFoodDatabase(foodDatabase);
    const normalizedFeedingTwoFoodDatabase = this.normalizeFoodDatabase(feedingTwoFoodDatabase);
    const normalizedFishPartsDatabase = this.normalizeFishPartsDatabase(fishPartsDatabase);
    const gameID = this.createGameID();
    this.fishPartsDatabase = normalizedFishPartsDatabase;
    this.players = new Map(normalizedPlayers.map(({ playerId, color }) => [
      playerId,
      {
        color,
        cardState: 'available',
        variables: { ...DEFAULT_PLAYER_VARIABLES },
        lifeState: this.createPlayerLifeState(),
        playerToken: null,
        socketId: null,
        connected: false,
      },
    ]));
    this.foodDatabase = normalizedFoodDatabase;
    this.feedingTwoFoodDatabase = normalizedFeedingTwoFoodDatabase;
    this.currentFood = null;
    this.fedFoodIndexes = new Set();
    this.nextFoodIndex = 0;
    this.resetFeedingTwoState();
    this.combatEncounter = null;
    this.modeId = 'character-selection';
    this.characterSelectionLocked = false;
    this.gameID = gameID;
    return gameID;
  }

  restorePersistentState(state) {
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      throw new Error('Saved game state must be an object.');
    }
    if (typeof state.gameID !== 'string' || !/^[A-Z0-9]{6}$/.test(state.gameID)) {
      throw new Error('Saved game state contains an invalid Game ID.');
    }
    if (!Array.isArray(state.players) || state.players.length === 0) {
      throw new Error('Saved game state must contain at least one Player ID.');
    }

    const normalizedFishPartsDatabase = this.normalizeFishPartsDatabase(
      state.fishPartsDatabase ?? [],
    );
    const normalizedPlayers = this.normalizePlayers(state.players.map((player, index) => {
      if (!player || typeof player !== 'object' || Array.isArray(player)) {
        throw new Error(`Saved player ${index + 1} must be an object.`);
      }
      if (player.playerToken !== null
        && (typeof player.playerToken !== 'string' || player.playerToken.length === 0)) {
        throw new Error(`Saved player ${index + 1} has an invalid player token.`);
      }
      const cardState = player.cardState
        ?? (player.playerToken ? 'welcome' : 'available');
      if (!PLAYER_CARD_STATES.has(cardState)
        || cardState !== (player.playerToken ? 'welcome' : 'available')) {
        throw new Error(`Saved player ${index + 1} has an invalid card state.`);
      }
      try {
        const variables = this.normalizePlayerVariables(player.variables);
        this.normalizePlayerLifeState(player.lifeState, variables, normalizedFishPartsDatabase);
      } catch (error) {
        throw new Error(`Saved player ${index + 1} has invalid player variables.`, { cause: error });
      }
      return player;
    }));
    const normalizedFoodDatabase = this.normalizeFoodDatabase(state.foodDatabase ?? []);
    const normalizedFeedingTwoFoodDatabase = this.normalizeFoodDatabase(
      state.feedingTwoFoodDatabase ?? state.foodDatabase ?? [],
    );
    const normalizedCurrentFood = state.currentFood
      ? this.normalizeFoodDatabase([state.currentFood])[0]
      : null;
    let normalizedFedFoodIndexes;
    if (state.fedFoodIndexes === undefined) {
      normalizedFedFoodIndexes = new Set();
      if (normalizedCurrentFood) {
        const currentFoodIndex = normalizedFoodDatabase.findIndex((food) => (
          this.areFoodItemsEqual(food, normalizedCurrentFood)
        ));
        if (currentFoodIndex !== -1) normalizedFedFoodIndexes.add(currentFoodIndex);
      }
    } else {
      if (!Array.isArray(state.fedFoodIndexes)
        || state.fedFoodIndexes.some((index) => (
          !Number.isInteger(index)
          || index < 0
          || index >= normalizedFoodDatabase.length
        ))
        || new Set(state.fedFoodIndexes).size !== state.fedFoodIndexes.length) {
        throw new Error('Saved game state contains invalid fed food indexes.');
      }
      normalizedFedFoodIndexes = new Set(state.fedFoodIndexes);
    }
    const nextFoodIndex = state.nextFoodIndex
      ?? normalizedFoodDatabase.findIndex((food, index) => (
        food && !normalizedFedFoodIndexes.has(index)
      ));
    const normalizedNextFoodIndex = nextFoodIndex === -1
      ? normalizedFoodDatabase.length
      : nextFoodIndex;
    if (!Number.isInteger(normalizedNextFoodIndex)
      || normalizedNextFoodIndex < 0
      || normalizedNextFoodIndex > normalizedFoodDatabase.length) {
      throw new Error('Saved game state contains an invalid next food index.');
    }
    const inferredModeId = state.currentFood
      || normalizedFedFoodIndexes.size > 0
      || normalizedNextFoodIndex > 0
      ? 'feeding-1'
      : 'character-selection';
    const modeId = state.modeId ?? inferredModeId;
    if (!getGameMode(modeId)) {
      throw new Error('Saved game state contains an invalid mode.');
    }
    const characterSelectionLocked = state.characterSelectionLocked
      ?? (modeId !== 'character-selection');
    if (typeof characterSelectionLocked !== 'boolean'
      || (modeId !== 'character-selection' && !characterSelectionLocked)) {
      throw new Error('Saved game state contains an invalid character-selection lock.');
    }

    this.players = new Map(normalizedPlayers.map(({ playerId, color }, index) => [
      playerId,
      {
        playerToken: state.players[index].playerToken,
        color,
        cardState: state.players[index].cardState
          ?? (state.players[index].playerToken ? 'welcome' : 'available'),
        variables: this.normalizePlayerVariables(state.players[index].variables),
        lifeState: this.normalizePlayerLifeState(
          state.players[index].lifeState,
          this.normalizePlayerVariables(state.players[index].variables),
          normalizedFishPartsDatabase,
        ),
        socketId: null,
        connected: false,
      },
    ]));
    for (const player of this.players.values()) {
      player.variables.mutation = player.lifeState.mutation;
      this.syncPlayerName(player);
      this.syncPlayerSize(player);
      if (player.lifeState.currentRunIndex !== null && !player.lifeState.alive) {
        player.variables.strength = 0;
        player.variables.status = 'dead';
        player.lifeState.pendingFood = null;
      }
    }
    this.fishPartsDatabase = normalizedFishPartsDatabase;
    this.foodDatabase = normalizedFoodDatabase;
    this.feedingTwoFoodDatabase = normalizedFeedingTwoFoodDatabase;
    this.currentFood = normalizedCurrentFood;
    this.fedFoodIndexes = normalizedFedFoodIndexes;
    this.nextFoodIndex = normalizedNextFoodIndex;
    this.restoreFeedingTwoState(state.feedingTwoState);
    this.modeId = modeId;
    this.combatEncounter = this.normalizeCombatEncounter(state.combatEncounter);
    this.characterSelectionLocked = characterSelectionLocked;
    this.gameID = state.gameID;
    this.issuedGameIDs.add(state.gameID);
  }

  getPersistentState() {
    return {
      version: 1,
      gameID: this.gameID,
      fishPartsDatabase: this.fishPartsDatabase.map((part) => ({ ...part })),
      foodDatabase: this.foodDatabase.map((food) => ({ ...food })),
      feedingTwoFoodDatabase: this.feedingTwoFoodDatabase.map((food) => ({ ...food })),
      currentFood: this.currentFood ? { ...this.currentFood } : null,
      fedFoodIndexes: Array.from(this.fedFoodIndexes),
      nextFoodIndex: this.nextFoodIndex,
      feedingTwoState: this.getFeedingTwoState(),
      combatEncounter: this.cloneCombatEncounter(),
      modeId: this.modeId,
      characterSelectionLocked: this.characterSelectionLocked,
      players: Array.from(this.players, ([playerId, player]) => ({
        playerId,
        color: player.color,
        cardState: player.cardState,
        variables: { ...player.variables },
        lifeState: this.clonePlayerLifeState(player.lifeState),
        playerToken: player.playerToken,
      })),
    };
  }

  createGameID() {
    if (this.issuedGameIDs.size >= GAME_ID_CHARACTERS.length ** 6) {
      throw new Error('Unable to generate a unique game ID.');
    }

    let gameID;
    do {
      gameID = Array.from({ length: 6 }, () => (
        GAME_ID_CHARACTERS[randomInt(GAME_ID_CHARACTERS.length)]
      )).join('');
    } while (this.issuedGameIDs.has(gameID));

    this.issuedGameIDs.add(gameID);
    return gameID;
  }

  // Validate and normalize a spreadsheet result without changing active game state.
  normalizePlayerIds(playerIds) {
    return this.normalizePlayers(playerIds).map(({ playerId }) => playerId);
  }

  normalizePlayers(players) {
    if (!Array.isArray(players) || players.length === 0) {
      throw new Error('Google Sheets must provide at least one player ID.');
    }

    const normalizedPlayers = players.map((player, index) => {
      const playerId = typeof player === 'string' ? player : player?.playerId;
      if (typeof playerId !== 'string' || playerId.trim() === '') {
        throw new Error(`Player ID ${index + 1} must be a non-empty string.`);
      }

      const colorValue = typeof player === 'string' ? null : player.color;
      let color = null;
      if (colorValue !== null && colorValue !== undefined && colorValue !== '') {
        if (typeof colorValue !== 'string') {
          throw new Error(`Player ${index + 1} color must be a hexadecimal color code.`);
        }
        const hex = colorValue.trim().replace(/^#/, '');
        if (!/^(?:[0-9A-F]{3,4}|[0-9A-F]{6}|[0-9A-F]{8})$/i.test(hex)) {
          throw new Error(`Player ${index + 1} has an invalid hexadecimal color code.`);
        }
        color = `#${hex.toUpperCase()}`;
      }

      return { playerId: playerId.trim().toUpperCase(), color };
    });

    const playerIds = normalizedPlayers.map(({ playerId }) => playerId);
    if (new Set(playerIds).size !== playerIds.length) {
      throw new Error('Google Sheets must provide unique player IDs.');
    }

    return normalizedPlayers;
  }

  normalizeFoodDatabase(foodDatabase) {
    if (!Array.isArray(foodDatabase)) {
      throw new Error('Google Sheets must provide the food database as a list.');
    }

    return foodDatabase.map((food, index) => {
      if (!food || typeof food !== 'object' || Array.isArray(food)) {
        throw new Error(`Food item ${index + 1} must be an object.`);
      }

      const { name, speedModifier, strengthModifier, mutationModifier, flavorText } = food;
      const hasFoodSize = Object.hasOwn(food, 'foodSize');
      const hasLegacySize = Object.hasOwn(food, 'size');
      const foodSize = hasFoodSize ? food.foodSize : food.size;
      if (hasFoodSize && hasLegacySize && food.foodSize !== food.size) {
        throw new Error(`Food item ${index + 1} has conflicting food size fields.`);
      }
      if (typeof name !== 'string' || name.trim() === '') {
        throw new Error(`Food item ${index + 1} must have a non-empty name.`);
      }
      if (![foodSize, speedModifier, strengthModifier, mutationModifier].every(Number.isInteger)) {
        throw new Error(`Food item ${index + 1} must have integer food size and modifiers.`);
      }
      if (typeof flavorText !== 'string') {
        throw new Error(`Food item ${index + 1} must have flavor text as a string.`);
      }

      return {
        name: name.trim(),
        foodSize,
        speedModifier,
        strengthModifier,
        mutationModifier,
        flavorText,
      };
    });
  }

  normalizeFishPartsDatabase(fishPartsDatabase) {
    if (!Array.isArray(fishPartsDatabase)) {
      throw new Error('Google Sheets must provide the fish-parts database as a list.');
    }

    const seenParts = new Set();
    return fishPartsDatabase.map((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error(`Fish-parts item ${index + 1} must be an object.`);
      }

      const {
        part: partValue,
        defaultCount,
        minimumMutationScore,
        mutationWeight,
        minChange,
        maxChange,
      } = entry;
      if (typeof partValue !== 'string' || partValue.trim() === '') {
        throw new Error(`Fish-parts item ${index + 1} must have a non-empty part name.`);
      }
      const part = partValue.trim();
      const partKey = part.toLowerCase();
      if (seenParts.has(partKey)) {
        throw new Error(`Fish-parts item ${index + 1} duplicates part "${part}".`);
      }
      if (!Number.isSafeInteger(defaultCount) || defaultCount < 0) {
        throw new Error(`Fish-parts item ${index + 1} must have a non-negative integer default count.`);
      }
      if (!Number.isSafeInteger(minimumMutationScore) || minimumMutationScore < 0) {
        throw new Error(`Fish-parts item ${index + 1} must have a non-negative integer minimum mutation score.`);
      }
      if (typeof mutationWeight !== 'number'
        || !Number.isFinite(mutationWeight)
        || mutationWeight < 0) {
        throw new Error(`Fish-parts item ${index + 1} must have a non-negative finite mutation weight.`);
      }
      if (!Number.isSafeInteger(minChange)
        || !Number.isSafeInteger(maxChange)
        || minChange < 0
        || maxChange < minChange
        || maxChange >= 2 ** 48) {
        throw new Error(`Fish-parts item ${index + 1} must have valid non-negative integer change bounds.`);
      }

      seenParts.add(partKey);
      return {
        part,
        defaultCount,
        minimumMutationScore,
        mutationWeight,
        minChange,
        maxChange,
      };
    });
  }

  getFoodDatabase() {
    return this.foodDatabase.map((food) => ({ ...food }));
  }

  getFishPartsDatabase() {
    return this.fishPartsDatabase.map((part) => ({ ...part }));
  }

  getFeedingTwoFoodDatabase() {
    return this.feedingTwoFoodDatabase.map((food) => ({ ...food }));
  }

  getFeedingTwoSizes() {
    return [...new Set(this.feedingTwoFoodDatabase.map((food) => food.foodSize))]
      .sort((first, second) => first - second);
  }

  resetFeedingTwoState() {
    this.feedingTwoCurrentFoodSize = this.getFeedingTwoSizes()[0] ?? null;
    this.feedingTwoClicksAtSize = 0;
    this.feedingTwoOffers = new Map();
    this.feedingTwoEncountered = new Map(
      Array.from(this.players.keys(), (playerId) => [playerId, new Set()]),
    );
  }

  getFeedingTwoState() {
    return {
      currentFoodSize: this.feedingTwoCurrentFoodSize,
      clicksAtSize: this.feedingTwoClicksAtSize,
      offers: Object.fromEntries(this.feedingTwoOffers),
      encountered: Object.fromEntries(
        Array.from(this.feedingTwoEncountered, ([playerId, foodIndexes]) => [
          playerId,
          Array.from(foodIndexes),
        ]),
      ),
    };
  }

  restoreFeedingTwoState(state) {
    if (state === undefined || state === null) {
      this.resetFeedingTwoState();
      return;
    }

    const sizes = this.getFeedingTwoSizes();
    const currentFoodSize = state.currentFoodSize === undefined
      ? state.currentSize
      : state.currentFoodSize;
    if (state.currentFoodSize !== undefined
      && state.currentSize !== undefined
      && state.currentFoodSize !== state.currentSize) {
      throw new Error('Saved Feeding 2 state has conflicting food size fields.');
    }
    if (currentFoodSize === undefined) {
      throw new Error('Saved Feeding 2 state is invalid.');
    }
    if ((currentFoodSize !== null && !sizes.includes(currentFoodSize))
      || (currentFoodSize === null && sizes.length > 0)
      || !Number.isInteger(state.clicksAtSize)
      || state.clicksAtSize < 0
      || (state.clicksAtSize > 1
        && !(state.clicksAtSize === 2
          && sizes.indexOf(currentFoodSize) === sizes.length - 1))
      || !state.offers
      || typeof state.offers !== 'object'
      || Array.isArray(state.offers)
      || !state.encountered
      || typeof state.encountered !== 'object'
      || Array.isArray(state.encountered)) {
      throw new Error('Saved Feeding 2 state is invalid.');
    }

    const offers = new Map();
    for (const [playerId, foodIndex] of Object.entries(state.offers)) {
      if (!this.players.has(playerId)
        || !Number.isInteger(foodIndex)
        || foodIndex < 0
        || foodIndex >= this.feedingTwoFoodDatabase.length) {
        throw new Error('Saved Feeding 2 offers are invalid.');
      }
      offers.set(playerId, foodIndex);
    }

    const encountered = new Map();
    for (const playerId of this.players.keys()) {
      const foodIndexes = state.encountered[playerId] ?? [];
      if (!Array.isArray(foodIndexes)
        || foodIndexes.some((foodIndex) => (
          !Number.isInteger(foodIndex)
          || foodIndex < 0
          || foodIndex >= this.feedingTwoFoodDatabase.length
        ))
        || new Set(foodIndexes).size !== foodIndexes.length) {
        throw new Error(`Saved Feeding 2 encounter history for ${playerId} is invalid.`);
      }
      encountered.set(playerId, new Set(foodIndexes));
      const offer = offers.get(playerId);
      if (offer !== undefined && !encountered.get(playerId).has(offer)) {
        throw new Error(`Saved Feeding 2 offer for ${playerId} was not marked as encountered.`);
      }
    }
    if (Object.keys(state.encountered).some((playerId) => !this.players.has(playerId))) {
      throw new Error('Saved Feeding 2 encounter history contains an unknown player.');
    }

    this.feedingTwoCurrentFoodSize = currentFoodSize;
    this.feedingTwoClicksAtSize = state.clicksAtSize;
    this.feedingTwoOffers = offers;
    this.feedingTwoEncountered = encountered;
  }

  getFeedingTwoProgress() {
    const sizes = this.getFeedingTwoSizes();
    const sizeIndex = sizes.indexOf(this.feedingTwoCurrentFoodSize);
    const complete = sizeIndex === sizes.length - 1
      && this.feedingTwoClicksAtSize === 2;
    return {
      currentFoodSize: this.feedingTwoCurrentFoodSize,
      clicksAtSize: this.feedingTwoClicksAtSize,
      clicksPerSize: 2,
      complete,
    };
  }

  getPlayerFeedingTwoFood(playerId) {
    const foodIndex = this.feedingTwoOffers.get(playerId);
    return foodIndex === undefined
      ? null
      : { ...this.feedingTwoFoodDatabase[foodIndex] };
  }

  offerFeedingTwoFood(playerId) {
    if (!this.players.has(playerId) || this.feedingTwoCurrentFoodSize === null) return null;
    const encountered = this.feedingTwoEncountered.get(playerId) ?? new Set();
    this.feedingTwoEncountered.set(playerId, encountered);
    const eligibleIndexes = this.feedingTwoFoodDatabase
      .map((food, foodIndex) => ({ food, foodIndex }))
      .filter(({ food, foodIndex }) => (
        food.foodSize === this.feedingTwoCurrentFoodSize && !encountered.has(foodIndex)
      ))
      .map(({ foodIndex }) => foodIndex);
    if (eligibleIndexes.length === 0) return null;

    const foodIndex = eligibleIndexes[randomInt(eligibleIndexes.length)];
    encountered.add(foodIndex);
    this.feedingTwoOffers.set(playerId, foodIndex);
    return { ...this.feedingTwoFoodDatabase[foodIndex] };
  }

  advanceFeedingTwo(playerIds) {
    const progress = this.getFeedingTwoProgress();
    if (progress.complete || progress.currentFoodSize === null) {
      return { changed: false, offers: {}, progress, exhausted: true };
    }

    const offers = {};
    for (const playerId of playerIds) {
      const food = this.offerFeedingTwoFood(playerId);
      if (food) offers[playerId] = food;
    }

    this.feedingTwoClicksAtSize += 1;
    if (this.feedingTwoClicksAtSize === 2) {
      const sizes = this.getFeedingTwoSizes();
      const sizeIndex = sizes.indexOf(this.feedingTwoCurrentFoodSize);
      if (sizeIndex < sizes.length - 1) {
        this.feedingTwoCurrentFoodSize = sizes[sizeIndex + 1];
        this.feedingTwoClicksAtSize = 0;
      }
    }

    return {
      changed: true,
      offers,
      progress: this.getFeedingTwoProgress(),
      exhausted: false,
    };
  }

  chooseFoodForFeeding() {
    while (this.nextFoodIndex < this.foodDatabase.length
      && this.fedFoodIndexes.has(this.nextFoodIndex)) {
      this.nextFoodIndex += 1;
    }
    if (this.nextFoodIndex >= this.foodDatabase.length) return null;

    const foodIndex = this.nextFoodIndex;
    this.currentFood = { ...this.foodDatabase[foodIndex] };
    this.fedFoodIndexes.add(foodIndex);
    this.nextFoodIndex += 1;
    return { ...this.currentFood };
  }

  getCurrentFood() {
    return this.currentFood ? { ...this.currentFood } : null;
  }

  getFeedingProgress() {
    return {
      index: this.currentFood ? this.nextFoodIndex : 0,
      total: this.foodDatabase.length,
    };
  }

  getFeedingState() {
    return {
      currentFood: this.getCurrentFood(),
      fedFoodIndexes: Array.from(this.fedFoodIndexes),
      nextFoodIndex: this.nextFoodIndex,
    };
  }

  restoreFeedingState(state) {
    if (!state || !Array.isArray(state.fedFoodIndexes)) {
      throw new Error('Feeding state must contain fed food indexes.');
    }
    if (state.fedFoodIndexes.some((index) => (
      !Number.isInteger(index)
      || index < 0
      || index >= this.foodDatabase.length
    )) || new Set(state.fedFoodIndexes).size !== state.fedFoodIndexes.length) {
      throw new Error('Feeding state contains invalid fed food indexes.');
    }
    if (!Number.isInteger(state.nextFoodIndex)
      || state.nextFoodIndex < 0
      || state.nextFoodIndex > this.foodDatabase.length) {
      throw new Error('Feeding state contains an invalid next food index.');
    }
    this.currentFood = state.currentFood
      ? this.normalizeFoodDatabase([state.currentFood])[0]
      : null;
    this.fedFoodIndexes = new Set(state.fedFoodIndexes);
    this.nextFoodIndex = state.nextFoodIndex;
  }

  getModeOptions() {
    return getModeOptions();
  }

  getModeState() {
    const mode = getGameMode(this.modeId);
    return {
      id: mode.id,
      label: mode.label,
      passage: mode.passage,
      infoText: mode.infoText,
      hasFeedingControl: mode.hasFeedingControl,
      characterSelectionLocked: this.characterSelectionLocked,
      feedingTwoProgress: this.getFeedingTwoProgress(),
    };
  }

  getModeTransitionState() {
    return {
      modeId: this.modeId,
      characterSelectionLocked: this.characterSelectionLocked,
      feedingState: this.getFeedingState(),
      feedingTwoState: this.getFeedingTwoState(),
      combatEncounter: this.cloneCombatEncounter(),
    };
  }

  restoreModeTransitionState(state) {
    if (!state || !getGameMode(state.modeId) || typeof state.characterSelectionLocked !== 'boolean') {
      throw new Error('Mode transition state is invalid.');
    }
    this.restoreFeedingState(state.feedingState);
    this.restoreFeedingTwoState(state.feedingTwoState);
    this.combatEncounter = this.normalizeCombatEncounter(state.combatEncounter);
    this.modeId = state.modeId;
    this.characterSelectionLocked = state.characterSelectionLocked;
  }

  // Copy the active encounter so persistence and rollback never expose mutable game state.
  cloneCombatEncounter() {
    return this.combatEncounter
      ? {
        ...this.combatEncounter,
        viewedResults: [...this.combatEncounter.viewedResults],
        completedResults: [...this.combatEncounter.completedResults],
      }
      : null;
  }

  // Validate persisted encounter choices against the current player pool before restoring them.
  normalizeCombatEncounter(encounter) {
    if (encounter === undefined || encounter === null) return null;
    const predatorChoices = ['gulp', 'slurp', 'hear-it-out'];
    const preyChoices = ['fight', 'flee', 'give-up'];
    const outcomes = ['surrendered', 'eaten', 'escaped', 'spared'];
    if (!encounter || typeof encounter !== 'object' || Array.isArray(encounter)
      || typeof encounter.id !== 'string'
      || !this.players.has(encounter.predatorId)
      || !this.players.has(encounter.preyId)
      || encounter.predatorId === encounter.preyId
      || typeof encounter.predatorName !== 'string'
      || typeof encounter.preyName !== 'string'
      || !Number.isInteger(encounter.predatorRunIndex)
      || !Number.isInteger(encounter.preyRunIndex)
      || encounter.predatorRunIndex < 0
      || encounter.preyRunIndex < 0
      || encounter.predatorRunIndex
        >= this.players.get(encounter.predatorId)?.lifeState.runs.length
      || encounter.preyRunIndex
        >= this.players.get(encounter.preyId)?.lifeState.runs.length
      || !['choosing', 'check', 'complete'].includes(encounter.status)
      || !(encounter.predatorChoice === null
        || predatorChoices.includes(encounter.predatorChoice))
      || !(encounter.preyChoice === null || preyChoices.includes(encounter.preyChoice))
      || !(encounter.outcome === null || outcomes.includes(encounter.outcome))
      || !Number.isInteger(encounter.preySize)
      || encounter.preySize < 1
      || !Array.isArray(encounter.viewedResults)
      || encounter.viewedResults.some((playerId) => (
        playerId !== encounter.predatorId && playerId !== encounter.preyId
      ))
      || new Set(encounter.viewedResults).size !== encounter.viewedResults.length
      || !Array.isArray(encounter.completedResults)
      || encounter.completedResults.some((playerId) => (
        playerId !== encounter.predatorId && playerId !== encounter.preyId
      ))
      || new Set(encounter.completedResults).size !== encounter.completedResults.length) {
      throw new Error('Saved combat encounter is invalid.');
    }

    const hasBothChoices = encounter.predatorChoice !== null && encounter.preyChoice !== null;
    if ((encounter.status === 'choosing' && hasBothChoices)
      || (encounter.status !== 'choosing'
        && (!hasBothChoices || !encounter.outcome
          || !Number.isFinite(encounter.predatorStrength)
          || !Number.isFinite(encounter.preyStrength)
          || !Number.isFinite(encounter.predatorSpeed)
          || !Number.isFinite(encounter.preySpeed)))) {
      throw new Error('Saved combat encounter result is invalid.');
    }
    return this.cloneCombatEncounterShape(encounter);
  }

  // Copy validated encounter fields without sharing the mutable result-view list.
  cloneCombatEncounterShape(encounter) {
    return {
      id: encounter.id,
      predatorId: encounter.predatorId,
      preyId: encounter.preyId,
      predatorName: encounter.predatorName,
      preyName: encounter.preyName,
      predatorRunIndex: encounter.predatorRunIndex,
      preyRunIndex: encounter.preyRunIndex,
      predatorChoice: encounter.predatorChoice,
      preyChoice: encounter.preyChoice,
      status: encounter.status,
      outcome: encounter.outcome,
      preySize: encounter.preySize,
      predatorStrength: encounter.predatorStrength ?? null,
      preyStrength: encounter.preyStrength ?? null,
      predatorSpeed: encounter.predatorSpeed ?? null,
      preySpeed: encounter.preySpeed ?? null,
      viewedResults: [...encounter.viewedResults],
      completedResults: [...encounter.completedResults],
    };
  }

  // Keep selection isolated so future eligibility weights can replace this uniform pair draw.
  // Assign predator/prey roles by size after choosing two active named fish.
  startCombatRound(playerIds) {
    this.combatEncounter = null;
    for (const player of this.players.values()) {
      player.lifeState.pendingFood = null;
    }
    const eligible = [...new Set(playerIds)]
      .filter((playerId) => {
        const player = this.players.get(playerId);
        if (!player || !player.lifeState.alive || player.lifeState.currentRunIndex === null) {
          return false;
        }
        return player.lifeState.runs[player.lifeState.currentRunIndex].name.trim() !== '';
      });
    if (eligible.length < 2) return null;

    const firstIndex = randomInt(eligible.length);
    const [firstId] = eligible.splice(firstIndex, 1);
    const secondId = eligible[randomInt(eligible.length)];
    const firstPlayer = this.players.get(firstId);
    const secondPlayer = this.players.get(secondId);
    const firstSize = this.getPlayerSize(firstPlayer);
    const secondSize = this.getPlayerSize(secondPlayer);
    const firstFoodCount = firstPlayer.lifeState.runs[
      firstPlayer.lifeState.currentRunIndex
    ].foodsEaten.length;
    const secondFoodCount = secondPlayer.lifeState.runs[
      secondPlayer.lifeState.currentRunIndex
    ].foodsEaten.length;
    const firstIsPredator = firstSize === secondSize
      ? firstFoodCount === secondFoodCount
        ? randomInt(2) === 0
        : firstFoodCount > secondFoodCount
      : firstSize > secondSize;
    const predatorId = firstIsPredator ? firstId : secondId;
    const preyId = firstIsPredator ? secondId : firstId;
    for (const playerId of [predatorId, preyId]) {
      this.players.get(playerId).lifeState.lastActionResult = {
        action: 'combat',
        food: null,
        changes: { strength: 0, speed: 0, mutation: 0, size: 0 },
        partChanges: [],
      };
    }
    this.combatEncounter = {
      id: randomUUID(),
      predatorId,
      preyId,
      predatorName: this.players.get(predatorId).lifeState.runs[
        this.players.get(predatorId).lifeState.currentRunIndex
      ].name,
      preyName: this.players.get(preyId).lifeState.runs[
        this.players.get(preyId).lifeState.currentRunIndex
      ].name,
      predatorRunIndex: this.players.get(predatorId).lifeState.currentRunIndex,
      preyRunIndex: this.players.get(preyId).lifeState.currentRunIndex,
      predatorChoice: null,
      preyChoice: null,
      status: 'choosing',
      outcome: null,
      preySize: this.getPlayerSize(this.players.get(preyId)),
      predatorStrength: null,
      preyStrength: null,
      predatorSpeed: null,
      preySpeed: null,
      viewedResults: [],
      completedResults: [],
    };
    return this.cloneCombatEncounter();
  }

  // Return only a participant's own choice and the opponent's public identity.
  getPlayerCombatState(playerId) {
    playerId = this.findPlayerId(playerId);
    const encounter = this.combatEncounter;
    if (!playerId || !encounter
      || ![encounter.predatorId, encounter.preyId].includes(playerId)) return null;
    const isPredator = playerId === encounter.predatorId;
    const isPrey = playerId === encounter.preyId;
    const player = this.players.get(playerId);
    if (player.lifeState.currentRunIndex
      !== (isPredator ? encounter.predatorRunIndex : encounter.preyRunIndex)) return null;
    return {
      encounterId: encounter.id,
      role: isPredator ? 'predator' : 'prey',
      predatorName: encounter.predatorName,
      preyName: encounter.preyName,
      opponentName: isPredator ? encounter.preyName : encounter.predatorName,
      ownChoice: isPredator ? encounter.predatorChoice : encounter.preyChoice,
      predatorChoice: encounter.status === 'choosing' && !isPredator
        ? null
        : encounter.predatorChoice,
      preyChoice: encounter.status === 'choosing' && !isPrey
        ? null
        : encounter.preyChoice,
      status: encounter.status,
      outcome: encounter.status === 'choosing' ? null : encounter.outcome,
      preySize: encounter.preySize,
      predatorStrength: encounter.predatorStrength,
      preyStrength: encounter.preyStrength,
      predatorSpeed: encounter.predatorSpeed,
      preySpeed: encounter.preySpeed,
    };
  }

  // Route participants to choices or the shared passage for their matchup.
  getPlayerCombatPassage(playerId) {
    const combat = this.getPlayerCombatState(playerId);
    if (!combat) {
      return this.getPlayerPendingFood(playerId)?.modeId === 'feeding-2'
        ? '03-Food-001'
        : '04-Combat-001';
    }
    const encounter = this.combatEncounter;
    if (encounter.status === 'choosing') {
      return combat.ownChoice
        ? '04-Combat-Waiting-001'
        : combat.role === 'predator' ? '04-Predator-001' : '04-Prey-001';
    }
    if (encounter.completedResults.includes(playerId)) {
      return this.isPlayerAlive(playerId)
        ? '04-Combat-001'
        : '01-Death-001';
    }
    return COMBAT_MATCHUP_PASSAGES[encounter.predatorChoice][encounter.preyChoice];
  }

  // Record one role-specific choice and resolve the encounter only after both fish respond.
  chooseCombatAction(playerId, encounterId, choice) {
    playerId = this.findPlayerId(playerId);
    const encounter = this.combatEncounter;
    if (!playerId || !encounter || encounter.id !== encounterId
      || encounter.status !== 'choosing') {
      return { ok: false, error: 'combat_encounter_unavailable' };
    }
    if (!this.isPlayerAlive(playerId)
      || this.players.get(playerId).lifeState.runs[
        this.players.get(playerId).lifeState.currentRunIndex
      ].name.trim() === '') {
      return { ok: false, error: 'player_not_alive' };
    }

    const isPredator = playerId === encounter.predatorId;
    const isPrey = playerId === encounter.preyId;
    if ((!isPredator && !isPrey) || !this.getPlayerCombatState(playerId)) {
      return { ok: false, error: 'not_in_combat' };
    }
    const allowed = isPredator ? ['gulp', 'slurp', 'hear-it-out'] : ['fight', 'flee', 'give-up'];
    if (!allowed.includes(choice)) return { ok: false, error: 'invalid_combat_choice' };
    const choiceKey = isPredator ? 'predatorChoice' : 'preyChoice';
    if (encounter[choiceKey] !== null) return { ok: false, error: 'combat_choice_already_made' };
    encounter[choiceKey] = choice;
    if (encounter.predatorChoice === null || encounter.preyChoice === null) {
      return { ok: true, resolved: false };
    }

    const predator = this.players.get(encounter.predatorId);
    const prey = this.players.get(encounter.preyId);
    encounter.predatorStrength = predator.variables.strength;
    encounter.preyStrength = prey.variables.strength;
    encounter.predatorSpeed = predator.variables.speed;
    encounter.preySpeed = prey.variables.speed;
    if (encounter.preyChoice === 'give-up') {
      encounter.outcome = encounter.predatorChoice === 'hear-it-out'
        ? 'spared'
        : 'surrendered';
    } else if (encounter.predatorChoice === 'hear-it-out') {
      encounter.outcome = 'escaped';
    } else {
      const predatorCheck = encounter.predatorChoice === 'gulp'
        ? encounter.predatorStrength
        : encounter.predatorSpeed;
      const preyCheck = encounter.preyChoice === 'fight'
        ? encounter.preyStrength
        : encounter.preySpeed;
      encounter.outcome = preyCheck > predatorCheck
        ? 'escaped'
        : 'eaten';
    }

    const predatorSizeBefore = this.getPlayerSize(predator);
    const predatorStrengthBefore = predator.variables.strength;
    const predatorSpeedBefore = predator.variables.speed;
    const preyStrengthBefore = prey.variables.strength;
    const preySpeedBefore = prey.variables.speed;
    if (encounter.outcome === 'surrendered' || encounter.outcome === 'eaten') {
      const preyRun = prey.lifeState.runs[prey.lifeState.currentRunIndex];
      const predatorRun = predator.lifeState.runs[predator.lifeState.currentRunIndex];
      predatorRun.foodsEaten.push({
        name: preyRun.name,
        foodSize: encounter.preySize,
      });
      this.syncPlayerSize(predator);
      predator.variables.strength += Math.max(1, Math.floor(preyStrengthBefore / 4));
      predator.variables.speed += Math.max(1, Math.floor(preySpeedBefore / 4));
      predator.variables.status = 'Eating';
      prey.variables.strength = 0;
      prey.variables.status = 'dead';
      prey.lifeState.alive = false;
      prey.lifeState.runs[prey.lifeState.currentRunIndex].deathCause = 'combat';
      prey.lifeState.pendingFood = null;
      predator.lifeState.lastActionResult = {
        action: 'combat',
        food: null,
        changes: {
          strength: predator.variables.strength - predatorStrengthBefore,
          speed: predator.variables.speed - predatorSpeedBefore,
          mutation: 0,
          size: this.getPlayerSize(predator) - predatorSizeBefore,
        },
        partChanges: [],
      };
      prey.lifeState.lastActionResult = {
        action: 'combat',
        food: null,
        changes: {
          strength: prey.variables.strength - preyStrengthBefore,
          speed: 0,
          mutation: 0,
          size: 0,
        },
        partChanges: [],
      };
    } else {
      predator.variables.strength = Math.max(
        0,
        predatorStrengthBefore - predatorSizeBefore,
      );
      const predatorDied = predator.variables.strength === 0;
      predator.variables.status = predatorDied ? 'dead' : 'Not Eating';
      if (predatorDied) {
        predator.lifeState.alive = false;
        predator.lifeState.runs[predator.lifeState.currentRunIndex].deathCause = 'declining';
        predator.lifeState.pendingFood = null;
      }
      predator.lifeState.lastActionResult = {
        action: 'combat',
        food: null,
        changes: {
          strength: predator.variables.strength - predatorStrengthBefore,
          speed: 0,
          mutation: 0,
          size: 0,
        },
        partChanges: [],
      };

      if (encounter.outcome === 'spared') {
        prey.variables.strength = Math.max(1, Math.floor(preyStrengthBefore / 2));
      }
      prey.variables.status = 'Not Eating';
      prey.lifeState.lastActionResult = {
        action: 'combat',
        food: null,
        changes: {
          strength: prey.variables.strength - preyStrengthBefore,
          speed: 0,
          mutation: 0,
          size: 0,
        },
        partChanges: [],
      };
    }
    encounter.status = 'complete';
    return { ok: true, resolved: true, outcome: encounter.outcome };
  }

  // Persist that a dead participant has left the shared matchup passage.
  continueCombatResult(playerId, encounterId) {
    playerId = this.findPlayerId(playerId);
    const encounter = this.combatEncounter;
    if (!playerId || !encounter || encounter.id !== encounterId
      || !['check', 'complete'].includes(encounter.status)
      || ![encounter.predatorId, encounter.preyId].includes(playerId)) {
      return { ok: false, error: 'combat_result_unavailable' };
    }
    if (!this.getPlayerCombatState(playerId)) {
      return { ok: false, error: 'combat_result_unavailable' };
    }
    if (!encounter.completedResults.includes(playerId)) {
      encounter.completedResults.push(playerId);
    }
    return { ok: true, passage: this.getPlayerCombatPassage(playerId) };
  }

  setMode(modeId) {
    const mode = getGameMode(modeId);
    if (!mode) return { ok: false, error: 'invalid_mode' };
    if (modeId === this.modeId) {
      return { ok: true, changed: false, mode: this.getModeState() };
    }
    if (modeId === 'character-selection' && this.characterSelectionLocked) {
      return { ok: false, error: 'character_selection_locked' };
    }

    // Drop prior offers and encounters so mode changes cannot reuse stale player actions.
    this.currentFood = null;
    this.fedFoodIndexes = new Set();
    this.nextFoodIndex = 0;
    this.combatEncounter = null;
    for (const player of this.players.values()) {
      player.lifeState.pendingFood = null;
    }
    if (modeId === 'feeding-2' || modeId === 'combat-1') this.resetFeedingTwoState();
    this.modeId = modeId;
    if (modeId !== 'character-selection') this.characterSelectionLocked = true;
    return { ok: true, changed: true, mode: this.getModeState() };
  }

  areFoodItemsEqual(first, second) {
    return first.name === second.name
      && first.foodSize === second.foodSize
      && first.speedModifier === second.speedModifier
      && first.strengthModifier === second.strengthModifier
      && first.mutationModifier === second.mutationModifier
      && first.flavorText === second.flavorText;
  }

  // Return the canonical player ID for a submitted code, or null if unknown.
  findPlayerId(value) {
    if (typeof value !== 'string') return null;

    const normalizedPlayerId = value.trim().toUpperCase();
    return this.players.has(normalizedPlayerId) ? normalizedPlayerId : null;
  }

  // Claim an available player ID, or allow its token to resume the claim.
  claimPlayerId(value, playerToken) {
    const playerId = this.findPlayerId(value);
    if (!playerId) return { ok: false, error: 'invalid_player_id' };

    const player = this.players.get(playerId);
    if (player.playerToken && player.playerToken !== playerToken) {
      return { ok: false, error: 'player_id_taken' };
    }
    if (!player.playerToken && playerToken) {
      return { ok: false, error: 'invalid_player_token' };
    }

    const newlyClaimed = !player.playerToken;
    const token = player.playerToken || randomUUID();
    player.playerToken = token;
    player.cardState = 'welcome';
    if (newlyClaimed) player.variables.name = '';
    return {
      ok: true,
      playerId,
      playerToken: token,
      newlyClaimed,
    };
  }

  // Associate a claimed player ID with its currently connected socket.
  markPlayerConnected(playerId, playerToken, socketId) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return false;

    const player = this.players.get(playerId);
    if (player.playerToken !== playerToken) return false;

    player.socketId = socketId;
    player.connected = true;
    return true;
  }

  // Mark the current socket offline without releasing the player's ID.
  markPlayerDisconnected(playerId, playerToken, socketId) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return false;

    const player = this.players.get(playerId);
    if (player.playerToken !== playerToken || player.socketId !== socketId) return false;

    player.socketId = null;
    player.connected = false;
    return true;
  }

  createPlayerLifeState() {
    return {
      mutation: 0,
      parts: this.createFishPartCounts(),
      runs: [],
      currentRunIndex: null,
      alive: false,
      pendingFood: null,
      lastActionResult: null,
    };
  }

  createFishPartCounts(database = this.fishPartsDatabase) {
    return database.map(({ part, defaultCount }) => ({
      part,
      count: defaultCount,
    }));
  }

  normalizeFishPartCounts(parts, database = this.fishPartsDatabase) {
    if (parts === undefined || parts === null) {
      return this.createFishPartCounts(database);
    }
    if (!Array.isArray(parts) || parts.length !== database.length) {
      throw new Error('Saved fish part counts do not match the fish-parts database.');
    }

    const countsByPart = new Map();
    for (const [index, entry] of parts.entries()) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)
        || typeof entry.part !== 'string'
        || !Number.isSafeInteger(entry.count)
        || entry.count < 0) {
        throw new Error(`Saved fish part count ${index + 1} is invalid.`);
      }
      const partKey = entry.part.trim().toLowerCase();
      if (countsByPart.has(partKey)) {
        throw new Error(`Saved fish part count duplicates part "${entry.part}".`);
      }
      countsByPart.set(partKey, entry.count);
    }

    return database.map(({ part }) => {
      const partKey = part.toLowerCase();
      if (!countsByPart.has(partKey)) {
        throw new Error(`Saved fish part counts are missing "${part}".`);
      }
      return { part, count: countsByPart.get(partKey) };
    });
  }

  clonePlayerLifeState(lifeState) {
    return {
      mutation: lifeState.mutation,
      parts: lifeState.parts.map((part) => ({ ...part })),
      runs: lifeState.runs.map((run) => ({
        name: run.name,
        foodsEaten: run.foodsEaten.map((food) => ({ ...food })),
        deathCause: run.deathCause,
        deathFood: run.deathFood ? { ...run.deathFood } : null,
      })),
      currentRunIndex: lifeState.currentRunIndex,
      alive: lifeState.alive,
      pendingFood: lifeState.pendingFood
        ? {
          modeId: lifeState.pendingFood.modeId,
          food: { ...lifeState.pendingFood.food },
        }
        : null,
      lastActionResult: lifeState.lastActionResult
        ? {
          action: lifeState.lastActionResult.action,
          food: lifeState.lastActionResult.food
            ? { ...lifeState.lastActionResult.food }
            : null,
          changes: { ...lifeState.lastActionResult.changes },
          partChanges: lifeState.lastActionResult.partChanges
            .map((partChange) => ({ ...partChange })),
        }
        : null,
    };
  }

  normalizePlayerLifeState(state, variables, fishPartsDatabase = this.fishPartsDatabase) {
    if (state === undefined || state === null) {
      if (!Number.isInteger(variables.mutation)) {
        throw new Error('Saved player mutation is invalid.');
      }
      const hasSavedName = typeof variables.name === 'string'
        && variables.name.trim() !== ''
        && variables.name !== 'nobody';
      const hasSavedRun = hasSavedName;
      return {
        mutation: variables.mutation,
        parts: this.createFishPartCounts(fishPartsDatabase),
        runs: hasSavedRun
          ? [{
            name: variables.name.trim(),
            foodsEaten: [],
            deathCause: null,
            deathFood: null,
          }]
          : [],
        currentRunIndex: hasSavedRun ? 0 : null,
        alive: hasSavedRun && variables.status !== 'dead' && variables.strength > 0,
        pendingFood: null,
        lastActionResult: null,
      };
    }

    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      throw new Error('Saved player life state is invalid.');
    }
    // Older saves used lastFoodResult and did not store size changes.
    const savedActionResult = state.lastActionResult ?? (
      state.lastFoodResult
        ? {
          ...state.lastFoodResult,
          changes: { ...state.lastFoodResult.changes, size: 0 },
        }
        : null
    );
    const actionPartChanges = savedActionResult?.partChanges ?? [];
    const validActionPartChanges = Array.isArray(actionPartChanges)
      && actionPartChanges.every((partChange) => (
        partChange
        && typeof partChange === 'object'
        && !Array.isArray(partChange)
        && typeof partChange.part === 'string'
        && partChange.part.trim() !== ''
        && Number.isSafeInteger(partChange.before)
        && partChange.before >= 0
        && Number.isSafeInteger(partChange.delta)
        && Number.isSafeInteger(partChange.after)
        && partChange.after >= 0
        && partChange.before + partChange.delta === partChange.after
      ))
      && new Set(actionPartChanges.map((partChange) => (
        partChange.part.trim().toLowerCase()
      ))).size === actionPartChanges.length;
    if (!Number.isInteger(state.mutation)
      || !Array.isArray(state.runs)
      || typeof state.alive !== 'boolean'
      || !(state.currentRunIndex === null
        || Number.isInteger(state.currentRunIndex))
      || !(state.pendingFood === null || state.pendingFood === undefined
        || (state.pendingFood
          && typeof state.pendingFood === 'object'
          && !Array.isArray(state.pendingFood)
          && ['feeding-1', 'feeding-2'].includes(state.pendingFood.modeId)))
      || !(savedActionResult === null
        || (savedActionResult
          && typeof savedActionResult === 'object'
          && !Array.isArray(savedActionResult)
          && typeof savedActionResult.action === 'string'
          && savedActionResult.action.trim() !== ''
          && savedActionResult.action.length <= 80
          && (savedActionResult.food === undefined || savedActionResult.food === null
            || (savedActionResult.food
              && typeof savedActionResult.food === 'object'
              && !Array.isArray(savedActionResult.food)))
          && savedActionResult.changes
          && typeof savedActionResult.changes === 'object'
          && ['strength', 'speed', 'mutation', 'size'].every((key) => (
            Number.isInteger(savedActionResult.changes[key])
          ))
          && validActionPartChanges))) {
      throw new Error('Saved player life state is invalid.');
    }

    const runs = state.runs.map((run, index) => {
      const currentRunMayBeUnnamed = state.alive
        && index === state.runs.length - 1
        && run?.name === '';
      if (!run || typeof run !== 'object' || Array.isArray(run)
        || typeof run.name !== 'string'
        || (run.name.trim() === '' && !currentRunMayBeUnnamed)
        || run.name.length > 80
        || !(run.deathCause === undefined || run.deathCause === null
          || ['eating', 'declining', 'combat'].includes(run.deathCause))
        || !(run.deathFood === undefined || run.deathFood === null
          || (run.deathFood && typeof run.deathFood === 'object'
            && !Array.isArray(run.deathFood)))
        || !Array.isArray(run.foodsEaten)
        || run.foodsEaten.some((food) => (
          !food
            || typeof food !== 'object'
            || Array.isArray(food)
            || typeof food.name !== 'string'
            || food.name.length > 80
            || !Number.isInteger(food.foodSize)
            || food.foodSize < 0
        ))) {
        throw new Error('Saved player run history is invalid.');
      }
      return {
        name: run.name.trim(),
        foodsEaten: run.foodsEaten.map((food) => ({
          name: food.name,
          foodSize: food.foodSize,
        })),
        deathCause: run.deathCause ?? null,
        deathFood: run.deathFood
          ? this.normalizeFoodDatabase([run.deathFood])[0]
          : null,
      };
    });

    const currentRunIndex = state.currentRunIndex;
    if ((runs.length === 0 && currentRunIndex !== null)
      || (runs.length > 0 && currentRunIndex !== runs.length - 1)
      || (state.alive && currentRunIndex === null)
      || (!state.alive && state.pendingFood)) {
      throw new Error('Saved player life state has an invalid current run.');
    }
    if (currentRunIndex > 0 && runs[currentRunIndex].name === '') {
      const originalName = runs[0].name;
      if (!originalName) {
        throw new Error('Saved retry run is missing its original fish name.');
      }
      runs[currentRunIndex].name = `${originalName} ${currentRunIndex + 1}`;
    }
    if (runs.some((run) => (
      run.deathCause === 'eating' && !run.deathFood
    ))) {
      throw new Error('Saved eating death is missing its food details.');
    }

    let pendingFood = null;
    if (state.pendingFood) {
      pendingFood = {
        modeId: state.pendingFood.modeId,
        food: this.normalizeFoodDatabase([state.pendingFood.food])[0],
      };
    }

    return {
      mutation: state.mutation,
      parts: this.normalizeFishPartCounts(state.parts, fishPartsDatabase),
      runs,
      currentRunIndex,
      alive: state.alive,
      pendingFood,
      lastActionResult: savedActionResult
        ? {
          action: savedActionResult.action,
          food: savedActionResult.food
            ? this.normalizeFoodDatabase([savedActionResult.food])[0]
            : null,
          changes: {
            strength: savedActionResult.changes.strength,
            speed: savedActionResult.changes.speed,
            mutation: savedActionResult.changes.mutation,
            size: savedActionResult.changes.size,
          },
          partChanges: actionPartChanges.map((partChange) => ({
            part: partChange.part.trim(),
            before: partChange.before,
            delta: partChange.delta,
            after: partChange.after,
          })),
        }
        : null,
    };
  }

  getPlayerLifeState(playerId) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return null;
    return this.clonePlayerLifeState(this.players.get(playerId).lifeState);
  }

  hasPlayerStartedRun(playerId) {
    playerId = this.findPlayerId(playerId);
    return Boolean(playerId
      && this.players.get(playerId).lifeState.currentRunIndex !== null);
  }

  isPlayerAlive(playerId) {
    playerId = this.findPlayerId(playerId);
    return Boolean(playerId
      && this.players.get(playerId).lifeState.alive
      && this.players.get(playerId).lifeState.currentRunIndex !== null);
  }

  getPlayerLifecycle(playerId) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return null;
    const lifeState = this.players.get(playerId).lifeState;
    return {
      mutation: lifeState.mutation,
      parts: lifeState.parts.map((part) => {
        const configuredPart = this.fishPartsDatabase.find(
          (entry) => entry.part === part.part,
        );
        if (!configuredPart) {
          throw new Error(`Fish part "${part.part}" is missing from the database.`);
        }
        return { ...part, defaultCount: configuredPart.defaultCount };
      }),
      alive: lifeState.alive,
      hasStartedRun: lifeState.currentRunIndex !== null,
      needsName: lifeState.currentRunIndex !== null
        && lifeState.runs[lifeState.currentRunIndex].name === '',
      runs: lifeState.runs.map((run) => ({
        name: run.name,
        foodsEaten: run.foodsEaten.map((food) => ({ ...food })),
      })),
      deathCause: lifeState.currentRunIndex === null
        ? null
        : lifeState.runs[lifeState.currentRunIndex].deathCause ?? null,
      deathFood: lifeState.currentRunIndex === null
        ? null
        : lifeState.runs[lifeState.currentRunIndex].deathFood
          ? { ...lifeState.runs[lifeState.currentRunIndex].deathFood }
          : null,
      lastActionResult: lifeState.lastActionResult
        ? {
          action: lifeState.lastActionResult.action,
          food: lifeState.lastActionResult.food
            ? { ...lifeState.lastActionResult.food }
            : null,
          changes: { ...lifeState.lastActionResult.changes },
          partChanges: lifeState.lastActionResult.partChanges
            .map((partChange) => ({ ...partChange })),
        }
        : null,
    };
  }

  // Select the death passage from the cause recorded on the current run.
  getPlayerDeathPassage(playerId) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return '01-Death-001';
    const lifeState = this.players.get(playerId).lifeState;
    if (lifeState.currentRunIndex === null) return '01-Death-001';
    return lifeState.runs[lifeState.currentRunIndex].deathCause === 'eating'
      ? '01-Death-By-Eating'
      : '01-Death-001';
  }

  getPlayerRunSnapshot(playerId) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return null;
    const player = this.players.get(playerId);
    return {
      variables: { ...player.variables },
      lifeState: this.clonePlayerLifeState(player.lifeState),
    };
  }

  restorePlayerRunSnapshot(playerId, snapshot) {
    playerId = this.findPlayerId(playerId);
    if (!playerId || !snapshot) return false;
    const player = this.players.get(playerId);
    player.variables = this.normalizePlayerVariables(snapshot.variables);
    player.lifeState = this.normalizePlayerLifeState(snapshot.lifeState, player.variables);
    player.variables.mutation = player.lifeState.mutation;
    this.syncPlayerName(player);
    this.syncPlayerSize(player);
    return true;
  }

  // Resolve one server-owned part mutation when a player enters a retry life.
  applyPlayerMutation(playerId, random = randomInt) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return { ok: false, error: 'not_joined' };
    const player = this.players.get(playerId);
    if (!player.lifeState.alive || player.lifeState.currentRunIndex <= 0) {
      return { ok: false, error: 'mutation_not_available' };
    }
    if (player.lifeState.mutation < 10) {
      return { ok: true, partChanges: [] };
    }

    const eligible = this.fishPartsDatabase.filter((part) => (
      player.lifeState.mutation >= part.minimumMutationScore
      && part.mutationWeight > 0
    ));
    const maxWeight = eligible.reduce(
      (maximum, part) => Math.max(maximum, part.mutationWeight),
      0,
    );
    const normalizedWeightTotal = eligible.reduce(
      (total, part) => total + part.mutationWeight / maxWeight,
      0,
    );
    const partChanges = [];

    for (const partRule of eligible) {
      const probability = (partRule.mutationWeight / maxWeight) / normalizedWeightTotal;
      const probabilityRoll = random(2 ** 32) / (2 ** 32);
      if (probabilityRoll >= probability) continue;

      const partCount = player.lifeState.parts.find((part) => part.part === partRule.part);
      if (!partCount) {
        throw new Error(`Fish part "${partRule.part}" is missing from player state.`);
      }
      const before = partCount.count;
      const amount = random(partRule.minChange, partRule.maxChange + 1);
      const signedAmount = random(2) === 0 ? amount : -amount;
      const after = Math.min(
        Number.MAX_SAFE_INTEGER,
        Math.max(0, before + signedAmount),
      );
      partCount.count = after;
      partChanges.push({
        part: partRule.part,
        before,
        delta: after - before,
        after,
      });
    }

    if (player.lifeState.mutation >= 10
      && !partChanges.some((partChange) => partChange.delta !== 0)) {
      const changeableParts = eligible.filter((part) => part.maxChange > 0);
      if (changeableParts.length > 0) {
        const changeableWeightTotal = changeableParts.reduce(
          (total, part) => total + part.mutationWeight / maxWeight,
          0,
        );
        const selectionRoll = (
          random(2 ** 32) / (2 ** 32)
        ) * changeableWeightTotal;
        let selectionWeight = 0;
        let selectedPartRule = changeableParts.at(-1);
        for (const partRule of changeableParts) {
          selectionWeight += partRule.mutationWeight / maxWeight;
          if (selectionRoll < selectionWeight) {
            selectedPartRule = partRule;
            break;
          }
        }

        const partCount = player.lifeState.parts.find(
          (part) => part.part === selectedPartRule.part,
        );
        if (!partCount) {
          throw new Error(`Fish part "${selectedPartRule.part}" is missing from player state.`);
        }
        const before = partCount.count;
        const amount = random(
          Math.max(1, selectedPartRule.minChange),
          selectedPartRule.maxChange + 1,
        );
        const direction = before === 0
          ? 1
          : before === Number.MAX_SAFE_INTEGER
            ? -1
            : random(2) === 0 ? 1 : -1;
        const after = Math.min(
          Number.MAX_SAFE_INTEGER,
          Math.max(0, before + (direction * amount)),
        );
        partCount.count = after;

        const existingChange = partChanges.find(
          (partChange) => partChange.part === selectedPartRule.part,
        );
        if (existingChange) {
          existingChange.delta = after - existingChange.before;
          existingChange.after = after;
        } else {
          partChanges.push({
            part: selectedPartRule.part,
            before,
            delta: after - before,
            after,
          });
        }
      }
    }

    player.lifeState.lastActionResult = {
      action: 'mutation',
      food: null,
      changes: { strength: 0, speed: 0, mutation: 0, size: 0 },
      partChanges,
    };
    return { ok: true, partChanges };
  }

  startPlayerRun(playerId, name, random = randomInt) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return { ok: false, error: 'not_joined' };

    const player = this.players.get(playerId);
    if (player.lifeState.alive) return { ok: false, error: 'run_already_active' };

    const previousState = this.getPlayerRunSnapshot(playerId);
    const isRetry = player.lifeState.runs.length > 0;
    const normalizedName = !isRetry
      ? typeof name === 'string' ? name.trim() : ''
      : `${player.lifeState.runs[0].name} ${player.lifeState.runs.length + 1}`;
    if (normalizedName === '' || (player.lifeState.runs.length === 0
      && normalizedName.length > 8)) {
      return { ok: false, error: 'invalid_name' };
    }
    player.lifeState.runs.push({
      name: normalizedName,
      foodsEaten: [],
      deathCause: null,
      deathFood: null,
    });
    player.lifeState.currentRunIndex = player.lifeState.runs.length - 1;
    player.lifeState.alive = true;
    player.lifeState.pendingFood = null;
    player.lifeState.lastActionResult = null;
    player.variables = {
      ...DEFAULT_PLAYER_VARIABLES,
      name: normalizedName,
      mutation: player.lifeState.mutation,
    };
    if (isRetry) this.applyPlayerMutation(playerId, random);
    return { ok: true, previousState };
  }

  preparePlayerRun(playerId, random = randomInt) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return { ok: false, error: 'not_joined' };

    const player = this.players.get(playerId);
    if (player.lifeState.alive) return { ok: false, error: 'run_already_active' };

    const previousState = this.getPlayerRunSnapshot(playerId);
    const isRetry = player.lifeState.runs.length > 0;
    const runName = player.lifeState.runs.length === 0
      ? ''
      : `${player.lifeState.runs[0].name} ${player.lifeState.runs.length + 1}`;
    if (player.lifeState.runs.length > 0 && !player.lifeState.runs[0].name) {
      return { ok: false, error: 'initial_name_required' };
    }
    player.lifeState.runs.push({
      name: runName,
      foodsEaten: [],
      deathCause: null,
      deathFood: null,
    });
    player.lifeState.currentRunIndex = player.lifeState.runs.length - 1;
    player.lifeState.alive = true;
    player.lifeState.pendingFood = null;
    player.lifeState.lastActionResult = null;
    player.variables = {
      ...DEFAULT_PLAYER_VARIABLES,
      name: runName,
      mutation: player.lifeState.mutation,
    };
    if (isRetry) this.applyPlayerMutation(playerId, random);
    return { ok: true, previousState };
  }

  setPlayerRunName(playerId, name) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return { ok: false, error: 'not_joined' };
    if (typeof name !== 'string' || name.trim() === '' || name.trim().length > 8) {
      return { ok: false, error: 'invalid_name' };
    }

    const player = this.players.get(playerId);
    if (!player.lifeState.alive || player.lifeState.currentRunIndex === null) {
      return { ok: false, error: 'run_not_active' };
    }
    if (player.lifeState.currentRunIndex !== 0) {
      return { ok: false, error: 'run_name_already_set' };
    }
    const run = player.lifeState.runs[player.lifeState.currentRunIndex];
    if (run.name !== '') return { ok: false, error: 'run_name_already_set' };

    const previousState = this.getPlayerRunSnapshot(playerId);
    run.name = name.trim();
    player.variables.name = run.name;
    return { ok: true, previousState };
  }

  setPlayerPendingFood(playerId, modeId, food) {
    playerId = this.findPlayerId(playerId);
    if (!playerId || !this.isPlayerAlive(playerId)) return false;
    if (!['feeding-1', 'feeding-2'].includes(modeId) || !food) return false;
    const player = this.players.get(playerId);
    player.lifeState.pendingFood = {
      modeId,
      food: this.normalizeFoodDatabase([food])[0],
    };
    return true;
  }

  getPlayerPendingFood(playerId) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return null;
    const pendingFood = this.players.get(playerId).lifeState.pendingFood;
    return pendingFood
      ? { modeId: pendingFood.modeId, food: { ...pendingFood.food } }
      : null;
  }

  // Resolve a server-issued food offer, including Feeding 2 offers served during Combat 1.
  resolvePlayerFood(playerId, action, expectedFood) {
    playerId = this.findPlayerId(playerId);
    if (!playerId || !this.isPlayerAlive(playerId)) {
      return { ok: false, error: 'player_not_alive' };
    }
    if (action !== 'eat' && action !== 'decline') {
      return { ok: false, error: 'invalid_food_action' };
    }

    const player = this.players.get(playerId);
    if (player.lifeState.runs[player.lifeState.currentRunIndex].name.trim() === '') {
      return { ok: false, error: 'run_name_required' };
    }
    const pendingFood = player.lifeState.pendingFood;
    const foodModeIsActive = pendingFood?.modeId === this.modeId
      || (this.modeId === 'combat-1' && pendingFood?.modeId === 'feeding-2');
    if (!pendingFood
      || !foodModeIsActive
      || !expectedFood
      || !this.areFoodItemsEqual(pendingFood.food, expectedFood)) {
      return { ok: false, error: 'no_food_offer' };
    }

    const previousState = this.getPlayerRunSnapshot(playerId);
    const food = { ...pendingFood.food };
    const sizeBeforeAction = this.getPlayerSize(player);
    const previousVariables = {
      strength: player.variables.strength,
      speed: player.variables.speed,
      mutation: player.lifeState.mutation,
    };

    // If a player choose to eat food
    if (action === 'eat') {
      player.variables.strength += food.strengthModifier;
      player.variables.speed += food.speedModifier;
      player.lifeState.mutation += food.mutationModifier;
      player.lifeState.runs[player.lifeState.currentRunIndex].foodsEaten.push({
        name: food.name,
        foodSize: food.foodSize,
      });
    } 
    // if a player declines to eat
    else {
      player.variables.strength -= sizeBeforeAction;
    }
    this.syncPlayerSize(player);
    player.variables.mutation = player.lifeState.mutation;
    player.lifeState.pendingFood = null;
    if (player.variables.strength <= 0) {
      player.variables.strength = 0;
      player.variables.status = 'dead';
      player.lifeState.alive = false;
      const currentRun = player.lifeState.runs[player.lifeState.currentRunIndex];
      currentRun.deathCause = action === 'eat' ? 'eating' : 'declining';
      currentRun.deathFood = action === 'eat' ? food : null;
    } else {
      player.variables.status = action === 'eat' ? 'Eating' : 'Not Eating';
    }
    // Record effective deltas after strength clamping for the passage stat widgets.
    player.lifeState.lastActionResult = {
      action,
      food,
      changes: {
        strength: player.variables.strength - previousVariables.strength,
        speed: player.variables.speed - previousVariables.speed,
        mutation: player.lifeState.mutation - previousVariables.mutation,
        size: player.variables.size - sizeBeforeAction,
      },
      partChanges: [],
    };

    const isDead = !player.lifeState.alive;
    const passage = isDead
      ? this.getPlayerDeathPassage(playerId)
      : pendingFood.modeId === 'feeding-1'
        ? action === 'eat' ? '02-Ate-It' : '02-Did-Not-Eat'
        : action === 'eat' ? '03-Ate-It' : '03-Did-Not-Eat';
    return {
      ok: true,
      action,
      food,
      dead: isDead,
      passage,
      variables: this.getPlayerVariables(playerId),
      lifecycle: this.getPlayerLifecycle(playerId),
      previousState,
    };
  }

  resetPlayerFeedingTwoEncountered(playerId) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return false;
    this.feedingTwoEncountered.set(playerId, new Set());
    this.feedingTwoOffers.delete(playerId);
    return true;
  }

  getPlayerSize(player) {
    // Fish size advances once per ten food-size points recorded in this run.
    const currentRunIndex = player.lifeState.currentRunIndex;
    return currentRunIndex === null
      ? 1
      : 1 + Math.floor(
        player.lifeState.runs[currentRunIndex].foodsEaten.reduce(
          (total, food) => total + food.foodSize,
          0,
        ) / 10,
      );
  }

  syncPlayerSize(player) {
    // Re-derive size from authoritative run history instead of trusting client values.
    player.variables.size = this.getPlayerSize(player);
  }

  syncPlayerName(player) {
    // Once a run exists, its persisted name is authoritative over client variables.
    const currentRunIndex = player.lifeState.currentRunIndex;
    if (currentRunIndex !== null) {
      player.variables.name = player.lifeState.runs[currentRunIndex].name;
    }
  }

  normalizePlayerVariables(variables) {
    if (variables === undefined || variables === null) {
      return { ...DEFAULT_PLAYER_VARIABLES };
    }
    if (!variables || typeof variables !== 'object' || Array.isArray(variables)) {
      throw new Error('Player variables must be an object.');
    }
    if (Object.keys(variables).some((key) => !Object.hasOwn(DEFAULT_PLAYER_VARIABLES, key))) {
      throw new Error('Player variables contain an unsupported field.');
    }

    const normalized = {};
    for (const [key, defaultValue] of Object.entries(DEFAULT_PLAYER_VARIABLES)) {
      const savedValue = variables[key] ?? defaultValue;
      // Upgrade the previous StoryInit default when restoring or syncing old clients.
      const value = key === 'status' && savedValue === 'init' ? 'welcome' : savedValue;
      if (typeof value !== typeof defaultValue
        || (typeof value === 'number' && !Number.isFinite(value))
        || (key === 'size' && (!Number.isInteger(value) || value < 1))
        || (typeof value === 'string' && value.length > 80)) {
        throw new Error(`Player variable ${key} has an invalid value.`);
      }
      normalized[key] = value;
    }

    return normalized;
  }

  setPlayerVariables(playerId, playerToken, variables) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return null;

    const player = this.players.get(playerId);
    if (!playerToken || player.playerToken !== playerToken) return null;

    const previousVariables = { ...player.variables };
    player.variables = this.normalizePlayerVariables(variables);
    this.syncPlayerName(player);
    player.variables.mutation = player.lifeState.mutation;
    this.syncPlayerSize(player);
    if (player.lifeState.currentRunIndex !== null && !player.lifeState.alive) {
      player.variables.strength = 0;
      player.variables.status = 'dead';
      player.lifeState.pendingFood = null;
    }
    return previousVariables;
  }

  restorePlayerVariables(playerId, playerToken, variables) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return false;

    const player = this.players.get(playerId);
    if (!playerToken || player.playerToken !== playerToken) return false;

    player.variables = this.normalizePlayerVariables(variables);
    player.variables.mutation = player.lifeState.mutation;
    this.syncPlayerName(player);
    this.syncPlayerSize(player);
    return true;
  }

  getPlayerVariables(playerId) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return null;

    const player = this.players.get(playerId);
    return {
      ...player.variables,
      size: this.getPlayerSize(player),
      mutation: player.lifeState.mutation,
    };
  }

  releasePlayerClaim(playerId, playerToken, socketId) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return false;

    const player = this.players.get(playerId);
    if (player.playerToken !== playerToken
      || (player.socketId !== null && player.socketId !== socketId)) return false;

    player.playerToken = null;
    player.cardState = 'available';
    player.variables = { ...DEFAULT_PLAYER_VARIABLES };
    player.lifeState = this.createPlayerLifeState();
    player.socketId = null;
    player.connected = false;
    return true;
  }

  // Clear all player claims and connection states while retaining spreadsheet codes.
  resetGame() {
    for (const playerId of this.players.keys()) {
      const { color } = this.players.get(playerId);
      this.players.set(playerId, {
        color,
        cardState: 'available',
        variables: { ...DEFAULT_PLAYER_VARIABLES },
        lifeState: this.createPlayerLifeState(),
        playerToken: null,
        socketId: null,
        connected: false,
      });
    }
  }

  // Return the game ID and player availability data for the dashboard.
  getDashboardState() {
    return {
      gameID: this.gameID,
      players: Array.from(this.players, ([playerId, player]) => ({
        playerId,
        color: player.color,
        cardState: player.cardState,
        playerName: player.variables.name,
        playerVariableStatus: player.variables.status,
        ...(player.lifeState.currentRunIndex !== null && !player.lifeState.alive
          ? { dead: true }
          : {}),
        ...(this.modeId === 'feeding-2' || this.modeId === 'combat-1'
          ? {
            feedingTwoOffer: this.modeId === 'combat-1'
              ? player.lifeState.pendingFood?.modeId === 'feeding-2'
                ? { ...player.lifeState.pendingFood.food }
                : null
              : this.getPlayerFeedingTwoFood(playerId),
            ...(this.getPlayerCombatState(playerId)
              ? { combatRole: this.getPlayerCombatState(playerId).role }
              : {}),
          }
          : {}),
        status: player.playerToken ? 'joined' : 'available',
        connectionStatus: !player.playerToken
          ? 'not joined'
          : player.connected ? 'connected' : 'disconnected',
      })),
    };
  }
}

module.exports = GameState;
