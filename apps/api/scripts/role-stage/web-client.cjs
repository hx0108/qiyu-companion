'use strict';
// The original candidate and the stage entry use the same encrypted session
// envelope. Only a local slot number and switching marker are stored separately.
const landing=`<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<link rel="icon" href="/favicon.svg"><title>栖语 · 角色体验</title>
<style>
*{box-sizing:border-box}
:root{color-scheme:light;--ink:#2b2420;--dim:#786a5f;--red:#aa4631;--line:#e7dfd7}
body{margin:0;min-height:100dvh;display:grid;place-items:center;color:var(--ink);background:radial-gradient(ellipse at left top,#eee4d5,transparent 62%),#f7f5f1;font:15px/1.55 "PingFang SC","Microsoft Yahei",sans-serif}
main{display:grid;grid-template-columns:43fr 57fr;width:min(94%,876px);margin:32px auto;background:#fffdf9;border:1px solid #fff;border-radius:33px;overflow:hidden;box-shadow:0 18px 65px #4b372712}
.hero{min-height:545px;display:flex;flex-direction:column;justify-content:space-between;padding:34px;color:white;background:linear-gradient(165deg,#12090659,transparent 46%,#1f110dae 94%),url('/assets/portraits/female-01.png') center 40%/cover}
.brand{font-size:24px;font-weight:650;letter-spacing:.08em}
h1,h2,p{margin:0}
h1{font-family:"Songti SC","SimSun",serif;font-size:41px;line-height:1.36;letter-spacing:.04em;font-weight:500;text-shadow:0 2px 10px #33180333}
h2{font-size:26px;line-height:1.4;margin:16px 0 4px}
.panel{padding:40px 42px;align-self:center}
.row,.field{display:flex;justify-content:space-between;align-items:center;gap:8px}
.kicker{font-size:13px;letter-spacing:.04em;color:var(--dim)}
#mode{color:#8e402c;background:#f5e8df;border-radius:24px;padding:4px 12px;font-size:13px}
label{font-size:14px;font-weight:600}
.note,.quota{font-size:13px;color:var(--dim);line-height:1.7}
button,select{font:inherit;cursor:pointer;color:inherit;border:0}
button:disabled{opacity:.55;cursor:default}
button:focus-visible,select:focus-visible{outline:3px solid #c57955;outline-offset:3px}
select{padding:0 14px;width:100%;background:#fff;border-radius:13px;border:1px solid #d9cdc3;height:49px}
.field{margin:24px 0 6px}
#fresh{font-size:13px;color:var(--red);background:none;padding:4px 0}
.scope{padding:13px 16px;background:#f5f0ea;border-radius:16px;margin:17px 0 20px}
#details{font-size:13px;line-height:1.7;margin-bottom:9px}
.quota{font-size:12px}
#funds{font-size:13px;font-weight:600}
#enter{height:52px;background:#af4632;color:#fff;border-radius:17px;width:100%;font-weight:600;letter-spacing:.07em}
#enter:hover:enabled{background:#903622}
#privacy{margin-top:12px;color:#88503b;font-size:12px;text-align:center}
[role=alert]:not(:empty){font-size:13px;color:#a12e21;margin:0 0 12px}
@media(max-width:730px){
 body{display:block;background:#fffdf9}
 main{width:100%;max-width:464px;display:block;border:0;margin:0 auto;border-radius:0;box-shadow:none}
 .hero{min-height:clamp(148px,25dvh,238px);padding:18px 22px 16px;background-position:center 39%;border-radius:0 0 28px 28px}
 .brand{font-size:20px}
 h1{font-size:25px}
 h1 br{display:none}
 h2{font-size:23px;margin-top:10px}
 .panel{padding:20px 22px max(24px,env(safe-area-inset-bottom))}
 .field{margin-top:14px}
 .scope{margin:14px 0}
}
</style></head>
<body><main>
<section class="hero"><div class="brand">栖语</div><h1>想遇见<br>怎样的人？</h1></section>
<section class="panel">
  <div class="row"><span class="kicker">角色创建 · 本机预发布</span><span id="mode">正在连接</span></div>
  <h2>选择体验账号</h2>
  <p class="note">各账号的角色与对话独立。切换账号后，仍可回来继续。</p>
  <form>
    <div class="field"><label for="slot">模拟邮箱登录</label><button type="button" id="fresh">选择未用账号</button></div>
    <select id="slot" name="slot" aria-label="体验账号"></select>
    <div class="scope" aria-live="polite"><p id="details">正在核对服务状态…</p>
      <p id="funds"></p><p class="quota" id="limit"></p>
    </div>
    <label id="consent" hidden><input type="checkbox" id="agree"> 我同意本次体验按上述方式处理内容</label>
    <p role="alert"></p>
    <button type="submit" id="enter" disabled>进入体验</button>
    <p id="privacy">请使用虚构信息。试听仅播放本地录音。</p>
  </form>
</section>
</main><script type="module" src="/__stage/entry.js"></script></body></html>`;

