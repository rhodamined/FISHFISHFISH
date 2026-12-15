(() => {
  // Shared player defaults: keep StoryInit in client/project/twee/00-Start.twee
  // aligned (enforced by server/classes/game_state.test.js); server run resets
  // use these values, and the player/game-state catalogs document the contract.
  // `size` is fish size; food records use the separate `foodSize` field.
  const defaults = Object.freeze({
    name: 'nobody',
    strength: 5,
    speed: 5,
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
