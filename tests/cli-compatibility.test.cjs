'use strict';
const test = require('node:test');
test('reviewed legacy CLI stdout, stderr and exit codes remain unchanged without network or credential helpers', () => {
  require('../scripts/cli-baseline.cjs').check();
});
