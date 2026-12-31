'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PostgresConversationSummaryRepository } = require('../src/persistence/postgres-conversation-summary-repository');
const { captureScope, dispatchPolicy, invokeSummary } = require('../src/domain/summary-dispatch');
test('PG摘要claim快照绑定源正文：生成期间修订或删除来源会取消提交', async () => {
  for (const operation of ['correct', 'delete', 'archive-restore', 'unchanged']) {
    let messages = [{ message_id: 'm1', conversation_id: 'c1', actor: 'USER', text: '我住在上海', created_at: '2026-09-01T00:00:00Z', retention_expires_at: '2026-12-01T00:00:00Z' }, { message_id: 'm2', conversation_id: 'c1', actor: 'ASSISTANT', text: '记下了', created_at: '2026-09-01T00:01:00Z', retention_expires_at: '2026-12-01T00:00:00Z' }];
    const statements = [];
    const generate = async()=>({ text: '源摘要', modelVersion: 'spy', provider: 'spy', promptVersion: 'conversation-summary.v2' });
    const scope = captureScope(dispatchPolicy(generate),'ch',messages,null,false);
    let archived = false;
    const client = { release() {}, async query(sql) {
      statements.push(sql);
      if (sql.startsWith('WITH next_job')) return { rows: [{ job_id: 'j1', account_id: 'a1', conversation_id: 'c1', source_to_id: 'm2', captured_revocation_epoch: 0, captured_character_version: 1, summary_scope:scope, attempt_count:1, allow_previous_summary:false }] };
      if (sql.startsWith('SELECT m.message_id')) return { rows: messages.map((m) => ({ ...m })) };
      if (sql.startsWith('SELECT state,lease_expires_at FROM conversation_summary_jobs')) return { rows: [{ state: 'PROCESSING',lease_expires_at:new Date(Date.now()+300000) }] };
      if (sql.startsWith('SELECT count(*) AS used')) return {rows:[{used:'0'}]};
      if (sql.startsWith('INSERT INTO conversation_summary_dispatches')) return {rows:[{reserved_at:new Date()}]};
      if (sql.startsWith('UPDATE conversation_summary_dispatches') || sql.startsWith('UPDATE conversation_summary_jobs')) return {rows:[{job_id:'j1'}]};
      if (sql.startsWith('SELECT summary_id')) return { rows: [] };
      if (sql.startsWith('SELECT a.account_status')) return { rows: [{ account_status: 'OPEN', revocation_epoch: 0, status: 'OPEN',character_id:'ch', character_status: 'ACTIVE', character_version: archived ? 3 : 1 }] };
      return { rows: [] };
    } };
    const repository = new PostgresConversationSummaryRepository({ pool: { connect: async () => client } });
    const job = await repository.claimNext();
    const plan = await repository.prepareDispatch(job,generate);
    assert.equal(plan.state,'DISPATCHED');
    const {generated,receipt}=await invokeSummary(job,plan.input,plan.call,generate);
    if (operation === 'archive-restore') archived = true;
    if (operation === 'correct') messages[0].text = '我住在北京';
    if (operation === 'delete') messages = messages.slice(1);
    const result = await repository.complete(job,generated,10,plan.call,receipt,generate);
    assert.equal(statements.filter(sql=>sql.startsWith('INSERT INTO operation_metrics')).length,1);
    assert.equal(result.state, operation === 'unchanged' ? 'COMPLETED' : 'CANCELLED');
    assert.equal(statements.some((sql) => sql.startsWith('INSERT INTO conversation_summaries')), operation === 'unchanged');
  }
});
