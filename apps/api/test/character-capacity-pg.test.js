'use strict';
const test=require('node:test'); const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto'); const {Pool}=require('pg');
const url=process.env.QIYU_CHARACTER_CAPACITY_PG_URL;
test('PG three-slot capacity serializes competing creates and restores', {skip:!url && 'dedicated PG URL not configured'}, async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.match(parsed.pathname,/^\/qiyu_character_capacity_test_/);
 const pool=new Pool({connectionString:url});const account=randomUUID();
 try {
  await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[account]);
  await pool.query('INSERT INTO characters(account_id) VALUES($1),($1)',[account]);
  const create=()=>pool.query('INSERT INTO characters(account_id) VALUES($1) RETURNING character_id,active_slot',[account]);
  const races=await Promise.allSettled([create(),create()]);
  assert.equal(races.filter(r=>r.status==='fulfilled').length,1);
  const failed=races.find(r=>r.status==='rejected');assert.match(failed.reason.message,/CHARACTER_CAPACITY_REACHED/);
  const rows=(await pool.query('SELECT character_id,active_slot FROM characters WHERE account_id=$1 ORDER BY active_slot',[account])).rows;
  assert.deepEqual(rows.map(r=>r.active_slot),[1,2,3]);
  const old=rows[1].character_id;
  await pool.query("UPDATE characters SET status='ARCHIVED' WHERE character_id=$1",[old]);
  assert.equal((await create()).rows[0].active_slot,2);
  await assert.rejects(pool.query("UPDATE characters SET status='ACTIVE' WHERE character_id=$1",[old]),/CHARACTER_CAPACITY_REACHED/);
  assert.equal((await pool.query('SELECT active_slot FROM characters WHERE character_id=$1',[old])).rows[0].active_slot,null);
 } finally {await pool.end();}
});
