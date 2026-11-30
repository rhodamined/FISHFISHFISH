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
