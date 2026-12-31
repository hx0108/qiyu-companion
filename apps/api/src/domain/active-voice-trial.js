'use strict';

function hasActiveUnlimitedVoiceTrial(store, accountId, now = new Date()) {
  return [...store.subscriptions.values()].some((subscription) => subscription.account_id === accountId
    && subscription.channel === 'DEVELOPMENT_TRIAL'
    && subscription.state === 'TRIAL'
    && typeof subscription.period_end === 'string'
    && new Date(subscription.period_end) > now);
}

module.exports = {hasActiveUnlimitedVoiceTrial};
