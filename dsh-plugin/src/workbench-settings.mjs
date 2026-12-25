import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { localCredRoot } from './dpapi.mjs';

// C1: The workbench preference lives in the plugin's local state.
export function createWorkbenchSettings({ stateDir = path.join(localCredRoot(), 'dsh-state') } = {}) {
  const file = path.join(stateDir, 'workbench-settings.json');

  function load() {
    try {
      return { keepOpen: JSON.parse(fs.readFileSync(file, 'utf8'))?.keepOpen === true };
    } catch (error) {
      if (error.code === 'ENOENT') return { keepOpen: false };
      throw error;
    }
  }

  function save(keepOpen) {
    const settings = { keepOpen };
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(settings), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
    return settings;
  }

  return { load, save };
}
