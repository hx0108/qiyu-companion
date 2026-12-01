'use strict';

class DevelopmentStore {
  constructor({ accountIds = ['acct_dev_alice', 'acct_dev_bob'] } = {}) {
    this.accounts = new Map(accountIds.map((accountId) => [accountId, account(accountId)]));
    this.characters = new Map();
    this.conversations = new Map();
    this.messages = new Map();
    this.conversationSummaries = new Map();
    this.conversationSummaryJobs = new Map();
    this.assetEmbeddingJobs = new Map();
    this.assetEmbeddings = new Map();
    this.assetEmbeddingDeadLetters = new Map();
    this.conversationSummaryDeadLetters = new Map();
    this.outboxEvents = new Map();
    this.candidates = new Map();
    this.assets = new Map();
    this.lifeEvents = new Map();
    this.lifeEventExtractionJobs = new Map();
    this.messageMemoryRefs = new Map();
    this.followupGrants = new Map();
    this.followupJobs = new Map();
    this.proactiveDailySlots = new Map();
    this.companionShareGrants = new Map(); this.companionRoomSummaries = new Map();
    this.companionRooms = new Map();
    this.companionRoomEvents = new Map();
    this.companionRoomTurns = new Map();
    this.companionRoomMessages = new Map();
    this.companionRoomActions = new Map();
    this.companionActivities = new Map();
    this.companionActivityActions = new Map();
    this.companionActivityMessages = new Map();
    this.companionJournalEntries = new Map();
    this.companionJournalSources = new Map();
    this.companionJobs = new Map();
    this.companionPlans = new Map();
    this.companionPlanSteps = new Map();
    this.artifactCards = new Map();
    this.actionRequests = new Map();
    // A4 抑制原因遥测（键 `${action}|${reason}` → 累计次数）：不进 snapshot/
    // flush——PG 路径由发布事务直接 upsert 计数表，装载时从表回填。
    this.followupSuppressionCounters = new Map();
    // 账户注销清理的硬删除登记（PG flush 据此发 DELETE；内存模式忽略）。
    // 不能给 syncRows 配全局 remove 回调——部分加载表（提取任务只载在途、
    // 跟进任务只载在途）会把 DB 里的终态行误删。
    this.pendingHardDeletes = {
      lifeEvents: new Set(), lifeEventExtractionJobs: new Set(), messageMemoryRefs: new Set(),
      followupGrants: new Set(), followupJobs: new Set(), proactiveDailySlots: new Set(),
      companionPlans: new Set(), companionPlanSteps: new Set(), artifactCards: new Set(), actionRequests: new Set()
    };
    this.mediaJobs = new Map();
    this.mediaAssets = new Map();
    this.callSessions = new Map();
    this.callTurns = new Map();
    this.entitlementLedgers = new Map();
    this.subscriptions = new Map();
    this.subscriptionOrders = new Map();
    this.paymentEvents = new Map();
    this.paymentEventQuarantines = new Map();
    this.paymentTransactionOwners = new Map();
    this.dailyChatUsage = new Map();
    this.operationMetrics = new Map();
    this.deletionJobs = new Map();
    this.deletionTargets = new Map();
    this.complaints = new Map();
    this.proactiveEvents = new Map();
    this.proactiveMessages = new Map();
    this.worldStates = new Map();
    this.worldStateEvents = new Map();
    this.userPreferences = new Map();
    this.messageFeedback = new Map();
    this.trialFeedback = new Map();
    this.notifications = new Map();
    this.ocImports = new Map();
    this.contentRightsReviews = new Map();
    this.contentRightsAppeals = new Map();
    this.reviewerAccounts = new Map();
    this.reviewerSessions = new Map();
    this.dualApprovalRequests = new Map();
    this.opsAuditEvents = new Map();
    this.contentRightsDecisions = new Map();
    this.ageReviewDecisions = new Map();
    this.idempotency = new Map();
    this.sequence = 0;
  }

  next(prefix) {
    this.sequence += 1;
    return `${prefix}_${String(this.sequence).padStart(6, '0')}`;
  }

  account(accountId) { return this.accounts.get(accountId); }

  noticeFor(accountId) {
    const account = this.account(accountId);
    return account.required_notice;
  }

  activeCharacter(accountId) {
    return [...this.characters.values()].find((item) => item.account_id === accountId && item.status === 'ACTIVE');
  }

  idempotencyKey(accountId, method, pathname, key) {
    return `${accountId}:${method}:${pathname}:${key}`;
  }
}

function account(accountId) {
  return {
    account_id: accountId,
    account_status: 'OPEN',
    age_status: 'AGE_UNVERIFIED',
    age_reason_codes: [],
    declared_date_of_birth: null,
    age_review_requested_at: null,
    raw_interaction_retention_days: 90,
    user_pause_state: 'ACTIVE',
    safety_mode: 'R0_NORMAL',
    service_mode: 'FULL',
    revocation_epoch: 0,
    emergency_contact: null,
    interaction_activity: { first_heartbeat_at: null, last_heartbeat_at: null, last_reminder_at: null },
    proactive_preferences: { enabled: true, quiet_start_hour: 23, quiet_end_hour: 8, timezone_offset_minutes: 0 },
    required_notice: {
      notice_id: `ntc_${accountId}`,
      type: 'AI_IDENTITY_FIRST_SESSION',
      notice_version: 'ai_identity_m1.0',
      state: 'DUE',
      displayed_at: null
    }
  };
}

module.exports = { DevelopmentStore };

