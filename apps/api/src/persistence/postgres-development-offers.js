'use strict';

const { PostgresRepository } = require('./postgres-repository');

async function recordDevelopmentOffer(pool, accountId, { exposureId, plan, currency, clicked }) {
  const client = await pool.connect();
  const repository = new PostgresRepository(client);
  try {
    await repository.beginAccountScope(accountId);
    const result = clicked
      ? await client.query(`UPDATE development_offer_exposures
          SET clicked_at = COALESCE(clicked_at, statement_timestamp())
          WHERE account_id = $1 AND exposure_id = $2 AND sku = $3
            AND viewed_at > statement_timestamp() - INTERVAL '7 days'`, [accountId, exposureId, plan.sku])
      : await client.query(`INSERT INTO development_offer_exposures
          (account_id, exposure_id, sku, amount_fen, currency, billing_cycle)
          SELECT $1, $2, $3, $4, $5, $6
          WHERE EXISTS (SELECT 1 FROM accounts WHERE account_id = $1 AND account_status = 'OPEN' AND deleted_at IS NULL)
          ON CONFLICT (account_id, exposure_id) DO NOTHING`,
        [accountId, exposureId, plan.sku, plan.price_fen, currency, plan.billing_cycle]);
    await repository.commit();
    return { accepted: result.rowCount === 1 };
  } catch (error) {
    await repository.rollback();
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { recordDevelopmentOffer };
