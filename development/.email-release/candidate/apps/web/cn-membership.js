// Only sell the month for which this screen has reviewed disclosures.
function mayPay(m, ua) {
  const p = m.plan;
  return m.tier === 'FREE' && m.trial_eligible === false && m.payment_enabled === true &&
    m.can_purchase === true && m.order?.state !== 'EXPIRED' && !inApp(ua) && p?.sku === 'CN_MONTH_30' &&
    p.disclosure_version === 'cn-month-v1' && p.auto_renew === false &&
    p.price_fen === 1990 && p.currency === 'CNY' && p.days === 30 && validTerms(m.terms);
}

const safe=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const validEmail=s=>typeof s==='string' && /^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(s);
function validTerms(t) {
  return t?.version==='cn-month-terms-v1' && /^[a-f0-9]{64}$/.test(t.revision) && validEmail(t.support) &&
    ['operator','service','quota','refund','dispute','privacy'].every(k=>typeof t[k]==='string' && t[k].trim());
}
const formatted=value=>Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('zh-CN',
  {timeZone:'Asia/Shanghai',hourCycle:'h23'}):'时间待核实';
function agreement(t) {
  if(!validTerms(t))return '<p>协议暂不可用，请稍后刷新。</p>';
  return '<p>经营者 · '+safe(t.operator)+'<br>客服 · '+safe(t.support)+'</p>'+
    [['服务与有效期','service'],['权益与限制','quota'],['退款与售后','refund'],['履约与争议','dispute'],['支付隐私说明','privacy']]
      .map(([title,k])=>'<h3>'+title+'</h3><p>'+safe(t[k])+'</p>').join('')+'<small>'+safe(t.version)+'</small>';
}
export function membershipPanel(action,m,history,page=0) {
  const title=text=>'<h2 id="cm-rules">'+text+'</h2>';
  if(action==='membership-info')return rules(m);
  if(action==='membership-terms')return title('会员协议与退款规则')+agreement(m.terms);
  if(action==='membership-help'){
    const email=m.terms?.support;
    return title('联系客服')+'<h3>付款、退款或权益问题</h3><p>如已付款，请先刷新权益，不要重复支付。申请退款请提供订单号和问题说明，由人工核查。请勿发送密码、验证码或私聊内容。</p>'+
      (validEmail(email)?'<p class="cm-mail"><a href="mailto:'+safe(email)+'">'+safe(email)+'</a></p>':'')+
      '<button type="button" class="cm-link" data-action="membership-complaint">站内服务投诉</button>'+
      '<button type="button" class="cm-link" data-action="membership-terms">会员协议与退款规则</button>';
  }
  const status={PAID:'已支付',REFUNDED:'已退款',CLOSED:'已关闭',EXPIRED:'已过期，待核对',PENDING_PAYMENT:'待确认'};
  const nav=(to,name)=>'<button type="button" class="cm-link" data-action="membership-orders" data-page="'+to+'">'+name+'</button>';
  const head=title('购买记录')+'<p>支付宝月卡 · 北京时间</p>';
  if(!history)return head+'<p role="status">正在读取订单…</p>';
  if(history.failed)return head+'<p role="alert">暂时无法读取订单</p>'+nav(page,'重新加载');
  return head+(history.orders.map(o=>'<article class="cm-order">'+row('<strong>¥'+
    (o.amount_fen/100).toFixed(2)+'</strong>','<b>'+safe(status[o.state]||'待核对')+'</b>')+
    '<small>'+formatted(o.created_at)+'</small><p>订单号</p><code>'+safe(o.order_id)+'</code>'+
    (o.terms?'<details><summary>购买时的协议</summary><small>确认于 '+formatted(o.accepted_at)+'</small>'+agreement(o.terms)+'</details>':'')+
    '</article>').join('')||'<p class="cm-empty">暂无购买记录</p>')+
    row(page>0?nav(page-1,'上一页'):'',history.more?nav(page+1,'下一页'):'')+
    '<button type="button" class="cm-link" data-action="membership-help">退款与客服</button>';
}

