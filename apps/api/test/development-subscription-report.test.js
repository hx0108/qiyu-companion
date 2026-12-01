'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { parseReportOptions, runProductAnalyticsReport } = require('../scripts/run-product-analytics-report');

const runtime = process.env.QIYU_ANALYTICS_PGLITE_MODULE;

test('开发转化只使用成熟报价队列，订单核对保留无曝光支付与缺发权情况', {
  skip: !runtime && 'QIYU_ANALYTICS_PGLITE_MODULE is not configured'
}, async () => {
  const { PGlite } = require(runtime);
  const db = new PGlite();
  const uuid = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
  try {
    await db.exec(`
      CREATE ROLE qiyu_app;
      CREATE SCHEMA app;
      CREATE FUNCTION app.current_account_id() RETURNS uuid LANGUAGE sql STABLE
        AS $$ SELECT NULLIF(current_setting('app.account_id', true), '')::uuid $$;
      CREATE TABLE schema_migrations (migration_id text PRIMARY KEY);
      CREATE TABLE accounts (account_id uuid PRIMARY KEY);
      CREATE TABLE subscription_orders (
        order_id int PRIMARY KEY, account_id uuid, subscription_id int, sku text, amount_fen int,
        currency text, channel text, created_at timestamptz
      );
      CREATE TABLE payment_events (provider_event_id text, account_id uuid, subscription_id int,
        event_type text, outcome text, created_at timestamptz);
      CREATE TABLE entitlement_ledgers (source_event_id text, account_id uuid, action text, source text, created_at timestamptz);
      INSERT INTO accounts VALUES ('${uuid(1)}'), ('${uuid(2)}'), ('${uuid(3)}');
    `);
    await db.exec(readFileSync(join(__dirname, '../../../infra/postgres/migrations/114_development_subscription_funnel.sql'), 'utf8'));
    await db.exec(readFileSync(join(__dirname, '../../../infra/postgres/migrations/118_development_refund_amounts.sql'), 'utf8'));
    await db.exec(`
      INSERT INTO development_offer_exposures (account_id, exposure_id, sku, amount_fen, currency, billing_cycle, viewed_at, clicked_at) VALUES
        ('${uuid(1)}','${uuid(11)}','monthly',3900,'CNY','MONTH','2026-11-01 00:00Z','2026-11-01 01:00Z'),
        ('${uuid(1)}','${uuid(12)}','monthly',3900,'CNY','MONTH','2026-11-02 00:00Z',NULL),
        ('${uuid(2)}','${uuid(21)}','monthly',3900,'CNY','MONTH','2026-11-09 00:00Z',NULL);
      INSERT INTO subscription_orders VALUES
        (1,'${uuid(1)}',1,'monthly',3900,'CNY','DEVELOPMENT_SIMULATED','2026-11-02 01:00Z','${uuid(12)}'),
        (2,'${uuid(2)}',2,'monthly',3900,'CNY','DEVELOPMENT_SIMULATED','2026-11-09 01:00Z',NULL),
        (3,'${uuid(3)}',3,'monthly',3900,'CNY','DEVELOPMENT_SIMULATED','2026-11-02 01:00Z',NULL),
        (4,'${uuid(3)}',4,'monthly',3900,'CNY','MANUAL_OFFLINE_PAYMENT','2026-11-02 01:00Z',NULL);
      INSERT INTO payment_events VALUES
        ('purchase','${uuid(1)}',1,'PURCHASE_SUCCEEDED','APPLIED','2026-11-02 02:00Z'),
        ('duplicate','${uuid(1)}',1,'PURCHASE_SUCCEEDED','APPLIED','2026-11-02 02:01Z'),
        ('refund','${uuid(1)}',1,'REFUND_PARTIAL','APPLIED','2026-11-02 03:00Z'),
        ('quarantine','${uuid(2)}',2,'PURCHASE_SUCCEEDED','QUARANTINED','2026-11-09 02:00Z'),
        ('failed','${uuid(2)}',2,'PAYMENT_FAILED','APPLIED','2026-11-09 02:01Z'),
        ('unlinked','${uuid(3)}',3,'PURCHASE_SUCCEEDED','APPLIED','2026-11-02 02:00Z'),
        ('manual','${uuid(3)}',4,'PURCHASE_SUCCEEDED','APPLIED','2026-11-02 02:00Z');
      INSERT INTO entitlement_ledgers VALUES
        ('purchase','${uuid(1)}','GRANT','PAYMENT_VERIFIED','2026-11-02 02:00Z'),
        ('purchase','${uuid(1)}','GRANT','PAYMENT_VERIFIED','2026-11-02 02:00Z');
    `);
    const run = (name) => db.query(readFileSync(join(__dirname, '../scripts', name), 'utf8'),
      ['2026-11-01 00:00Z', '2026-11-10 00:00Z', '2026-11-10 00:00Z']);
    const [offer] = (await run('development-subscription-offer-report.sql')).rows;
    assert.equal(offer.eligible_exposed_accounts, 2);
    assert.equal(offer.mature_exposed_accounts, 1);
    assert.equal(offer.clicked_accounts, 1);
    assert.equal(offer.checkout_accounts, 1);
    assert.equal(offer.simulated_first_paid_accounts, 1);
    const [payment] = (await run('development-subscription-payment-report.sql')).rows;
    assert.equal(payment.checkout_orders, 3);
    assert.equal(payment.simulated_first_paid_orders, 2);
    assert.equal(payment.simulated_first_paid_without_exposure_orders, 1);
    assert.equal(payment.first_payment_grant_orders, 1);
    assert.equal(payment.first_paid_without_grant_orders, 1);
    assert.equal(payment.failed_without_first_payment_orders, 1);
    assert.equal(payment.refunded_first_paid_orders, 1);
    assert.equal(payment.refunded_orders_missing_amount, 1);
    assert.equal(Number(payment.simulated_gross_fen), 7800);
    assert.equal(Number(payment.known_simulated_refund_fen), 0);

    await db.exec(`INSERT INTO development_offer_exposures
      (account_id, exposure_id, sku, amount_fen, currency, billing_cycle, viewed_at) VALUES
      ('${uuid(2)}','${uuid(22)}','monthly',3900,'CNY','MONTH','2026-11-11 00:00Z'),
      ('${uuid(2)}','${uuid(23)}','monthly',2900,'CNY','MONTH','2026-11-11 00:00Z');`);
    const offerSql = readFileSync(join(__dirname, '../scripts/development-subscription-offer-report.sql'), 'utf8');
    const { rows: laterOffers } = await db.query(offerSql, ['2026-11-10 00:00Z', '2026-11-17 00:00Z', '2026-11-19 00:00Z']);
    assert.deepEqual(laterOffers.map(row => [row.quoted_amount_fen, row.eligible_exposed_accounts]), [[2900, 1]]);
    const { rows: [firstWindow] } = await db.query(offerSql, ['2026-11-01 00:00Z', '2026-11-02 00:00Z', '2026-11-10 00:00Z']);
    assert.equal(firstWindow.simulated_first_paid_accounts, 1);

    await db.exec(`
      CREATE TABLE subscriptions (account_id uuid, subscription_id int, channel text,
        period_start timestamptz, period_end timestamptz, development_renewal_cancelled_at timestamptz);
      INSERT INTO subscriptions VALUES
        ('${uuid(1)}',11,'DEVELOPMENT_TRIAL','2026-11-01 00:00Z','2026-11-08 00:00Z',NULL),
        ('${uuid(2)}',22,'DEVELOPMENT_TRIAL','2026-11-09 00:00Z','2026-11-16 00:00Z',NULL),
        ('${uuid(3)}',33,'DEVELOPMENT_TRIAL','2026-11-03 00:00Z','2026-11-10 00:00Z',NULL),
        ('${uuid(3)}',4,'MANUAL_OFFLINE_PAYMENT','2026-11-01 00:00Z','2026-12-01 00:00Z',NULL),
        ('${uuid(1)}',1,'DEVELOPMENT_SIMULATED','2026-11-02 02:00Z','2026-12-02 02:00Z','2026-12-09 00:00Z');
      ALTER TABLE subscription_orders ADD COLUMN auto_renew boolean NOT NULL DEFAULT false;
      ALTER TABLE entitlement_ledgers ADD COLUMN entitlement_id text;
      UPDATE entitlement_ledgers SET entitlement_id = '1:2026-12-02T02:00:00.000Z';
      INSERT INTO payment_events VALUES
        ('renew','${uuid(1)}',1,'RENEWAL_SUCCEEDED','APPLIED','2026-12-02 03:00Z');
    `);
    const read = (name, asOf) => db.query(readFileSync(join(__dirname, '../scripts', name), 'utf8'),
      ['2026-11-01 00:00Z', '2026-11-10 00:00Z', asOf]);
    const [trial] = (await read('development-subscription-trial-report.sql', '2026-11-17 00:00Z')).rows;
    assert.deepEqual(trial, {
      channel: 'DEVELOPMENT_SIMULATED', eligible_trial_accounts: 2, mature_trial_accounts: 1, simulated_first_paid_accounts: 1
    });
    const [immatureRenewal] = (await read('development-first-renewal-report.sql', '2026-12-08 00:00Z')).rows;
    assert.equal(immatureRenewal.mature_first_renewal_accounts, 0);
    assert.equal(immatureRenewal.recorded_renewal_cancellation_accounts, 0);
    const [renewal] = (await read('development-first-renewal-report.sql', '2026-12-10 00:00Z')).rows;
    assert.equal(renewal.first_paid_accounts, 2);
    assert.equal(renewal.unknown_first_due_accounts, 1);
    assert.equal(renewal.mature_first_renewal_accounts, 1);
    assert.equal(renewal.simulated_first_renewed_accounts, 1);
    assert.equal(renewal.recorded_renewal_cancellation_accounts, 1);
    const options = parseReportOptions(['--mode=development-simulated', '--from=2026-11-01T00:00:00Z',
      '--to=2026-11-10T00:00:00Z', '--as-of=2026-12-10T00:00:00Z']);
    const report = await runProductAnalyticsReport(db, options);
    assert.equal(report.offer_cohort_version, 2);
    assert.deepEqual(report.real_subscription_conversion, { status: 'NOT_APPLICABLE' });
    assert.deepEqual(Object.keys(report.reports), ['offers', 'payments', 'trial_conversion', 'first_renewal']);
    assert.deepEqual(report.reports.first_renewal, [renewal]);
  } finally {
    await db.close();
  }
});

test('报表命令要求时区、排序后的观察窗口和封测覆盖起点', () => {
  const mode = '--mode=closed-trial';
  const from = '--from=2026-11-18T08:00:00+08:00';
  const to = '--to=2026-11-19T00:00:00Z';
  const asOf = '--as-of=2026-11-20T00:00:00Z';
  const coverage = '--coverage-from=2026-11-18T00:00:00Z';
  assert.equal(parseReportOptions([mode, from, to, asOf, coverage]).from, '2026-11-18T00:00:00.000Z');
  assert.throws(() => parseReportOptions([mode, from, to, asOf]), /coverage-from/);
  assert.throws(() => parseReportOptions([mode, from, to, '--as-of=2026-11-18T00:00:00Z', coverage]), /时间窗口/);
  assert.throws(() => parseReportOptions([mode, '--from=2026-11-18', to, asOf, coverage]), /含时区/);
});
