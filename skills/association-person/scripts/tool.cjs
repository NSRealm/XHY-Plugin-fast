#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path');
const skill=path.resolve(__dirname,'..'),embedded=path.join(skill,'runtime');
const root=fs.existsSync(embedded)?embedded:path.resolve(skill,'../..');
require(path.join(root,'scripts/skill-entry.cjs')).run(skill,process.argv.slice(2));
