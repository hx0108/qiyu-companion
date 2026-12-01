'use strict';

const { credentialHash } = require('../domain/trial-invite-auth');

async function createEmailSessionReader(pool) {
  const readiness = await pool.query('SELECT app.email_session_reader_role_ready() AS ready');
  if (readiness.rows[0]?.ready !== true) throw new Error('Email session reader role is not ready');
  return {
    async resolveSession(token) {
      if (typeof token !== 'string' || !/^email_at_[a-zA-Z0-9_-]{43}$/.test(token)) return null;
      const result = await pool.query('SELECT account_id, has_trial_access FROM app.resolve_email_session($1::bytea)', [credentialHash(token)]);
      return result.rows[0] || null;
    }
  };
}

module.exports = { createEmailSessionReader };