const landingClient=`import {saveEncryptedSession,clearEncryptedSession} from '/__stage/device-session.js';
const session='qiyu.email.session.v1', scope='qiyu.stage.scope', used='qiyu.stage.slots.kimi-v9';
const $=s=>document.querySelector(s), slot=$('#slot'), enter=$('#enter'), fresh=$('#fresh'), error=$('[role=alert]');
const visited=new Set((localStorage.getItem(used)||'').split(',').map(Number).filter(n=>n>=1&&n<=12));
const slots=Array.from({length:12},(_,i)=>i+1);
for(const n of slots){
  const option=document.createElement('option');
  option.value=n;
  option.textContent='体验账号 '+String(n).padStart(2,'0')+(n>=9?' · 联调专用':visited.has(n)?' · 本机用过':'');
  slot.appendChild(option);
}
const next=slots.find(n=>n<=8&&!visited.has(n));
const previous=Number((localStorage.getItem(scope)||'').split('/')[0]);
slot.value=String(location.search==='?new=1'&&next?next:slots.includes(previous)?previous:1);
fresh.disabled=!next;
fresh.onclick=()=>{slot.value=String(next);slot.focus()};
let ready=false,submitting=false,dialogue;
const agree=$('#agree');
agree.onchange=controls;
function controls(){
  enter.disabled=!ready||submitting||!!dialogue&&!agree.checked;
  enter.textContent=submitting?'正在登录…':'进入体验';
  slot.disabled=submitting;fresh.disabled=submitting||!next;
}
async function refresh(){
  if(submitting)return;
  try{
    const response=await fetch('/__stage/status',{cache:'no-store',signal:AbortSignal.timeout(7000)});
    if(!response.ok)throw Error();
    const status=await response.json();
    const mode={live:'真实 AI',test:'本地自检',offline:'服务离线'}[status.mode];
    if(!mode)throw Error();
    if(status.mode==='live'){
      if(status.dialogue!=='kimi-k3-v9')throw Error();
      dialogue=status.dialogue;
      for(const o of [...slot.options])if((Number(o.value)>8)!==!!status.smoke)o.remove();
      if(!slot.value)slot.selectedIndex=0;
      fresh.hidden=status.smoke;
      $('#consent').hidden=false;
    }
    ready=true;$('#mode').textContent=mode;
    const count=value=>Number.isSafeInteger(value)&&value>=0?value:'未提供';
    $('#funds').textContent='剩余上限 · 模型 '+count(status.remaining?.model)+' 次 · 审核 '+count(status.remaining?.moderation)+' 次';
    $('#limit').textContent=dialogue?'仅限本机新账号，不带入旧版聊天。费用与调用次数分别封顶。':'验收与体验共用额度，另有费用上限。';
    $('#details').textContent=(!status.available?'当前 AI 不可用。':'')+(
      status.mode==='live'?'试聊和正式聊天使用 Kimi K3，辅助创建使用 Qwen3.8-Flash。角色设定、你发送的文字和必要上下文通过阿里云百炼北京渠道处理，腾讯云审核文字。':
      status.mode==='test'?'当前使用本地测试回复。可体验完整流程，不代表真实 AI 效果。':
      '可查看已有内容。生成和回复需等待服务恢复。');
  }catch{
    ready=false;$('#mode').textContent='未连接';
    $('#details').textContent='无法读取服务状态，请确认本机预发布服务已启动后刷新。';
    $('#funds').textContent='';$('#limit').textContent='';
  }
  controls();
}
async function login(){
  const n=Number(slot.value);
  if(!slots.includes(n)||dialogue&&!agree.checked||!window.isSecureContext||!crypto.subtle||!window.indexedDB)throw Error();
  const response=await fetch('/__stage/session',{method:'POST',headers:{'Content-Type':'application/json','X-Qiyu-Stage':'web'},
    body:JSON.stringify({slot:n,dialogue}),cache:'no-store',signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw Error();
  const {access_token,refresh_token,expires_at}=await response.json();
  if(!access_token||!refresh_token||!(expires_at>Date.now()))throw Error();
  // Marker first, so stale tabs leave the previous account before the new envelope appears.
  const marker=n+'/'+crypto.randomUUID();
  localStorage.setItem(scope,marker);
  clearEncryptedSession(session);
  await saveEncryptedSession(session,{access_token,refresh_token,expires_at,selectedRole:null});
  visited.add(n);localStorage.setItem(used,[...visited].join(','));
  sessionStorage.setItem(scope,marker);
  location.replace('/api/email-pilot/app/');
}
$('form').onsubmit=async ev=>{
  ev.preventDefault();
  if(!ready||submitting)return;
  submitting=true;controls();error.textContent='';
  try{
    if(navigator.locks)await navigator.locks.request('qiyu-email-device-session',login);
    else await login();
  }catch{
    error.textContent='体验账号暂时无法登录，请重试或更换账号。';
    submitting=false;controls();
  }
};
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload()});
window.addEventListener('focus',refresh);
refresh();`;

