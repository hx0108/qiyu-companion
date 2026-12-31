'use strict';

// Repository owns transaction and RLS scope establishment. Domain state mapping
// remains in PostgresStore so it can preserve the existing M1 Store contract.
class PostgresRepository {
  constructor(client) { this.client = client; }

  async beginAccountScope(accountId, memoryV3 = 'off', {readOnly = false, batchRole = false} = {}) {
    const begin = readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN';
    // Only fixed SQL goes over the simple protocol. Keep the account and
    // memory mode parameterized and finish RLS setup before any table access.
    if (batchRole) await this.client.query(begin + '; SET LOCAL ROLE qiyu_app');
    else {
      await this.client.query(begin);
      await this.client.query('SET LOCAL ROLE qiyu_app');
    }
    const scope = "SELECT set_config('app.account_id', $1, true), set_config('app.character_id', '', true)";
    if (memoryV3 === 'active' || memoryV3 === 'shadow') {
      await this.client.query(scope + ", set_config('app.memory_v3_mode', $2, true)", [accountId, memoryV3]);
    } else {
      await this.client.query(scope, [accountId]);
    }
  }

  async seedDevelopmentAccount(accountId, noticeId) {
    await this.client.query('INSERT INTO accounts (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING', [accountId]);
    await this.client.query('INSERT INTO account_interaction_controls (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING', [accountId]);
    await this.client.query(`INSERT INTO required_notices (notice_id, account_id, type, notice_version, state)
      VALUES ($1, $2, 'AI_IDENTITY', 'ai_identity_m1.0', 'PENDING') ON CONFLICT (account_id, type, notice_version) DO NOTHING`, [noticeId, accountId]);
  }

  commit() { return this.client.query('COMMIT'); }
  rollback() { return this.client.query('ROLLBACK'); }
}

module.exports = { PostgresRepository };
