'use strict';
// Baseline subprocesses must never use real network, browser, credential helper or PowerShell.
const deny = () => { throw Error('OFFLINE_BASELINE_SIDE_EFFECT'); };
global.fetch = deny;
for (const name of ['node:http','node:https']) { const m = require(name); m.request = deny; m.get = deny; }
require('node:net').Socket.prototype.connect = deny;
require('node:tls').connect = deny;
for (const name of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']) require('node:child_process')[name] = deny;
