const test = require('node:test');
const assert = require('node:assert/strict');
const { createSocketSyncCoordinator } = require('./socket_sync_coordinator');

const wait = (milliseconds) => new Promise((resolve) => {
  setTimeout(resolve, milliseconds);
});

test('debounces updates and sends only the newest snapshot', async () => {
  const sent = [];
  const coordinator = createSocketSyncCoordinator({ delay: 20 });
  const channel = coordinator.registerChannel('player', {
    send: (snapshot, acknowledge) => {
      sent.push(snapshot);
      acknowledge(null, { ok: true });
    },
  });

  channel.update({ name: 'A' });
  channel.update({ name: 'Ada' });
  await wait(35);

  assert.deepEqual(sent, [{ name: 'Ada' }]);
});

test('coalesces updates while a request is in flight', async () => {
  const sent = [];
  const acknowledgements = [];
  const coordinator = createSocketSyncCoordinator({ delay: 25 });
  const channel = coordinator.registerChannel('player', {
    send: (snapshot, acknowledge) => {
      sent.push(snapshot);
      acknowledgements.push(acknowledge);
    },
  });

  channel.update({ name: 'A' });
  channel.flush();
  channel.update({ name: 'Ad' });
  channel.update({ name: 'Ada' });
  acknowledgements[0](null, { ok: true });

  assert.deepEqual(sent, [{ name: 'A' }]);
  await wait(40);
  assert.deepEqual(sent, [{ name: 'A' }, { name: 'Ada' }]);
  acknowledgements[1](null, { ok: true });
});

test('flush sends immediately and cancels the debounce timer', async () => {
  const sent = [];
  const coordinator = createSocketSyncCoordinator({ delay: 100 });
  const channel = coordinator.registerChannel('player', {
    send: (snapshot, acknowledge) => {
      sent.push(snapshot);
      acknowledge(null, { ok: true });
    },
  });

  channel.update({ name: 'Ada' });
  channel.flush();
  await wait(120);

  assert.deepEqual(sent, [{ name: 'Ada' }]);
});

test('reports failed acknowledgements and retries the failed snapshot on flush', () => {
  const sent = [];
  const errors = [];
  const acknowledgements = [];
  const coordinator = createSocketSyncCoordinator({ delay: 100 });
  const channel = coordinator.registerChannel('player', {
    send: (snapshot, acknowledge) => {
      sent.push(snapshot);
      acknowledgements.push(acknowledge);
    },
    onError: (error, response, snapshot) => errors.push({ error, response, snapshot }),
  });

  channel.update({ name: 'Ada' });
  channel.flush();
  acknowledgements[0](null, { ok: false, error: 'state_save_failed' });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].error.message, 'state_save_failed');
  assert.deepEqual(errors[0].snapshot, { name: 'Ada' });

  channel.flush();
  assert.deepEqual(sent, [{ name: 'Ada' }, { name: 'Ada' }]);
  acknowledgements[1](null, { ok: true });
});

test('cancel drops pending updates', async () => {
  const sent = [];
  const coordinator = createSocketSyncCoordinator({ delay: 20 });
  const channel = coordinator.registerChannel('player', {
    send: (snapshot, acknowledge) => {
      sent.push(snapshot);
      acknowledge(null, { ok: true });
    },
  });

  channel.update({ name: 'Ada' });
  channel.cancel();
  await wait(35);

  assert.deepEqual(sent, []);
});
