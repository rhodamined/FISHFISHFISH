const GAME_MODES = Object.freeze([
  Object.freeze({
    id: 'character-selection',
    label: 'Character Selection',
    passage: null,
    infoText: null,
    hasFeedingControl: false,
  }),
  Object.freeze({
    id: 'feeding-1',
    label: 'Feeding 1',
    passage: '02-Food-001',
    infoText: null,
    hasFeedingControl: true,
  }),
  Object.freeze({
    id: 'feeding-2',
    label: 'Feeding 2',
    passage: '03-Feeding-001',
    infoText: 'Feeding 2 is coming soon.',
    hasFeedingControl: false,
  }),
  Object.freeze({
    id: 'combat-1',
    label: 'Combat 1',
    passage: '04-Combat-001',
    infoText: 'Combat 1 is coming soon.',
    hasFeedingControl: false,
  }),
]);

const GAME_MODES_BY_ID = new Map(GAME_MODES.map((mode) => [mode.id, mode]));

function getGameMode(modeId) {
  return GAME_MODES_BY_ID.get(modeId) ?? null;
}

function getModeOptions() {
  return GAME_MODES.map(({ id, label }) => ({ id, label }));
}

module.exports = { GAME_MODES, getGameMode, getModeOptions };
