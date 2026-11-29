const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DashboardConfigStore } = require('./dashboard_config_store');

test('saves and loads the dashboard status display preference', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fishfishfish-dashboard-config-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'config.json');
  const store = new DashboardConfigStore(filePath);
  const config = { version: 1, statusDisplayMode: 'dots' };

  await store.save(config);

  assert.deepEqual(await store.load(), config);
  assert.equal((await fs.stat(filePath)).mode & 0o777, 0o600);
});

test('returns null when the dashboard config does not exist', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fishfishfish-dashboard-config-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));

  assert.equal(await new DashboardConfigStore(path.join(directory, 'config.json')).load(), null);
});

test('rejects malformed or unsupported dashboard config', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fishfishfish-dashboard-config-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'config.json');
  const store = new DashboardConfigStore(filePath);

  await fs.writeFile(filePath, '{invalid');
  await assert.rejects(store.load(), /invalid JSON or data/);
  await fs.writeFile(filePath, JSON.stringify({ version: 1, statusDisplayMode: 'other' }));
  await assert.rejects(store.load(), /invalid JSON or data/);
  await assert.rejects(store.save({ version: 1, statusDisplayMode: 'other' }), /invalid dashboard config/);
});