const stageBar=`<aside id="stage-tools" aria-label="本机预发布">
  <span id="stage-account">预发布</span><span id="stage-mode" aria-live="polite"></span>
  <a href="/?new=1">切换账号</a>
</aside>`;
const stageCSS=`
#stage-tools{box-sizing:border-box;width:min(100%,402px);height:38px;display:flex;align-items:center;gap:9px;
  margin:0 auto;padding:0 14px;font:13px/1.3 "PingFang SC","Microsoft YaHei",sans-serif;color:#644638;background:#f5ede3}
#stage-tools a{color:#923920;font-weight:600;text-decoration:none;margin-left:auto;padding:8px 0}
#stage-tools a:focus-visible{outline:2px solid currentColor}
#stage-mode{font-size:12px}
body>.device-shell{height:min(874px,calc(100dvh - 38px));min-height:0;margin:0 auto}
body>.device-shell #app{height:100%;min-height:0}
@media(min-width:761px){#stage-tools{background:transparent}body>.device-shell{border-radius:28px}}
#stage-date-note{font:13px/1.45 "PingFang SC","Microsoft YaHei",sans-serif;color:#8a3f25;padding-top:10px}
`;
const stageClient=`(()=>{
 const marker='qiyu.stage.scope', current=localStorage.getItem(marker), tab=sessionStorage.getItem(marker);
 const slot=Number((current||'').split('/')[0]);
 function leave(){document.body.replaceChildren();location.replace('/api/email-pilot/')}
 if(!current||current!==tab||!Number.isInteger(slot)||slot<1||slot>12){leave();return}
 const account=document.querySelector('#stage-account'), status=document.querySelector('#stage-mode');
 account.textContent='体验账号 '+String(slot).padStart(2,'0');
 async function refresh(){
   try{
     const r=await fetch('/__stage/status',{cache:'no-store',signal:AbortSignal.timeout(7000)});
     if(!r.ok)throw Error();
     const data=await r.json();
     status.textContent=data.mode==='test'?'本地自检':data.mode==='live'&&data.available?'聊天 · Kimi K3':'AI 暂不可用';
   }catch{status.textContent='服务未连接'}
 }
 refresh();
 window.addEventListener('focus',refresh);
 window.addEventListener('storage',event=>{
   if(event.key===marker&&event.newValue!==current){
     event.stopImmediatePropagation();leave();
   }
 },true);
 window.addEventListener('pageshow',event=>{if(event.persisted||current!==localStorage.getItem(marker))leave()});
 // A supplied adult test date remains editable. Only the app's normal button submits it.
 function dateExample(){
   const input=document.querySelector('input[form="age-form"][name="birth_date"],#age-form [name="birth_date"]');
   if(!input||input.dataset.stageExample)return;
   input.dataset.stageExample='true';
   if(!input.value)input.value='1990-01-01';
   const note=document.createElement('p');note.id='stage-date-note';
   note.textContent='测试账号已预填虚构生日，请勿填写真实个人信息。';
   input.closest('label')?.after(note);
   if(!note.isConnected)input.after(note);
 }
 const app=document.querySelector('#app');
 if(app){new MutationObserver(dateExample).observe(app,{subtree:true,childList:true});dateExample()}
 for(const type of ['click','auxclick'])document.addEventListener(type,event=>{
   const link=event.target.closest('a[href]');
   if(link&&new URL(link.href,document.baseURI).origin!==location.origin){
     event.preventDefault();event.stopImmediatePropagation();
     status.textContent='外部链接已停用';
   }
 },true);
})();`;
module.exports={landing,landingClient,stageBar,stageClient,stageCSS};
