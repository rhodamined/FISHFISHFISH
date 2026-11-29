const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const StateStore = require('./state_store');

test('saves and loads formatted JSON state with private file permissions', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fishfishfish-state-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'game-state.json');
  const store = new StateStore(filePath);
  const state = {
    version: 1,
    gameID: 'ABC123',
    players: [{ playerId: 'FISH1', playerToken: 'secret-token' }],
  };

  await store.save(state);

  const contents = await fs.readFile(filePath, 'utf8');
  assert.match(contents, /\n  "gameID": "ABC123"/);
  assert.deepEqual(await store.load(), state);
  assert.equal((await fs.stat(filePath)).mode & 0o777, 0o600);
});

test('returns null when no save file exists', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fishfishfish-state-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new StateStore(path.join(directory, 'missing.json'));

  assert.equal(await store.load(), null);
});

test('rejects invalid JSON and unsupported save versions', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fishfishfish-state-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'game-state.json');
  const store = new StateStore(filePath);

  await fs.writeFile(filePath, '{invalid');
  await assert.rejects(store.load(), /invalid JSON or data/);
  await fs.writeFile(filePath, JSON.stringify({ version: 2 }));
  await assert.rejects(store.load(), /invalid JSON or data/);
});
