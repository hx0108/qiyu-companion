'use strict';
const { createHash } = require('node:crypto');
function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortValue(value[key])]));
  return value;
}
function stableHash(value) { return createHash('sha256').update(JSON.stringify(sortValue(value))).digest('hex'); }
module.exports = { stableHash };
