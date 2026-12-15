(() => {
  const defaults = Object.freeze({
    name: 'nobody',
    strength: 1,
    speed: 1,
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
