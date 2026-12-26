#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStdioServer } from './server.mjs';

// C6: reserve stdout strictly for MCP JSON-RPC frames; route diagnostic console writes to stderr.
console.log = (...args) => console.error(...args);
console.info = (...args) => console.error(...args);
console.warn = (...args) => console.error(...args);

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));

function parseArgs(argv) {
  const opts = {
    credRoot: process.env.XHY_CRED_ROOT || undefined,
    stateDir: process.env.XHY_STATE_DIR || undefined,
    catalogFile: process.env.XHY_CATALOG_FILE || undefined,
    defaultShId: process.env.XHY_DEFAULT_SH_ID || undefined,
    defaultBranchId: process.env.XHY_DEFAULT_BRANCH_ID || undefined,
    defaultAdminId: process.env.XHY_DEFAULT_ADMIN_ID || undefined,
    superToken: process.env.XHY_SUPER_TOKEN,
  };
  // C6, C24: never pass the temporary credential to browsers or helper processes.
  delete process.env.XHY_SUPER_TOKEN;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--version' || arg === '-v') return { version: true };
    if (arg === '--help' || arg === '-h') return { help: true };
    const next = argv[i + 1];
    if (arg === '--cred-root' && next) { opts.credRoot = next; i++; continue; }
    if (arg === '--state-dir' && next) { opts.stateDir = next; i++; continue; }
    if (arg === '--catalog-file' && next) { opts.catalogFile = next; i++; continue; }
    if (arg === '--sh-id' && next) { opts.defaultShId = next; i++; continue; }
    if (arg === '--branch-id' && next) { opts.defaultBranchId = next; i++; continue; }
    if (arg === '--admin-id' && next) { opts.defaultAdminId = next; i++; continue; }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));

if (opts.version) {
  process.stdout.write(`${PKG.name} ${PKG.version}\n`);
  process.exit(0);
}

if (opts.help) {
  process.stdout.write(
    `${PKG.name} MCP stdio server (${PKG.version})\n` +
    `Usage: xhy-mcp [--sh-id <id>] [--branch-id <id>] [--admin-id <id>] [--cred-root <dir>] [--state-dir <dir>]\n`,
  );
  process.exit(0);
}

startStdioServer(opts);
delete opts.superToken;
