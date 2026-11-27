'use strict';
// Source sessions are read only. Accept .private and its sessions subdirectory.
const S = require('../session.cjs');
function createSessionStore({directory, protect}) {
  return {load: selector => S.load(directory, selector, protect)};
}
module.exports = {createSessionStore};
