'use strict';
const api = require('./packages/domain/album/api.cjs');
const {apiRequest} = require('./shy-api.cjs');
module.exports = {...api};
for (const name of ['detail','list','prepare']) module.exports[name] = (session, value, request = apiRequest) => api[name](session, value, request);
for (const name of ['create','append','publish','unpublish']) module.exports[name] = (session, value, options = {}) => api[name](session, value, {...options, request: options.request || apiRequest});
