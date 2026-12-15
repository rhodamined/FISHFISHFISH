const { randomInt, randomUUID } = require('node:crypto');
// Shared player-variable defaults and keys are defined in shared/player-variables.js.
const { defaults: DEFAULT_PLAYER_VARIABLES } = require('../../shared/player-variables');
const { getGameMode, getModeOptions } = require('../game_modes');

const GAME_ID_CHARACTERS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const PLAYER_CARD_STATES = new Set(['available', 'welcome']);

class GameState {
  constructor() {
    this.players = new Map();
    this.foodDatabase = [];
    this.feedingTwoFoodDatabase = [];
    this.currentFood = null;
    this.fedFoodIndexes = new Set();
    this.nextFoodIndex = 0;
    this.feedingTwoCurrentFoodSize = null;
    this.feedingTwoClicksAtSize = 0;
    this.feedingTwoOffers = new Map();
    this.feedingTwoEncountered = new Map();
    this.modeId = 'character-selection';
    this.characterSelectionLocked = false;
    this.gameID = null;
    this.issuedGameIDs = new Set();
  }

  // Start a game only after validating its full player-ID list.
  startNewGame(players, foodDatabase = [], feedingTwoFoodDatabase = foodDatabase) {
    const normalizedPlayers = this.normalizePlayers(players);
    const normalizedFoodDatabase = this.normalizeFoodDatabase(foodDatabase);
    const normalizedFeedingTwoFoodDatabase = this.normalizeFoodDatabase(feedingTwoFoodDatabase);
    const gameID = this.createGameID();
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
        this.normalizePlayerLifeState(player.lifeState, variables);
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
        ),
        socketId: null,
        connected: false,
      },
    ]));
    for (const player of this.players.values()) {
      player.variables.mutation = player.lifeState.mutation;
      this.syncPlayerSize(player);
      if (player.lifeState.currentRunIndex !== null && !player.lifeState.alive) {
        player.variables.strength = 0;
        player.variables.status = 'dead';
        player.lifeState.pendingFood = null;
      }
    }
    this.foodDatabase = normalizedFoodDatabase;
    this.feedingTwoFoodDatabase = normalizedFeedingTwoFoodDatabase;
    this.currentFood = normalizedCurrentFood;
    this.fedFoodIndexes = normalizedFedFoodIndexes;
    this.nextFoodIndex = normalizedNextFoodIndex;
    this.restoreFeedingTwoState(state.feedingTwoState);
    this.modeId = modeId;
    this.characterSelectionLocked = characterSelectionLocked;
    this.gameID = state.gameID;
    this.issuedGameIDs.add(state.gameID);
  }

  getPersistentState() {
    return {
      version: 1,
      gameID: this.gameID,
      foodDatabase: this.foodDatabase.map((food) => ({ ...food })),
      feedingTwoFoodDatabase: this.feedingTwoFoodDatabase.map((food) => ({ ...food })),
      currentFood: this.currentFood ? { ...this.currentFood } : null,
      fedFoodIndexes: Array.from(this.fedFoodIndexes),
      nextFoodIndex: this.nextFoodIndex,
      feedingTwoState: this.getFeedingTwoState(),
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

  getFoodDatabase() {
    return this.foodDatabase.map((food) => ({ ...food }));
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
    };
  }

  restoreModeTransitionState(state) {
    if (!state || !getGameMode(state.modeId) || typeof state.characterSelectionLocked !== 'boolean') {
      throw new Error('Mode transition state is invalid.');
    }
    this.restoreFeedingState(state.feedingState);
    this.restoreFeedingTwoState(state.feedingTwoState);
    this.modeId = state.modeId;
    this.characterSelectionLocked = state.characterSelectionLocked;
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

    this.currentFood = null;
    this.fedFoodIndexes = new Set();
    this.nextFoodIndex = 0;
    if (modeId === 'feeding-2') this.resetFeedingTwoState();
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
      runs: [],
      currentRunIndex: null,
      alive: false,
      pendingFood: null,
    };
  }

  clonePlayerLifeState(lifeState) {
    return {
      mutation: lifeState.mutation,
      runs: lifeState.runs.map((run) => ({
        name: run.name,
        foodsEaten: [...run.foodsEaten],
      })),
      currentRunIndex: lifeState.currentRunIndex,
      alive: lifeState.alive,
      pendingFood: lifeState.pendingFood
        ? {
          modeId: lifeState.pendingFood.modeId,
          food: { ...lifeState.pendingFood.food },
        }
        : null,
    };
  }

  normalizePlayerLifeState(state, variables) {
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
        runs: hasSavedRun ? [{ name: variables.name.trim(), foodsEaten: [] }] : [],
        currentRunIndex: hasSavedRun ? 0 : null,
        alive: hasSavedRun && variables.status !== 'dead' && variables.strength > 0,
        pendingFood: null,
      };
    }

    if (!state || typeof state !== 'object' || Array.isArray(state)
      || !Number.isInteger(state.mutation)
      || !Array.isArray(state.runs)
      || typeof state.alive !== 'boolean'
      || !(state.currentRunIndex === null
        || Number.isInteger(state.currentRunIndex))
      || !(state.pendingFood === null || state.pendingFood === undefined
        || (state.pendingFood
          && typeof state.pendingFood === 'object'
          && !Array.isArray(state.pendingFood)
          && ['feeding-1', 'feeding-2'].includes(state.pendingFood.modeId)))) {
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
        || !Array.isArray(run.foodsEaten)
        || run.foodsEaten.some((foodName) => (
          typeof foodName !== 'string' || foodName.length > 80
        ))) {
        throw new Error('Saved player run history is invalid.');
      }
      return { name: run.name.trim(), foodsEaten: [...run.foodsEaten] };
    });

    const currentRunIndex = state.currentRunIndex;
    if ((runs.length === 0 && currentRunIndex !== null)
      || (runs.length > 0 && currentRunIndex !== runs.length - 1)
      || (state.alive && currentRunIndex === null)
      || (!state.alive && state.pendingFood)) {
      throw new Error('Saved player life state has an invalid current run.');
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
      runs,
      currentRunIndex,
      alive: state.alive,
      pendingFood,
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
      alive: lifeState.alive,
      hasStartedRun: lifeState.currentRunIndex !== null,
      needsName: lifeState.currentRunIndex !== null
        && lifeState.runs[lifeState.currentRunIndex].name === '',
      runs: lifeState.runs.map((run) => ({
        name: run.name,
        foodsEaten: [...run.foodsEaten],
      })),
    };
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
    this.syncPlayerSize(player);
    return true;
  }

  startPlayerRun(playerId, name) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return { ok: false, error: 'not_joined' };
    if (typeof name !== 'string' || name.trim() === '' || name.trim().length > 8) {
      return { ok: false, error: 'invalid_name' };
    }

    const player = this.players.get(playerId);
    if (player.lifeState.alive) return { ok: false, error: 'run_already_active' };

    const previousState = this.getPlayerRunSnapshot(playerId);
    const normalizedName = name.trim();
    player.lifeState.runs.push({ name: normalizedName, foodsEaten: [] });
    player.lifeState.currentRunIndex = player.lifeState.runs.length - 1;
    player.lifeState.alive = true;
    player.lifeState.pendingFood = null;
    player.variables = {
      ...DEFAULT_PLAYER_VARIABLES,
      name: normalizedName,
      mutation: player.lifeState.mutation,
    };
    return { ok: true, previousState };
  }

  preparePlayerRun(playerId) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return { ok: false, error: 'not_joined' };

    const player = this.players.get(playerId);
    if (player.lifeState.alive) return { ok: false, error: 'run_already_active' };

    const previousState = this.getPlayerRunSnapshot(playerId);
    player.lifeState.runs.push({ name: '', foodsEaten: [] });
    player.lifeState.currentRunIndex = player.lifeState.runs.length - 1;
    player.lifeState.alive = true;
    player.lifeState.pendingFood = null;
    player.variables = {
      ...DEFAULT_PLAYER_VARIABLES,
      name: '',
      mutation: player.lifeState.mutation,
    };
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
    if (!pendingFood
      || pendingFood.modeId !== this.modeId
      || !expectedFood
      || !this.areFoodItemsEqual(pendingFood.food, expectedFood)) {
      return { ok: false, error: 'no_food_offer' };
    }

    const previousState = this.getPlayerRunSnapshot(playerId);
    const food = { ...pendingFood.food };

    // If a player choose to eat food
    if (action === 'eat') {
      player.variables.strength += food.strengthModifier;
      player.variables.speed += food.speedModifier;
      player.lifeState.mutation += food.mutationModifier;
      player.lifeState.runs[player.lifeState.currentRunIndex].foodsEaten.push(food.name);
    } 
    // if a player declines to eat
    else {
      // player.variables.strength -= 1;
      // right now -- nothing happens. Everyone else will grow. 
    }
    this.syncPlayerSize(player);
    player.variables.mutation = player.lifeState.mutation;
    player.lifeState.pendingFood = null;
    if (player.variables.strength <= 0) {
      player.variables.strength = 0;
      player.variables.status = 'dead';
      player.lifeState.alive = false;
    } else {
      player.variables.status = action === 'eat' ? 'Eating' : 'Not Eating';
    }

    const isDead = !player.lifeState.alive;
    const passage = isDead
      ? '01-Death-001'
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
    const currentRunIndex = player.lifeState.currentRunIndex;
    return currentRunIndex === null
      ? 1
      : 1 + player.lifeState.runs[currentRunIndex].foodsEaten.length;
  }

  syncPlayerSize(player) {
    player.variables.size = this.getPlayerSize(player);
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
        ...(this.modeId === 'feeding-2'
          ? { feedingTwoOffer: this.getPlayerFeedingTwoFood(playerId) }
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
