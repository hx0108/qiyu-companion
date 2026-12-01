'use strict';
const {createHash}=require('node:crypto');
// Report only hashes and operation names: SQL text and bound values stay private.
function recordSqlFingerprint(map, sql, elapsedMs) {
 const normalized=String(sql).replace(/\s+/g,' ').trim();
 const fingerprint=createHash('sha256').update(normalized).digest('hex');
 const current=map.get(fingerprint)||{fingerprint,operation:(normalized.match(/^[a-z]+/i)?.[0]||'OTHER').toUpperCase(),count:0,total_ms:0,max_ms:0};
 current.count++;current.total_ms+=elapsedMs;current.max_ms=Math.max(current.max_ms,elapsedMs);map.set(fingerprint,current);
}
module.exports={recordSqlFingerprint};
