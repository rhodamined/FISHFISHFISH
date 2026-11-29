const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const STATUS_DISPLAY_MODES = new Set(['full', 'dots', 'hidden']);

class DashboardConfigStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.pendingWrite = Promise.resolve();
  }

  async load() {
    let contents;
    try {
      contents = await fs.readFile(this.filePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error(`Unable to read dashboard config from ${this.filePath}.`, { cause: error });
    }

    try {
      const config = JSON.parse(contents);
      if (config.version !== 1 || !STATUS_DISPLAY_MODES.has(config.statusDisplayMode)) {
        throw new Error('Unsupported or invalid dashboard config.');
      }
      return config;
    } catch (error) {
      throw new Error(`Dashboard config file ${this.filePath} contains invalid JSON or data.`, {
        cause: error,
      });
    }
  }

  save(config) {
    if (!config || config.version !== 1 || !STATUS_DISPLAY_MODES.has(config.statusDisplayMode)) {
      return Promise.reject(new Error('Cannot save invalid dashboard config.'));
    }

    const snapshot = `${JSON.stringify(config, null, 2)}\n`;
    const write = () => this.writeSnapshot(snapshot);
    this.pendingWrite = this.pendingWrite.then(write, write);
    return this.pendingWrite;
  }

  async writeSnapshot(contents) {
    const directory = path.dirname(this.filePath);
    const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;

    try {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await fs.chmod(directory, 0o700);
      await fs.writeFile(temporaryPath, contents, { encoding: 'utf8', mode: 0o600 });
      await fs.rename(temporaryPath, this.filePath);
      await fs.chmod(this.filePath, 0o600);
    } catch (error) {
      try {
        await fs.unlink(temporaryPath);
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') error.cleanupError = cleanupError;
      }
      throw new Error(`Unable to save dashboard config to ${this.filePath}.`, { cause: error });
    }
  }
}

module.exports = { DashboardConfigStore, STATUS_DISPLAY_MODES };
