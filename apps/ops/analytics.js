'use strict';

const files = document.querySelector('#report-files');
const windowSelect = document.querySelector('#report-window');
const windowLabel = document.querySelector('#report-selection');
const status = document.querySelector('#report-status');
const view = document.querySelector('#report-view');
const buttons = [...document.querySelectorAll('[data-mode]')];
const snapshots = [];
let mode = 'closed-trial';
let importVersion = 0;

const formatDate = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai'
});
const formatCount = new Intl.NumberFormat('zh-CN');
const formatRatio = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
const formatAmount = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function count(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function number(value) {
  const parsed = count(value);
  return parsed === null ? '—' : formatCount.format(parsed);
}

function ratio(value, total, formatValue = number) {
  const numerator = count(value);
  const denominator = count(total);
  if (numerator === null || denominator === null || numerator > denominator) return '数据待核对';
  if (!denominator) return '无成熟样本（0 / 0）';
  return `${formatRatio.format(numerator / denominator)}（${formatValue(numerator)} / ${formatValue(denominator)}）`;
}

function pending(all, mature) {
  const total = count(all);
  const eligible = count(mature);
  return total === null || eligible === null || total < eligible ? '待核对' : number(total - eligible);
}

function pendingRenewal(all, unknown, mature) {
  const total = count(all);
  const unavailable = count(unknown);
  return total === null || unavailable === null ? '待核对' : pending(total - unavailable, mature);
}

function table(title, headers, rows, details) {
  const section = node('section', undefined, 'analytics-panel');
  section.append(node('h2', title));
  if (details) section.append(node('p', details, 'analytics-note'));
  if (!rows.length) {
    section.append(node('p', '当前窗口无记录。', 'analytics-note'));
    return section;
  }
  const scroll = node('div', undefined, 'analytics-table');
  const result = node('table');
  result.setAttribute('aria-label', title);
  const headRow = result.createTHead().insertRow();
  for (const header of headers) {
    const cell = node('th', header);
    cell.scope = 'col';
    headRow.append(cell);
  }
  const body = result.createTBody();
  for (const row of rows) {
    const line = body.insertRow();
    for (const value of row) line.append(node('td', value));
  }
  scroll.append(result);
  section.append(scroll);
  return section;
}

function first(reports, name) { return reports[name][0] ?? {}; }

function experience(reports) {
  const access = first(reports, 'access');
  const chat = first(reports, 'first_chat');
  const returned = first(reports, 'text_return');
  const behavior = first(reports, 'behavior');
  const base = chat.mature_accounts;
  view.append(
    table('24 小时首聊', ['阶段', '账户数', '占成熟队列'], [
      ['首次获得封测权限', number(access.access_activated_accounts), '—'],
      ['待满 24 小时', pending(chat.access_activated_accounts, base), '—'],
      ['覆盖期内已满 24 小时', number(base), '—'],
      ['角色就绪', number(chat.character_ready_accounts), ratio(chat.character_ready_accounts, base)],
      ['完成首个有效文本轮', number(chat.first_chat_activated_accounts), ratio(chat.first_chat_activated_accounts, base)],
      ['同会话达到六个有效轮', number(chat.six_turn_conversation_accounts), ratio(chat.six_turn_conversation_accounts, base)],
      ...(Object.hasOwn(chat, 'median_seconds_to_first_text_reply') ? [
        ['获得权限至首轮的中位时间', count(chat.median_seconds_to_first_text_reply) === null ? '—' : number(chat.median_seconds_to_first_text_reply) + ' 秒', '—']
      ] : [])
    ], '首聊比例以采集覆盖期内、已获得访问权满 24 小时的账户为分母。'),
    table('文本回访', ['首聊后', '回访账户 / 成熟队列', '观察中'], [
      ['第 7 天', ratio(returned.day7_text_return_accounts, returned.mature_day7_accounts),
        pending(returned.first_text_chat_accounts, returned.mature_day7_accounts)],
      ['第 29–35 天', ratio(returned.days29_to35_text_return_accounts, returned.mature_days29_to35_accounts),
        pending(returned.first_text_chat_accounts, returned.mature_days29_to35_accounts)]
    ], '至少完成一个有效文本轮。正式 D30 连续性实验另行统计。'),
    table('自愿开启统计的浏览行为', ['动作', '账户数'], [
      ['浏览回忆时间线', number(behavior.timeline_view_accounts)],
      ['浏览试用权益页', number(behavior.access_info_view_accounts)],
      ['浏览后当日与同角色完成至少两轮文本对话', number(behavior.relationship_followthrough_accounts)],
      ...(Object.hasOwn(behavior, 'timeline_process_accounts') ? [
        ['确认或修订关系资产', number(behavior.timeline_process_accounts)],
        ['处理后当日与同角色完成至少两轮文本对话', number(behavior.processing_followthrough_accounts)]
      ] : []),
      ...(Object.hasOwn(behavior, 'relationship_any_followthrough_accounts') ? [
        ['浏览后当日与同角色完成至少两轮（含语音）', number(behavior.relationship_any_followthrough_accounts)],
        ['处理后当日与同角色完成至少两轮（含语音）', number(behavior.processing_any_followthrough_accounts)]
      ] : [])
    ]),
    table('用户报告的质量问题', ['类型', '严重度', '提交量', '反馈账户'], reports.quality_feedback.map(row => [
      ({ OOC: '角色出戏', MEMORY_ERROR: '记忆错误' })[row.type] ?? '未知',
      ({ LOW: '低', MEDIUM: '中', HIGH: '高' })[row.severity] ?? '未知', number(row.submissions), number(row.reporting_accounts)
    ]), '仅统计用户提交，未接入人工复核，不代表已确认的问题数。')
  );
  if (reports.core_activation) {
    const core = first(reports, 'core_activation');
    view.append(table('24 小时核心互动', ['阶段', '占成熟队列'], [
      ['首个有效轮（含语音）', ratio(core.first_effective_any_accounts, core.mature_accounts)],
      ['单会话满六个有效轮', ratio(core.six_turn_session_accounts, core.mature_accounts)],
      ['同日关系动作后继续两轮', ratio(core.relationship_two_turn_accounts, core.mature_accounts)],
      ['达到任一核心互动条件', ratio(core.core_interaction_accounts, core.mature_accounts)]
    ], '同一账户达到两项条件只计一次。关系动作只覆盖自愿参与统计的用户。'));
  }
  if (reports.voice_turns) {
    const voice = first(reports, 'voice_turns');
    view.append(table('24 小时语音对话', ['指标', '数量'], [
      ['完成有效语音轮的账户', ratio(voice.first_voice_chat_accounts, voice.mature_accounts)],
      ['普通通话账户', number(voice.ordinary_call_accounts)],
      ['实时语音账户', number(voice.native_realtime_accounts)],
      ['有效语音轮', number(voice.effective_voice_turns)]
    ], '两种语音入口的账户可能重叠。'));
  }
  if (reports.behavior_delivery) {
    const entries = { home: '此刻', chat: '陪伴', profile: '我的', data: '数据与隐私', assets: '回忆', subscription: '试用权益', other: '其他' };
    view.append(table('浏览事件到达情况', ['事件', '入口', '版本', '事件数', '账户数', '缺少元数据', '客户端时钟异常', '晚到'], reports.behavior_delivery.map(row => [
      row.event_type === 'relationship_action' ? '回忆浏览' : row.event_type === 'access_info_viewed' ? '试用权益浏览' : '未知',
      entries[row.entry_surface] ?? '未记录', typeof row.client_build === 'string' ? row.client_build : '未记录',
      number(row.received_events), number(row.accounts), number(row.missing_metadata_events), number(row.unusable_client_clock_events), number(row.delayed_events)
    ]), '晚到按客户端标记至服务端接收超过 5 秒估算，可能受时钟偏差影响。同一账户可出现在多个入口。'));
  }
}

function quoted(row) {
  const amount = count(row.quoted_amount_fen);
  return amount === null || row.currency !== 'CNY' ? '—' : formatAmount.format(amount / 100);
}

function planName(sku) {
  if (sku === 'qiyu_public_monthly_v1') return '月订阅';
  if (sku === 'qiyu_public_quarterly_v1') return '季度订阅';
  return typeof sku === 'string' && sku.length <= 100 ? sku : '未知报价';
}

function subscription(reports) {
  const trial = first(reports, 'trial_conversion');
  view.append(
    table('模拟报价漏斗', ['方案', '报价', '周期', '观察中', '已成熟曝光', '点击', '结账', '模拟首付'], reports.offers.map(row => [
      planName(row.sku), quoted(row), ({ MONTH: '月', QUARTER: '季' })[row.billing_cycle] ?? '—',
      pending(row.eligible_exposed_accounts, row.mature_exposed_accounts), number(row.mature_exposed_accounts),
      number(row.clicked_accounts), number(row.checkout_accounts), ratio(row.simulated_first_paid_accounts, row.mature_exposed_accounts)
    ]), '开发模拟渠道。每个报价独立计算 168 小时首付窗口。'),
    table('支付与权益核对', ['方案', '报价', '订单', '模拟首付', '已发权', '首付缺发权', '首付无曝光', '失败未首付', '退款订单'], reports.payments.map(row => [
      planName(row.sku), quoted(row), number(row.checkout_orders), number(row.simulated_first_paid_orders), number(row.first_payment_grant_orders),
      number(row.first_paid_without_grant_orders), number(row.simulated_first_paid_without_exposure_orders),
      number(row.failed_without_first_payment_orders), number(row.refunded_first_paid_orders)
    ]), '退款列展示发生过退款的订单数。'),
    ...(reports.payments.some(row => Object.hasOwn(row, 'known_simulated_refund_fen')) ? [
      table('模拟退款对账', ['方案', '退款订单 / 模拟首付', '模拟收款总额', '已知退款金额', '金额缺失订单', '退款金额占比'], reports.payments.map(row => [
        planName(row.sku), ratio(row.refunded_first_paid_orders, row.simulated_first_paid_orders),
        quoted({ ...row, quoted_amount_fen: row.simulated_gross_fen }),
        quoted({ ...row, quoted_amount_fen: row.known_simulated_refund_fen }),
        number(row.refunded_orders_missing_amount),
        count(row.refunded_orders_missing_amount) === 0
          ? ratio(row.known_simulated_refund_fen, row.simulated_gross_fen, fen => formatAmount.format(fen / 100))
          : '退款金额不完整'
      ]), '收款总额按已验签的模拟首付订单报价计算。')
    ] : []),
    table('体验与首次续费', ['口径', '转化 / 成熟队列', '观察中', '无法确认到期', '已记录关闭续费'], [
      ['限时体验 → 模拟首付', ratio(trial.simulated_first_paid_accounts, trial.mature_trial_accounts),
        pending(trial.eligible_trial_accounts, trial.mature_trial_accounts), '—', '—'],
      ...reports.first_renewal.map(row => [
        `${planName(row.sku)} · 下单时${row.auto_renew_at_checkout ? '选了续费' : '未选续费'}`,
        ratio(row.simulated_first_renewed_accounts, row.mature_first_renewal_accounts),
        pendingRenewal(row.first_paid_accounts, row.unknown_first_due_accounts, row.mature_first_renewal_accounts),
        number(row.unknown_first_due_accounts), number(row.recorded_renewal_cancellation_accounts)
      ])
    ], '关闭续费仅统计采集开启后已记录的模拟订阅，不代表当期权益到期。')
  );
}

const reportKeys = {
  'closed-trial': ['access', 'first_chat', 'text_return', 'behavior', 'quality_feedback'],
  'development-simulated': ['offers', 'payments', 'trial_conversion', 'first_renewal']
};

function parseSnapshot(value) {
  const validRows = rows => Array.isArray(rows) && rows.every(row => row && typeof row === 'object' && !Array.isArray(row));
  if (!value || !Object.hasOwn(reportKeys, value.mode) || value.real_subscription_conversion?.status !== 'NOT_APPLICABLE' ||
      !['from', 'to', 'as_of'].every(key => typeof value[key] === 'string' && Number.isFinite(Date.parse(value[key]))) ||
      !(Date.parse(value.from) < Date.parse(value.to) && Date.parse(value.to) <= Date.parse(value.as_of)) ||
      !reportKeys[value.mode].every(key => validRows(value.reports?.[key])) ||
      (value.mode === 'development-simulated' && value.offer_cohort_version !== undefined && value.offer_cohort_version !== 2) ||
      (value.reports.behavior_delivery !== undefined && !validRows(value.reports.behavior_delivery)) ||
      (value.reports.voice_turns !== undefined && !validRows(value.reports.voice_turns)) ||
      (value.reports.core_activation !== undefined && !validRows(value.reports.core_activation))) {
    throw new TypeError('文件格式与栖语只读报表不匹配。');
  }
  return value;
}

function renderSelected() {
  view.replaceChildren();
  const selection = snapshots[Number(windowSelect.value)];
  if (!selection || windowSelect.value === '') {
    status.textContent = mode === 'closed-trial' ? '尚无封测报表。' : '真实订阅转化 · 不适用。尚无模拟订阅报表。';
    return;
  }
  status.textContent = `观察截止 ${formatDate.format(new Date(selection.as_of))}（上海时间） · 真实订阅转化：不适用`;
  if (mode === 'closed-trial') experience(selection.reports);
  else {
    if (selection.offer_cohort_version === undefined) status.textContent += ' · 旧版曝光口径';
    subscription(selection.reports);
  }
}

function showMode(next) {
  mode = next;
  for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  const options = snapshots.flatMap((snapshot, index) => {
    if (snapshot.mode !== mode) return [];
    const label = `${formatDate.format(new Date(snapshot.from))} 至 ${formatDate.format(new Date(snapshot.to))}（截止 ${formatDate.format(new Date(snapshot.as_of))}）`;
    return [new Option(label, String(index))];
  });
  windowSelect.replaceChildren(...options);
  windowLabel.hidden = !options.length;
  renderSelected();
}

for (const button of buttons) button.addEventListener('click', () => showMode(button.dataset.mode));
windowSelect.addEventListener('change', renderSelected);
files.addEventListener('change', async () => {
  const version = ++importVersion;
  const selected = [...files.files];
  try {
    if (selected.length > 30) throw new TypeError('每次最多导入 30 个统计窗口。');
    const imported = await Promise.all(selected.map(async file => {
      if (file.size > 2_000_000) throw new TypeError('单个报表不得大于 2 MB。');
      return parseSnapshot(JSON.parse(await file.text()));
    }));
    if (version !== importVersion || !imported.length) return;
    const offerVersions = new Set(imported.filter(snapshot => snapshot.mode === 'development-simulated')
      .map(snapshot => snapshot.offer_cohort_version ?? 1));
    if (offerVersions.size > 1) {
      const previous = snapshots.length ? ' 当前保留上次成功导入的报表。' : '';
      status.textContent = `导入失败。新旧曝光口径不能混用，请按同一版本重算。${previous}`;
      return;
    }
    snapshots.splice(0, snapshots.length, ...imported.sort((left, right) => Date.parse(right.as_of) - Date.parse(left.as_of)));
    showMode(snapshots.some(snapshot => snapshot.mode === mode) ? mode : snapshots[0].mode);
  } catch {
    if (version === importVersion) {
      const previous = snapshots.length ? ' 当前保留上次成功导入的报表。' : '';
      status.textContent = `导入失败。请选择由报表命令生成的聚合 JSON，最多 30 份，每份不超过 2 MB。${previous}`;
    }
  }
});
