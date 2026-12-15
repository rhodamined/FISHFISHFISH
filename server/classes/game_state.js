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
    this.currentFood = null;
    this.fedFoodIndexes = new Set();
    this.nextFoodIndex = 0;
    this.modeId = 'character-selection';
    this.characterSelectionLocked = false;
    this.gameID = null;
    this.issuedGameIDs = new Set();
  }

  // Start a game only after validating its full player-ID list.
  startNewGame(players, foodDatabase = []) {
    const normalizedPlayers = this.normalizePlayers(players);
    const normalizedFoodDatabase = this.normalizeFoodDatabase(foodDatabase);
    const gameID = this.createGameID();
    this.players = new Map(normalizedPlayers.map(({ playerId, color }) => [
      playerId,
      {
        color,
        cardState: 'available',
        variables: { ...DEFAULT_PLAYER_VARIABLES },
        playerToken: null,
        socketId: null,
        connected: false,
      },
    ]));
    this.foodDatabase = normalizedFoodDatabase;
    this.currentFood = null;
    this.fedFoodIndexes = new Set();
    this.nextFoodIndex = 0;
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
        this.normalizePlayerVariables(player.variables);
      } catch (error) {
        throw new Error(`Saved player ${index + 1} has invalid player variables.`, { cause: error });
      }
      return player;
    }));
    const normalizedFoodDatabase = this.normalizeFoodDatabase(state.foodDatabase ?? []);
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
        socketId: null,
        connected: false,
      },
    ]));
    this.foodDatabase = normalizedFoodDatabase;
    this.currentFood = normalizedCurrentFood;
    this.fedFoodIndexes = normalizedFedFoodIndexes;
    this.nextFoodIndex = normalizedNextFoodIndex;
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
      currentFood: this.currentFood ? { ...this.currentFood } : null,
      fedFoodIndexes: Array.from(this.fedFoodIndexes),
      nextFoodIndex: this.nextFoodIndex,
      modeId: this.modeId,
      characterSelectionLocked: this.characterSelectionLocked,
      players: Array.from(this.players, ([playerId, player]) => ({
        playerId,
        color: player.color,
        cardState: player.cardState,
        variables: { ...player.variables },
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

      const { name, size, speedModifier, strengthModifier, mutationModifier, flavorText } = food;
      if (typeof name !== 'string' || name.trim() === '') {
        throw new Error(`Food item ${index + 1} must have a non-empty name.`);
      }
      if (![size, speedModifier, strengthModifier, mutationModifier].every(Number.isInteger)) {
        throw new Error(`Food item ${index + 1} must have integer size and modifiers.`);
      }
      if (typeof flavorText !== 'string') {
        throw new Error(`Food item ${index + 1} must have flavor text as a string.`);
      }

      return {
        name: name.trim(),
        size,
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
    };
  }

  getModeTransitionState() {
    return {
      modeId: this.modeId,
      characterSelectionLocked: this.characterSelectionLocked,
      feedingState: this.getFeedingState(),
    };
  }

  restoreModeTransitionState(state) {
    if (!state || !getGameMode(state.modeId) || typeof state.characterSelectionLocked !== 'boolean') {
      throw new Error('Mode transition state is invalid.');
    }
    this.restoreFeedingState(state.feedingState);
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
    this.modeId = modeId;
    if (modeId !== 'character-selection') this.characterSelectionLocked = true;
    return { ok: true, changed: true, mode: this.getModeState() };
  }

  areFoodItemsEqual(first, second) {
    return first.name === second.name
      && first.size === second.size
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
    return previousVariables;
  }

  restorePlayerVariables(playerId, playerToken, variables) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return false;

    const player = this.players.get(playerId);
    if (!playerToken || player.playerToken !== playerToken) return false;

    player.variables = this.normalizePlayerVariables(variables);
    return true;
  }

  getPlayerVariables(playerId) {
    playerId = this.findPlayerId(playerId);
    if (!playerId) return null;

    return { ...this.players.get(playerId).variables };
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
        status: player.playerToken ? 'joined' : 'available',
        connectionStatus: !player.playerToken
          ? 'not joined'
          : player.connected ? 'connected' : 'disconnected',
      })),
    };
  }
}

module.exports = GameState;
