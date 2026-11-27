#!/usr/bin/env node
'use strict';
const { main } = require('./article-convert/cli.cjs');
if (require.main === module) main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result, null, 2))).catch(error => {
  console.error(JSON.stringify({status:'failed',code:error.code || 'CONVERSION_FAILED',message:error.message}));process.exitCode=1;
});
module.exports = { main };