// The standalone Huawei phone browser can also identify its OpenHarmony ArkWeb engine.
const inApp = ua => /;\s*wv\b|WebView|MicroMessenger/i.test(ua) ||
  /ArkWeb|Harmony/i.test(ua) && (!/\bAndroid\b/i.test(ua) || !/\bHuaweiBrowser\//i.test(ua) ||
    /ArkWeb|OpenHarmony/i.test(ua) && !(/OpenHarmony/i.test(ua) && /ArkWeb\//i.test(ua) && /Mobile/i.test(ua)));
// The card uses the same reviewed public portrait as the profile, never an order field.
const drawings = {
 help:'<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4.7 2.5c-1.5 1-1.7 1-1.7 2.5M12 17h.01"/>',
 message:'<path d="M4.5 16.7A8 8 0 0 1 2.7 12c0-5 4.1-8.7 9.3-8.7s9.3 3.7 9.3 8.7-4.1 8.5-9.3 8.5a10 10 0 0 1-4.1-.9l-4.6 1.1Z"/><path d="M8 11.8h.1m3.8 0h.1m3.8 0h.1" stroke-width="2.3"/>',
 call:'<path d="M6 3H4.8a2 2 0 0 0-2 2.3c.6 8.5 7.4 15.2 15.9 15.9a2 2 0 0 0 2.3-2V17a1.7 1.7 0 0 0-1.2-1.7l-3.3-1.1a1.7 1.7 0 0 0-1.9.5L13 16a13 13 0 0 1-5-5l1.4-1.5a1.7 1.7 0 0 0 .5-1.9L8.6 4.3A1.9 1.9 0 0 0 6.8 3Z"/><path d="M14 3a8 8 0 0 1 7 7m-7-3a4 4 0 0 1 3 3"/>',
 image:'<rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8.5" cy="8.5" r="1.75"/><path d="m3.5 18 4-4a2 2 0 0 1 3 0l1.8 2m-1-1.2L15 11a2 2 0 0 1 3 0l3 3"/>',
 read:'<path d="M3 10v4m4.5-8v12M12 3v18m4.5-14v10M21 9v6"/>',
 sofa:'<path d="M5 10V8a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2M5 18v2m14-2v2M4.5 10a2.5 2.5 0 0 0-2.5 2.5v2A3.5 3.5 0 0 0 5.5 18h13a3.5 3.5 0 0 0 3.5-3.5v-2a2.5 2.5 0 0 0-5 0V14H7v-1.5A2.5 2.5 0 0 0 4.5 10Z"/>',
 story:'<path d="M3 10h18v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 18V10Zm0 0L2 6a1 1 0 0 1 .8-1.1L19 1.5a1 1 0 0 1 1.1.8L21 6Zm3-5.5L10 8m2-5 4 4"/>',
 user:'<circle cx="11" cy="7.5" r="4"/><path d="M3 21v-1.5a6 6 0 0 1 6-5.5h4a6 6 0 0 1 6 5.5V21M18 4a4 4 0 0 1 0 7m1 3a5 5 0 0 1 3 4"/>',
 sparkle:'<path d="M10 4c1 7 2 8 8 9-6 1-7 2-8 9-1-7-2-8-8-9 6-1 7-2 8-9Zm8-2v6m-3-3h6"/>',
 check:'<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
 refresh:'<path d="M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5"/>',
};
const icon = name => '<svg class="cm-icon" viewBox="0 0 24 24" aria-hidden="true">'+drawings[name]+'</svg>';
const labels = {
  text:['message','对话','轮'], image:['image','图片','次'], reading:['read','朗读','次'],
  voice_seconds:['call','实时通话','分钟'], room:['sofa','小客厅回复','次'], story:['story','剧场开局','局'],
  roles:['user','活跃角色','个']
};
const label = (key, name=labels[key][1]) => '<span class="cm-label">'+icon(labels[key][0])+name+'</span>';
const row = (left,right) => '<div class="cm-row">'+left+right+'</div>';
const block = body => '<section class="cm-block">'+body+'</section>';
const heading = (title,hint) => '<div class="cm-heading"><h2>'+title+'</h2><small>'+hint+'</small></div>';
const shared = '私聊、图片、剧场和小客厅共用对话额度。每日 32 万输入 token 可能先用完。';
const afterEnd = '到期转免费，保留角色和记忆。';

function benefits() {
  const benefit=(key,n,title,note)=>{
    const value='<span class="cm-value"><b>'+n+'</b> '+labels[key][2]+'</span>';
    return note?block(label(key,title)+value+'<small>'+note+'</small>'):row(label(key,title),value);
  };
  return heading('会员权益','每期 30 天')+'<div class="cm-pair">'+
    benefit('text',100,'每日对话','每天零点更新')+benefit('voice_seconds',20,'每期通话','单次最多 15 分钟')+'</div>'+
    block(benefit('image',5,'每日图片')+benefit('reading',20,'每日朗读')+benefit('room',90,'每期小客厅回复')+
      benefit('story',20,'每期剧场开局')+benefit('roles',3))+
    '<p class="cm-note">'+shared+afterEnd+'</p>';
}

function quota(m,key) {
  const q=m.usage?.[key];
  return Number.isSafeInteger(q?.used) && q.used>=0 && Number.isSafeInteger(q.limit) && q.limit>0 ? q : null;
}
function duration(s) {
  if(s%60===0)return s/60+' 分钟';
  return (s>=60?Math.floor(s/60)+' 分 ':'')+s%60+' 秒';
}
const ratio=q=>Math.min(100,100*q.used/q.limit);
const fraction=q=>'<span><b>'+q.used+'</b> / '+q.limit+'</span>';
function usageRow(m,key,bar=false) {
  const q=quota(m,key);
  const value=!q?'暂不可用':key==='voice_seconds'
    ? '<b>'+(q.used?duration(q.used):'0')+'</b> / '+duration(q.limit)
    : (m.tier==='FREE'?'<span>'+q.used+' / '+q.limit+'</span>':fraction(q))+' '+labels[key][2];
  const line=row(label(key),'<span class="cm-count">'+value+'</span>');
  if(!bar||!q)return line;
  return '<div>'+line+'<progress aria-label="'+labels[key][1]+'已用" value="'+ratio(q)+'" max="100"></progress></div>';
}
function usage(m) {
  const text=quota(m,'text');
  const dial=text?'<div class="cm-dial"><svg viewBox="0 0 112 112" aria-hidden="true"><circle cx="56" cy="56" r="50"/>'+
    '<circle cx="56" cy="56" r="50" pathLength="100" stroke-dasharray="'+ratio(text)+' 100"/></svg>'+
    '<span role="img" aria-label="对话已用 '+text.used+' 轮，共 '+text.limit+' 轮"><b>'+text.used+'</b><span> / '+text.limit+'</span></span></div>':
    '<small>对话用量暂不可用</small>';
  return heading('今日用量','已用 / 额度 · 北京时间零点更新')+
    '<div class="cm-daily cm-block">'+dial+'<div>'+usageRow(m,'image',true)+usageRow(m,'reading',true)+'</div></div>'+
    heading('本期用量','30 天内累计')+block(['voice_seconds','room','story'].map(key=>usageRow(m,key)).join(''));
}
function rules(m) {
  const voice=quota(m,'voice_seconds');
  return '<h2 id="cm-rules">权益说明</h2><h3>有效期</h3><p>月卡 19.90 元，确认到账起连续 30 天，不自动续费。'+
    afterEnd+'原有记录的保存规则不变。</p><h3>每天可用</h3><p>对话 100 轮、图片 5 次、朗读 20 次。按北京时间零点更新，开通后当天已用次数仍会计入。</p><p>'+
    shared+'</p><h3>每期可用</h3><p>实时通话 20 分钟，每次最多 15 分钟，按实际用量计秒。免费版仅可体验一次，最长 2 分钟。</p>'+
    (m.tier==='MEMBER'&&voice?row('本期通话（秒）',fraction(voice)):'')+
    '<p>小客厅 90 次回复，按角色分别计数。剧场 20 局，重演和新分支也算开局。可同时保留 3 个活跃角色。</p>';
}

export function membershipView(m,{ua,confirming,busy,night,back='',photo=''}={}) {
  const button=(action,text,style='primary')=>'<button type="button" class="btn btn-'+style+'" data-action="'+
    action+'"'+(busy||action==='membership-pay'?' disabled':'')+'>'+text+'</button>';
  const plain=(action,text)=>'<button type="button" class="cm-link" data-action="'+action+'"'+(busy?' disabled':'')+'>'+text+'</button>';
  const end=Date.parse(m.period_end);
  let expiry='<small>到期时间暂不可用</small>';
  if(Number.isFinite(end)){
    const formatter=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hourCycle:'h23',
      year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
    const parts=Object.fromEntries(formatter.formatToParts(end).map(({type,value})=>[type,value]));
    expiry='<div class="cm-date">'+[parts.year,parts.month,parts.day].join('.')+'<small>到期</small></div>'+
      '<small>'+[parts.hour,parts.minute,parts.second].join(':')+'（北京时间）</small>';
  }
  const member=m.tier==='MEMBER', free=m.tier==='FREE';
  const status=m.order?.state, pending=status==='PENDING_PAYMENT', expired=status==='EXPIRED';
  const can=mayPay(m,ua), review=confirming && can;
  const price=can?'¥'+(m.plan.price_fen/100).toFixed(2):'';
  const result={EXPIRED:'订单已过期，刷新确认后再购。',REFUNDED:'已退款',CLOSED:'订单已关闭'}[status];
  const showPlan=member||can;
  const card='<section class="cm-card">'+photo+'<div class="cm-name">'+(member?'栖语月卡<span>'+icon('check')+'生效中</span>':
    icon('sparkle')+'栖语月卡'+(review?'<span>确认购买</span>':''))+'</div>'+
    (member?expiry:'<div class="cm-price"><b><small>¥</small>'+price.slice(1)+'</b> / 30 天</div>'+
      '<small>支付确认后生效，不自动续费。</small>')+'</section>';
  let content='', actions='';
  if(member){
    content=card+usage(m)+'<p class="cm-end">不自动续费，到期后可重新购买。</p>';
  }else if(review){
    content=card+benefits();
    actions='<div class="cm-consent"><label><input id="cm-agree" type="checkbox"'+(busy?' disabled':'')+'>我已阅读并同意</label>'+
      plain('membership-terms','会员协议与退款规则')+'</div>'+button('membership-cancel','取消','line')+
      button('membership-pay',busy?'正在准备支付…':'前往支付宝 <b>'+price+'</b>');
  }else if(free){
    const message=m.trial_eligible?button('start-trial','开启 7 天免费体验'):
      pending?'<p role="status">付款待确认，请刷新，勿重复支付。</p>':
      result?'<p>'+result+'</p>':!can?'<p>'+(m.sale_limit_reached?'今日可售额度不足，请明天再试。':
        m.payment_enabled && inApp(ua)?'请用系统浏览器购买。':'暂未开放购买。')+'</p>':'';
    content=(message?block(message):'')+(can?card+benefits():'')+
      (m.usage?heading('免费用户','已用 / 额度')+block(Object.keys(labels).filter(k=>k!=='roles'&&quota(m,k)).map(k=>usageRow(m,k)).join('')):'');
    if(can)actions=button('membership-review',pending?'继续支付':'开通会员');
  }else{
    content=block(m.tier==='TRIAL'?'<h2>现有权益已保留</h2>'+expiry+'<p>到期不自动扣费。</p>':
      '<h2>封测权益保留</h2><p>无需付费。</p>');
  }
  const refresh=!review&&(member||free)?plain('membership-refresh',icon('refresh')+(pending||expired?'刷新支付结果':'刷新权益')):'';
  return '<section class="screen qiyu-prototype apricot-settings cm '+(night?'night':'paper')+'">'+
    '<header class="editor-header">'+back+plain('membership-orders','购买记录')+plain('membership-help','联系客服')+
      (showPlan?plain('membership-info',icon('help')+'权益说明'):'')+'</header>'+
    '<div class="cm-title"><h1 id="app-title">栖语会员</h1>'+refresh+'</div>'+
    '<div class="settings-content">'+(m.query_failed?block('<p role="alert">暂时无法核实支付，请稍后刷新或联系客服，勿重复支付。</p>'):'')+
    content+'</div>'+(actions?'<div class="cm-actions">'+actions+'</div>':'')+
    '<div class="cm-overlay" hidden><section role="dialog" aria-modal="true" aria-labelledby="cm-rules">'+
      '<div class="cm-panel">'+(showPlan?rules(m):'')+'</div>'+button('membership-close','知道了')+'</section></div></section>';
}

export async function membershipCheckout(api,m,{ua,key,confirming,agreed}) {
  if (!confirming || agreed!==true || !mayPay(m,ua)) throw Error('请刷新权益');
  const mobile = /Android|Mobile|iPhone|iPad/i.test(ua);
  const {sku,disclosure_version} = m.plan;
  const {order,checkout_url} = await api('/cn-membership/checkout',{
    method:'POST', idempotent:key, body:{sku,disclosure_version,mobile,accepted_terms:m.terms.revision}
  });
  const u = new URL(checkout_url);
  const q = u.searchParams;
  // Cross-check the signed business fields against the order shown to this user.
  const biz = JSON.parse(q.get('biz_content'));
  if (!order?.order_id || order.state !== 'PENDING_PAYMENT' ||
    (m.order?.state === 'PENDING_PAYMENT' && m.order.order_id !== order.order_id) ||
    u.origin !== 'https://openapi.alipay.com' || u.username || u.password || u.pathname !== '/gateway.do' ||
    u.hash || new Set(q.keys()).size !== [...q.keys()].length ||
    biz?.out_trade_no !== order.order_id || biz.total_amount !== '19.90' || biz.subject !== '栖语会员 30 天' ||
    biz.product_code !== (mobile?'QUICK_WAP_WAY':'FAST_INSTANT_TRADE_PAY') ||
    q.get('method') !== 'alipay.trade.'+(mobile?'wap':'page')+'.pay' ||
    q.get('sign_type') !== 'RSA2' || !q.get('sign')) throw Error('支付信息无效');
  return u.href;
}
