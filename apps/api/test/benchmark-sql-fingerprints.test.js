'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {recordSqlFingerprint}=require('../scripts/benchmark-sql-fingerprints');
test('aggregates matching statement shapes without exposing SQL or values',()=>{
 const samples=new Map();
 recordSqlFingerprint(samples,'SELECT  *\nFROM items WHERE id = $1',4);
 recordSqlFingerprint(samples,'SELECT * FROM items WHERE id = $1',6);
 recordSqlFingerprint(samples,'UPDATE items SET value = $1',2);
 assert.equal(samples.size,2);
 const read=[...samples.values()].find(x=>x.operation==='SELECT');
 assert.equal(read.count,2);assert.equal(read.total_ms,10);assert.equal(read.max_ms,6);
 assert.ok(!JSON.stringify([...samples.values()]).includes('items'));
});
