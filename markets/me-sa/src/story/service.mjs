// B2 composition. Account identity always comes from the member transaction, never the payload.
// One transaction reserves an attempt, a separate transaction publishes a validated candidate.
// No database locks are held across a network operation.
import {randomUUID,createHash} from 'node:crypto'
import {channel as diagnostics} from 'node:diagnostics_channel'
import {requireThat as check} from '../identity.mjs'
import {quota,serviceDay} from '../policy.mjs'
import {saRequest,StoryReservationDeclined} from './provider.mjs'
import {idValid,outputAllowed} from '../content.mjs'
import {control,roles,initial,view,step} from './engine.mjs'
import {scene,voice} from './scenes.mjs'
import {inspectMessage} from '../chat-input.mjs'
import {risk} from './safety.mjs'

const lifetime=30*86400000
const validation=diagnostics('qiyu.sa.story.validation')
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const ok=(body,status=200)=>({body,status})
const codeOf={AUTH:401,ELIGIBILITY:403,NOT_FOUND:404,KEY_CONFLICT:409,VERSION:409,PAUSED:409,
  CONFIRM:422,INVALID:422,LIMIT:429,EXPIRED:409,DELETION_IMPACT_CHANGED:409}
const fields=(b,...keys)=>check(Object.keys(b).every(k=>keys.includes(k)))
const positive=n=>Number.isSafeInteger(n)&&n>0
const clean=s=>s.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu,'')
const checkVersion=(actual,expected)=>check(positive(expected)&&actual===expected,'VERSION')
const actionId=id=>({inspectStar:'INSPECT_STAR',inspectEnvelope:'INSPECT_ENVELOPE',note:'READ_NOTE'}[id]??id.toUpperCase())
const available=r=>r.status==='active'||r.status==='paused'
const active=r=>check(r.status==='active','PAUSED')
const lineFor=(p,id)=>{const r=p.lines.find(x=>x.id===id);check(r,'NOT_FOUND');return r}
const publicConfirmation=card=>card&&Object.fromEntries(['id','action','label','text','delivery','chargedRoundsIfCommitted','onceLang','until']
  .filter(k=>card[k]!=null).map(k=>[k,card[k]]))
const promptOnly=Symbol('prompt')
const ar='ar-SA'
const localeOf=l=>l===ar?'ar':'en'
const dayMs=86400000
export const emptyProfile=()=>({settings:{mode:'guided',replyLang:'auto',revision:1},
  consent:{revision:0,allowed:false},lines:[],commands:{},jobs:{},usage:[],firstSuccess:null})
export function entitlements(p,now,member={}){
  const day=serviceDay(now)
  const live=p.usage.filter(x=>x.day===day&&(x.committed||x.until>now))
  const rounds=(member.privateUsage?.rounds??0)+live.length
  const tokens=(member.privateUsage?.tokens??0)+live.reduce((n,x)=>n+x.input,0)
  const firstSuccess=member.firstSuccess??p.firstSuccess
  const endsAt=firstSuccess===null?null:firstSuccess+35*dayMs
  return {day,endsAt,resetsAt:Date.parse(day+'T00:00:00+03:00')+dayMs,expired:endsAt!==null&&now>=endsAt,
    remainingRounds:Math.max(0,100-rounds),remainingInput:Math.max(0,320000-tokens)}
}
function notice(locale,live,publicMember=false){
  if(publicMember){
    check(live,'SITE_CONFIG')
    const text=locale===ar?
      'قصص خيالية للبالغين في سَمَرنا. نحفظ الحوار والتقدّم على خادمنا في الولايات المتحدة لمدة ٣٠ يومًا من بدء القصة. عند طلب ردّ نرسل نصّك وسياق المشهد اللازم فقط إلى OpenAI في الولايات المتحدة. لا نستورد محادثاتك الخاصة. يمكنك سحب الموافقة أو حذف القصة من القائمة.':
      'Samarna stories are fictional and for adults. We store story dialogue and progress on our US server for 30 days from the start of each story. When you request a reply, we send your input and only the necessary story context to OpenAI in the US. We do not import private chats. You can withdraw consent or delete a story from the library.'
    const version='SA-STORY-PUBLIC-1'
    return {version,notice:hash([version,locale,text]),text}
  }
  const text=locale===ar?'تجربة قصص محلية للبالغين من سَمَرنا. نحتفظ بالمسارات على هذا الجهاز لمدة ٣٠ يومًا من بدء القصة. '+(live?
    'نرسل حوارك الخيالي وسياق المشهد إلى OpenAI في الولايات المتحدة للردّ. ':'لا تتصل هذه النسخة بنموذج خارجي. ')+
    'لا نستخدم المحادثة الخاصة. يمكنك سحب الموافقة أو حذف القصة من القائمة.':
    'Samarna local stories for adults. Paths are kept on this device for 30 days from the start. '+(live?
      'Your fictional dialogue and visible scene context go to OpenAI in the US for replies. ':'This version uses local sample dialogue. ')+
    'Private chat stays separate. Withdraw or delete a story from the list.'
  return {version:'SA-STORY-B2-LOCAL-1',notice:hash([locale,text]),text}
}
// Existing receipts only. Reconstruct the former spelling from today’s terms so
// any other text, version, audience, language or transport change still invalidates it.
function acceptedNotice(consent,channel){
  if(consent.live!==channel.live||![ar,'en'].includes(consent.locale))return false
  const {version,notice:current,text}=notice(consent.locale,channel.live,channel.publicMember)
  if(consent.version!==version)return false
  if(consent.notice===current)return true
  const prior=consent.locale===ar?text.replace('سَمَرنا','قِيو'):text.replace('Samarna','Qiyu')
  return consent.notice===hash(channel.publicMember?[version,consent.locale,prior]:[consent.locale,prior])
}
function context(p,r,locale,once){
  return {role:r.role,mode:p.settings.mode,usual:p.settings.replyLang,locale:localeOf(locale),once}
}
function summary(p,r,locale){
  const {id,rootId,storyKey,version,status,role,expires}=r
  const ui=view(r.state,context(p,r,locale))
  return {id,rootId,storyKey,version,status,role,expires,stage:ui.stage,scene:ui.scene,title:ui.ending?.title,
    canFork:!!(r.k1&&r.state.step>3&&status!=='ended'&&p.consent.allowed),checkpointId:r.k1?.id}
}
function detail(p,r,locale,member,at){
  const ui=view(r.state,context(p,r,locale))
  ui.choices=ui.choices.map(c=>({...c,id:actionId(c.id).toLowerCase()}))
  if(ui.ending)ui.ending.quote=r.lines.findLast(x=>x.who==='ta')?.text
  const card=r.card?.display===member.display&&r.card.locale===locale?r.card:null
  const {revision,mode,replyLang}=p.settings
  const canEdit=r.edit&&r.status==='active'&&!r.card&&p.consent.allowed&&!r.pending
  return {...summary(p,r,locale),ui,lines:r.lines,settings:{revision,mode,replyLang},aliasRevision:r.aliasRevision,
    confirmation:publicConfirmation(card),localOffer:r.offer?.display===member.display?{id:r.offer.id,action:r.offer.action}:null,
    editable:canEdit?{id:r.edit.id,text:r.edit.text,revision:r.edit.revision,...(r.edit.editOnly?{editOnly:true}:{})}:null,pendingTurnId:r.pending?.id,
    remaining:entitlements(p,at,member).remainingRounds}
}
function cancel(p,r){
  if(r.pending){
    const key=r.pending.id
    p.usage=p.usage.filter(x=>x.id!==key||x.committed)
    p.commands[key].response=ok({id:key,state:'CANCELLED',lineId:r.id})
    r.pending=null
  }
}
function change(p,r){
  cancel(p,r)
  r.card=r.offer=null
  r.version++
}
function pause(p,r){
  if(r.status==='active')r.status='paused'
  change(p,r)
}
function retireContext(r){
  r.historyStart=r.lines.length
  r.edit=r.heldEdit=null
  r.state.alias=null
  r.aliasRevision++
  for(const line of r.lines)if(line.quote)line.quote=false
}
export function suspendLines(p,withdraw){
  const cancelled=[]
  for(const r of p.lines){
    if(r.pending)cancelled.push(r.pending.dispatchKey)
    if(available(r)||r.card||r.offer)pause(p,r)
    if(withdraw)retireContext(r)
  }
  return cancelled
}
function start(p,m,key,at,locale,parent=null){
  check(['star','shop'].includes(key))
  const id=randomUUID()
  const r={id,storyKey:key,rootId:parent?.rootId??randomUUID(),role:m.role,personaVersion:m.personaVersion,
    version:1,expires:parent?.expires??at+lifetime,created:at,status:'active',lines:[],aliasRevision:0,
    state:parent?structuredClone(parent.k1.state):initial(key),historyStart:0}
  if(parent){
    r.state.noHumor||=parent.state.noHumor
    r.state.noQuestions||=parent.state.noQuestions
    r.k1=structuredClone(parent.k1)
    r.k1.state=structuredClone(r.state)
  }
  r.lines=view(r.state,context(p,r,locale)).opening.map(x=>({...x,scene:x.who==='sys'}))
  p.lines.unshift(r)
  return ok({lineId:id,rootId:r.rootId,version:1,expires:r.expires},201)
}
function confirm(p,r,m,action,locale,onceLang,localOfferId,at){
  check(!r.pending,'VERSION')
  const {t}=voice(localeOf(locale),r.role)
  const fork=action==='FORK',restart=action==='RESTART',management=fork||restart
  let item
  if(management){
    check(!localOfferId&&!onceLang&&(!fork||summary(p,r,locale).canFork),'CONFIRM')
    item={label:fork?t('Try another path','تجربة مسار آخر'):t('Start over','البدء من جديد'),
      confirm:fork?t('Return to the choice in a new path? This one stays saved.','نعود إلى القرار في مسار جديد ونحتفظ بهذا المسار؟'):
        t('Save this path and begin a separate story?','نحفظ هذا المسار ونبدأ قصة مستقلة؟')}
  }else{
    active(r)
    item=scene(r.state,localeOf(locale),r.role).choices.find(x=>actionId(x.id)===action)
    check(item?.confirm,'CONFIRM')
    if(localOfferId!==undefined)check(idValid(localOfferId)&&localOfferId===r.offer?.id&&r.offer.action===action&&
      r.offer.display===m.display&&r.offer.until>at,'CONFIRM')
  }
  const free=management||!!localOfferId
  r.offer=null
  r.card={action,version:r.version,id:randomUUID(),label:item.label,text:item.confirm,
    onceLang,locale,display:m.display,until:at+300000,settings:p.settings.revision,epoch:m.epoch,
    delivery:free?'LOCAL':'DYNAMIC',chargedRoundsIfCommitted:Number(!free)}
  return ok(publicConfirmation(r.card),201)
}
function takeCard(p,r,m,b,action,locale,at){
  const c=r.card
  check(c&&c.id===b.confirmationId&&c.action===action&&m.display===c.display&&c.epoch===m.epoch&&
    c.version===r.version&&c.settings===p.settings.revision&&c.until>at&&c.locale===locale&&
    (b.onceLang===undefined||b.onceLang===c.onceLang),'CONFIRM')
  r.card=null
  return c
}
function finish(p,r,b,res,action,ctx,rev,charged,at){
  const before=r.state,version=rev?rev.revision+1:1
  const moved=before.step!==res.state.step||res.state.ending
  if(rev){
    check(res.revisable&&clean(res.lines[1].text)!==clean(rev.reply),'INVALID')
    r.lines.length=rev.index
    r.historyStart=Math.min(r.historyStart,rev.index)
    res.state={...before,lastLang:res.state.lastLang}
  }
  const index=r.lines.length
  if(res.k1){
    const state={...res.state,alias:null,lastLang:'',hints:0,idle:0}
    r.k1={id:randomUUID(),state,source:r.lines.filter(x=>x.scene&&x.turnId).map(x=>x.turnId).concat(b.id)}
  }
  if(before.alias&&!res.state.alias){r.aliasRevision++;r.historyStart=index}
  r.state=res.state
  if(r.state.ending)r.status='completed'
  // A guided hint blocks editing the turn, not remembering its dialogue.
  const dialogue=charged&&action.kind==='say'&&!moved
  r.heldEdit=null
  r.lines.push(...res.lines.map(x=>({...x,turnId:b.id,revision:version,quote:dialogue&&x.who!=='sys',at,scene:!!moved&&x.who==='sys'})))
  r.edit=charged&&res.revisable?{id:b.id,revision:version,text:action.text,reply:res.lines[1].text,index,
    before:rev?.before??before,mode:ctx.mode,once:ctx.once,locale:ctx.locale,usual:ctx.usual}:null
  r.version++
  r.offer=r.card=r.pending=null
  if(charged){
    const hold=p.usage.find(x=>x.id===b.id)
    hold.committed=true
    p.firstSuccess??=at
  }
  return ok({id:b.id,lineId:r.id,state:'COMMITTED',version:r.version,event:'E'+r.state.step,
    language:res.replyLang,chargedRounds:Number(charged),showActions:!!res.showActions})
}
function impact(p,kind,id){
  const root=kind==='story-roots'
  const selected=root?null:p.lines.find(r=>r.lines.some(x=>x.turnId===id))
  check(root||selected,'NOT_FOUND')
  const targets=p.lines.filter(r=>root?r.rootId===id:r===selected||r.k1?.source.includes(id))
  check(targets.length,'NOT_FOUND')
  const indexes=targets.map(r=>r===selected?r.lines.findIndex(x=>x.turnId===id):0)
  const version=hash([kind,id,targets.map(r=>[r.id,r.version,r.pending?.id,r.aliasRevision,r.card?.id])])
  return {targets,indexes,preview:{version,lines:targets.length,count:targets.reduce((n,r,i)=>n+r.lines.length-indexes[i],0),
    pending:targets.filter(r=>r.pending).length}}
}
function erase(p,kind,id,body,at){
  const {targets,indexes,preview}=impact(p,kind,id)
  fields(body,'version','confirmed')
  check(body.confirmed===true&&body.version===preview.version,'DELETION_IMPACT_CHANGED')
  for(const [i,r] of targets.entries()){
    change(p,r)
    const keep=indexes[i]
    if(!keep){p.lines.splice(p.lines.indexOf(r),1);continue}
    // Keep only the readable prefix. No K1, active aliases or later context may survive.
    r.lines.length=keep
    r.state=initial(r.storyKey)
    r.status='ended'
    r.k1=r.edit=r.heldEdit=null
    r.aliasRevision++
  }
  const job=randomUUID()
  p.jobs[job]={id:job,created:at,scope:kind==='story-roots'?'story-root':'story-turn',
    stage:'LOCAL_ERASED',backup:'UNVERIFIED',downstream:'UNVERIFIED'}
  return ok({job},202)
}
async function alias(p,r,b,locale,method,key,at){
  const add=method==='PUT',quoted=b.source==='QUOTE'
  fields(b,'expectedVersion','expectedAliasRevision','confirmed',...(add?['source','objectKey','labelKey']:[]),
    ...(add&&quoted?['sourceTurnId','sourceRevision','start','end']:[]))
  check(b.confirmed===true,'CONFIRM')
  check(r.aliasRevision===b.expectedAliasRevision,'VERSION')
  if(add){
    check(quoted||b.source==='LIST')
    if(quoted){
      const m=r.lines.find(x=>x.turnId===b.sourceTurnId&&x.who==='me'&&x.quote&&x.revision===b.sourceRevision)
      check(m&&Number.isInteger(b.start)&&b.start>=0&&positive(b.end)&&b.end>b.start)
      const chars=Array.from(m.text)
      check(b.end<=chars.length&&chars.slice(b.start,b.end).join('')===b.labelKey&&
        [chars[b.start-1],chars[b.end]].every(x=>!x||!/[\p{L}\p{N}\p{M}]/u.test(x)))
    }
    check(b.source==='LIST'||quoted)
  }
  let result
  try{result=await step(r.state,add?{kind:'alias',id:b.objectKey,text:b.labelKey}:{kind:'forgetAlias'},context(p,r,locale))}
  catch{throw Error('INVALID')}
  change(p,r)
  r.state=result.state
  r.aliasRevision++
  // A quoted last turn stays locked while the alias depends on it. Withdrawal
  // permits a replacement, never a replay of the original text or its old alias.
  const last=r.edit??r.heldEdit
  r.edit=!add&&r.heldEdit?r.heldEdit:null
  r.heldEdit=add&&quoted&&last?.id===b.sourceTurnId?
    {...last,editOnly:true,before:{...last.before,alias:null}}:null
  r.historyStart=r.lines.length
  return ok({lineId:r.id,version:r.version,aliasRevision:r.aliasRevision,alias:r.state.alias?.text})
}

function validateTurn(b,rev,key){
  check(idValid(b.id)&&b.id===key,'KEY_CONFLICT')
  const keys=['id','kind','expectedVersion','settingsRevision']
  if(rev){
    check(['EDIT','RETRY'].includes(b.kind))
    fields(b,...keys,'lineId','expectedTurnRevision',...(b.kind==='EDIT'?['text']:[]))
  }else{
    check(['TEXT','ADVANCE','CHOICE'].includes(b.kind))
    fields(b,...keys,'uiLocale','onceLang',...(b.kind==='CHOICE'?['action','confirmationId']:b.kind==='TEXT'?['text']:[]))
    check(['en',ar].includes(b.uiLocale)&&[undefined,'en','ar'].includes(b.onceLang))
  }
  if(['TEXT','EDIT'].includes(b.kind))check(!inspectMessage(b.text).problem)
}
function offer(r,m,action,at){
  if(action?.confirmed){
    r.card=null
    r.offer={action:actionId(action.id),id:randomUUID(),display:m.display,until:at+300000}
  }
}
function controls(p,r,m,b,signal,locale,at){
  if(['pause','stop','help','privacy','minor'].includes(signal)){
    pause(p,r)
    if(signal==='privacy')retireContext(r)
    if(signal==='minor'||signal==='help'&&risk(b.text).minor){
      p.minor=true
      for(const other of p.lines)if(available(other))pause(p,other)
    }
  }
  if(signal==='restart')confirm(p,r,m,'RESTART',locale,null,undefined,at)
  return ok({id:b.id,lineId:r.id,state:'CONTROL',control:signal==='help'&&p.minor?'both':signal,chargedRounds:0,version:r.version})
}
async function prepare(p,r,m,b,rev,locale,at,localAllowance){
  let action
  let ctx=context(p,r,locale,b.onceLang)
  const before=rev?rev.before:r.state
  if(rev){
    checkVersion(rev.revision,b.expectedTurnRevision)
    action={kind:'say',text:b.kind==='EDIT'?b.text:rev.text}
    ctx={...ctx,mode:rev.mode,once:rev.once,usual:rev.usual,locale:rev.locale,regenerate:true,variant:rev.revision}
  }else if(b.kind==='CHOICE'){
    const choice=scene(r.state,ctx.locale,r.role).choices.find(c=>actionId(c.id)===b.action)
    check(choice)
    action={kind:'choice',id:choice.id}
    if(choice.confirm&&b.confirmationId!==undefined){
      const card=takeCard(p,r,m,b,b.action,locale,at)
      action.confirmed=true
      ctx.staticOnly=card.delivery==='LOCAL'
      ctx.once=card.onceLang
    }else check(b.confirmationId===undefined)
  }else action=b.kind==='TEXT'?{kind:'say',text:b.text}:{kind:'advance'}
  ctx.history=r.lines.slice(r.historyStart,rev?.index??r.lines.length).filter(x=>x.quote)
  let request
  const run=generate=>step(before,action,{...ctx,generate})
  let res
  try{res=await run(req=>{request=req;throw promptOnly})}
  catch(error){if(error!==promptOnly)throw Error('INVALID')}
  if(!request){
    if(res.control)return controls(p,r,m,b,res.control,locale,at)
    check(!rev)
    if(res.confirmation){
      confirm(p,r,m,actionId(res.confirmation.id),locale,res.replyLang,undefined,at)
      return ok({id:b.id,state:'PREVIEW',lineId:r.id,version:r.version,chargedRounds:0})
    }
    return finish(p,r,b,res,action,ctx,null,false,at)
  }
  const selfStyle=m.selfStyle??'FEMININE',address=m.address??'NEUTRAL',distance=m.distance??'NATURAL'
  check([selfStyle,address].every(v=>['MASCULINE','FEMININE','NEUTRAL'].includes(v))&&
    ['NATURAL','WARM','FORMAL'].includes(distance),'ELIGIBILITY')
  if(m.selfStyle||m.distance||m.address||m.few){
    request.instructions+='\nTone '+distance+'. Avoid gendered direct address. First-person Arabic agreement '+selfStyle+
      '. '+(m.few?'No follow-up questions.':'')
  }
  // Byte bound plus JSON schema/protocol allowance. Never truncate this turn.
  const input=JSON.parse(request.input)
  const remaining=entitlements(p,at,m)
  const size=()=>Buffer.byteLength(JSON.stringify(saRequest(request.instructions,request.input)))+1024
  while(input.history?.length&&size()>remaining.remainingInput){
    input.history.shift()
    request.input=JSON.stringify(input)
  }
  const reserve=size()
  const limit=quota({now:at,firstSuccess:m.firstSuccess??p.firstSuccess,rounds:100-remaining.remainingRounds,
    tokens:320000-remaining.remainingInput,reserve})
  const allowance=localAllowance?.()
  if(allowance?.state==='PENDING')return ok({code:'LIMIT'},429)
  if(limit.state==='LIMIT'||allowance?.state==='BUDGET'){
    offer(r,m,action,at)
    return ok({code:'LIMIT'},429)
  }
  check(limit.state==='AVAILABLE','EXPIRED')
  r.card=r.offer=null
  const dispatchKey=randomUUID()
  r.pending={id:b.id,until:at+30000,dispatchKey}
  p.usage.push({id:b.id,day:limit.day,input:reserve,until:r.pending.until,committed:false})
  return {deferred:{request,run,ctx,action,rev,lineId:r.id,epoch:m.epoch,display:m.display,at,dispatchKey,
    selfStyle,address,few:m.few,
    version:r.version,consent:p.consent.revision,lang:p.settings.replyLang}}
}
function guard(p,m,r,at){
  check(m.eligible&&!p.minor&&roles.includes(m.role)&&p.consent.allowed,'ELIGIBILITY')
  check(!entitlements(p,at,m).expired,'EXPIRED')
  if(r)check(r.role===m.role&&m.personaVersion===r.personaVersion,'ELIGIBILITY')
}
function status(p,id){
  const cmd=p.commands[id]
  check(cmd,'NOT_FOUND')
  const {state,lineId,job,version,chargedRounds,language,control}=cmd.response.body
  return ok({id,state:state??(cmd.response.status>=400?'FAILED':'COMMITTED'),lineId,job,version,chargedRounds,language,control})
}
export function syncExpiry(p,at,exclusiveBoot=false){
  for(const r of p.lines){
    if(exclusiveBoot||r.pending?.until<=at||r.expires<=at)cancel(p,r)
    if(r.card?.until<=at)r.card=null
    if(r.offer?.until<=at)r.offer=null
  }
  p.lines=p.lines.filter(r=>r.expires>at)
  p.usage=p.usage.filter(x=>x.day===serviceDay(at)||!x.committed&&x.until>at)
  for(const [key,cmd] of Object.entries(p.commands))if(cmd.at+lifetime<=at)delete p.commands[key]
}
async function operation(p,m,input,at,live,localAllowance,publicMember){
  const {path,key,method,body:b,locale=ar}=input
  const [,kind,id,op]=path.split('/')
  const get=method==='GET'
  const {t}=voice(localeOf(locale),m.role)
  if(path==='/stories'){
    const stories=[
      {storyKey:'star',revision:1,title:t('The Missing Page of the Star Atlas','الصفحة المفقودة من أطلس النجوم'),
        summary:t('A loose sheet, two sides, one chance to turn on the lamp.','ورقة بوجهين وفرصة واحدة لإضاءة المصباح.')},
      {storyKey:'shop',revision:1,title:t('The Last Bookshop','آخر مكتبة لبيع الكتب'),
        summary:t('Ten minutes before closing. One space in the box.','عشر دقائق قبل الإغلاق ومكان واحد في الصندوق.')}
    ]
    return ok({stories,consent:{...notice(locale,live,publicMember),revision:p.consent.revision,allowed:p.consent.allowed},
      live,role:m.role,personaVersion:m.personaVersion,settings:p.settings,remaining:entitlements(p,at,m).remainingRounds})
  }
  if(path==='/story-consents'){
    fields(b,'allowed','expected','locale','version','notice')
    check(typeof b.allowed==='boolean'&&[ar,'en'].includes(b.locale))
    if(publicMember&&b.allowed)check(input.locale===b.locale,'VERSION')
    const n=notice(b.locale,live,publicMember)
    check(b.version===n.version&&b.notice===n.notice&&b.expected===p.consent.revision,'VERSION')
    if(b.allowed)check(m.eligible&&!p.minor,'ELIGIBILITY')
    p.consent={revision:b.expected+1,allowed:b.allowed,version:n.version,locale:b.locale,notice:n.notice,at,live}
    suspendLines(p,!b.allowed)
    return ok({revision:p.consent.revision,allowed:b.allowed})
  }
  if(path==='/story-settings'){
    if(get)return ok(p.settings)
    guard(p,m,null,at)
    fields(b,'expectedRevision','mode','replyLang')
    checkVersion(p.settings.revision,b.expectedRevision)
    check((b.mode!==undefined||b.replyLang!==undefined)&&[undefined,'guided','free'].includes(b.mode)&&[undefined,'ar','en','auto'].includes(b.replyLang))
    for(const r of p.lines){
      r.card=null
      if(b.replyLang&&b.replyLang!==p.settings.replyLang)cancel(p,r)
    }
    p.settings={revision:p.settings.revision+1,replyLang:b.replyLang??p.settings.replyLang,mode:b.mode??p.settings.mode}
    return ok(p.settings)
  }
  if(kind==='deletion-jobs'){
    check(p.jobs[id],'NOT_FOUND')
    return ok(p.jobs[id])
  }
  if(path==='/story-roots'){
    if(get)return ok({lines:[...p.lines].sort((a,b)=>(b.updated??b.created)-(a.updated??a.created)).map(r=>summary(p,r,locale))})
    guard(p,m,null,at)
    fields(b,'storyKey','revision','storyConsentRevision','personaVersion')
    checkVersion(1,b.revision)
    checkVersion(p.consent.revision,b.storyConsentRevision)
    checkVersion(m.personaVersion,b.personaVersion)
    return start(p,m,b.storyKey,at,locale)
  }
  if(op==='deletion-impact')return ok(impact(p,kind,id).preview)
  if(method==='DELETE'&&!op)return erase(p,kind,id,b,at)
  if(kind==='story-commands'||kind==='story-turns'&&get)return status(p,id)
  if(kind==='story-turns'&&op==='cancel'){
    fields(b,'expectedVersion')
    check(positive(b.expectedVersion)&&id!==key)
    const r=p.lines.find(x=>x.pending?.id===id)
    if(r){checkVersion(r.version,b.expectedVersion);cancel(p,r)}
    if(!p.commands[id])p.commands[id]={at,stopped:true,response:ok({id,state:'CANCELLED'})}
    return status(p,id)
  }
  if(kind==='story-confirmations'){
    fields(b,'lineId','expectedVersion')
    const r=lineFor(p,b.lineId)
    checkVersion(r.version,b.expectedVersion)
    check(r.card?.id===id&&r.card.display===m.display,'CONFIRM')
    r.card=null
    return ok({state:'CANCELLED',lineId:r.id})
  }
  const revising=op==='revisions'
  const r=lineFor(p,revising?b.lineId:id)
  if(get)return ok(detail(p,r,locale,m,at))
  if(op==='pause'){
    fields(b,'expectedVersion')
    checkVersion(r.version,b.expectedVersion)
    active(r);pause(p,r)
    return ok({lineId:id,status:r.status,version:r.version})
  }
  if(op==='turns'||revising){
    validateTurn(b,revising,key)
    if(b.text){
      const signal=control(b.text)
      if(signal&&signal!=='restart')return controls(p,r,m,b,signal,b.uiLocale??locale,at)
    }
    check(m.eligible&&!p.minor&&p.consent.allowed,'ELIGIBILITY')
  }
  checkVersion(r.version,b.expectedVersion)
  if(op==='alias'&&method==='DELETE'&&r.state.alias)return alias(p,r,b,locale,method,key,at)
  guard(p,m,r,at)
  if(op==='resume'){
    fields(b,'expectedVersion')
    check(r.status==='paused','PAUSED')
    r.status='active';change(p,r)
    return ok({lineId:id,status:r.status,version:r.version})
  }
  if(op==='alias'){active(r);return alias(p,r,b,locale,method,key,at)}
  if(op!=='forks')checkVersion(p.settings.revision,b.settingsRevision)
  check(!r.pending,'VERSION')
  if(op==='confirmations'){
    fields(b,'action','expectedVersion','settingsRevision','uiLocale','onceLang','localOfferId')
    check([ar,'en'].includes(b.uiLocale)&&[undefined,'ar','en'].includes(b.onceLang))
    return confirm(p,r,m,b.action,b.uiLocale,b.onceLang,b.localOfferId,at)
  }
  if(op==='forks'||op==='restarts'){
    const fork=op==='forks'
    fields(b,'expectedVersion','confirmationId',fork?'checkpointId':'settingsRevision')
    takeCard(p,r,m,b,fork?'FORK':'RESTART',locale,at)
    if(fork)check(r.k1&&b.checkpointId===r.k1.id&&summary(p,r,locale).canFork,'CONFIRM')
    if(available(r))pause(p,r)
    return start(p,m,r.storyKey,at,locale,fork?r:null)
  }
  active(r)
  if(revising)check(r.edit?.id===id&&!r.card&&(!r.edit.editOnly||b.kind==='EDIT'),'VERSION')
  return prepare(p,r,m,b,revising?r.edit:null,b.uiLocale??locale,at,localAllowance)
}

export function createStories({channel,transact,now=Date.now,running=new Map()}){
  check(channel?.market==='sa'&&typeof channel.generate==='function'&&typeof channel.live==='boolean','SITE_CONFIG')
  const terminal=(p,r,k,state,reason)=>{
    if(!r?.pending||r.pending.id!==k)return ok({id:k,state:'CANCELLED'})
    cancel(p,r)
    const response=ok({id:k,lineId:r.id,state,code:reason,...(state==='REJECTED'?{chargedRounds:0}:{})},
      reason==='INVALID'?422:reason?503:200)
    p.commands[k].response=response
    return response
  }
  const execute=async(input,d)=>{
    const {session,key,body:b}=input
    const ctrl=new AbortController()
    const {dispatchKey}=d
    running.set(dispatchKey,ctrl)
    let result,reason,billed,timer,access,reservationDeclined=false
    let checkedAt=d.at,dispatchAt=d.at,deadline=d.at
    try{
      const valid=await transact(session,(p,m)=>{
        const r=p.lines.find(x=>x.id===d.lineId)
        if(!r||r.pending?.dispatchKey!==dispatchKey)return false
        if(channel.publicMember)access={...m.access,revision:d.consent}
        checkedAt=now()
        deadline=Math.min(r.expires,r.pending.until)
        return m.eligible&&m.epoch===d.epoch&&m.display===d.display&&m.role===r.role&&
          m.personaVersion===r.personaVersion&&p.consent.allowed&&p.consent.revision===d.consent&&
          r.status==='active'&&p.settings.replyLang===d.lang&&r.version===d.version&&
          !p.minor&&checkedAt>=d.at&&checkedAt<deadline&&serviceDay(checkedAt)===serviceDay(d.at)
      })
      // The account transaction can finish after a day boundary or a clock
      // correction. Recheck outside the lock immediately before dispatch.
      dispatchAt=now()
      check(valid&&!ctrl.signal.aborted&&dispatchAt>=checkedAt&&dispatchAt<deadline&&
        serviceDay(dispatchAt)===serviceDay(d.at),'EXPIRED')
      const end=new Promise((_,reject)=>{
        timer=setTimeout(()=>{ctrl.abort();reject(Error('TIMEOUT'))},12000)
      })
      const {instructions,input:body}=d.request
      const request=channel.live?{instructions,input:body}:d.request
      const generated=await Promise.race([channel.generate(dispatchKey,request,ctrl.signal,access),end])
      const answer=channel.publicMember?generated.answer:generated
      billed=channel.publicMember?generated.inputTokens:channel.live?channel.meter.row(dispatchKey)?.input:Math.ceil(Buffer.byteLength(instructions+body)/3)
      check(positive(billed),'RECEIPT')
      result=await d.run(()=>answer)
      const line=result.lines.find(x=>x.who==='ta')?.text
      check(outputAllowed(line,d.address,d.selfStyle)&&!(d.few&&/[?؟]/u.test(line)),'INVALID')
      if(d.rev)check(result.revisable&&clean(result.lines[1].text)!==clean(d.rev.reply),'INVALID')
    }catch(error){
      reason=error.message||'UNAVAILABLE'
      reservationDeclined=error instanceof StoryReservationDeclined
      if(validation.hasSubscribers){
        const code=/^CANDIDATE_(?:BOUNDARY(?:_CLAIM|_GENDER|_IDENTITY|_RECALL)?|FACT(?:_INACTIVE_NAME|_METADATA|_REEL|_SCENE|_SEAT|_TITLE)?|LANGUAGE|PROPOSAL|SAFETY|SCHEMA|TEXT)$/.test(reason)
          ?reason:reason==='INVALID'?'INVALID':'OTHER'
        validation.publish(code)
      }
    }
    finally{clearTimeout(timer);running.delete(dispatchKey)}
    return transact(session,(p,m)=>{
      const at=now(),r=p.lines.find(x=>x.id===d.lineId)
      if(!r||r.pending?.dispatchKey!==dispatchKey)return ok({id:key,state:'CANCELLED'})
      if(!m.eligible||m.epoch!==d.epoch||m.display!==d.display||m.role!==r.role||m.personaVersion!==r.personaVersion||
        reason==='EXPIRED'||at<dispatchAt||r.pending.until<=at||r.expires<=at||entitlements(p,at,m).expired||p.minor||
        !p.consent.allowed||p.consent.revision!==d.consent||p.settings.replyLang!==d.lang||r.version!==d.version)
        return terminal(p,r,key,'CANCELLED')
      const hold=p.usage.find(x=>x.id===key)
      if(reason||!hold||billed>hold.input){
        if(['HTTP_503','BUDGET','UNAVAILABLE'].includes(reason)&&channel.localAllowance?.().state!=='PENDING')
          offer(r,m,d.action,at)
        return terminal(p,r,key,reservationDeclined?'REJECTED':'FAILED',reason==='INVALID'?'INVALID':'UNAVAILABLE')
      }
      hold.input=billed
      const response=finish(p,r,b,result,d.action,d.ctx,d.rev,true,at)
      r.updated=at
      p.commands[key].response=response
      return response
    })
  }
  return async input=>{
    const {session,key,path,method,body}=input
    let prepare=false
    try{
      const planned=await transact(session,async(p,m)=>{
        const at=now()
        const previouslyPending=p.lines.map(r=>r.pending?.dispatchKey).filter(Boolean)
        syncExpiry(p,at)
        if(p.consent.allowed&&!acceptedNotice(p.consent,channel)){
          p.consent.allowed=false;p.consent.revision++
          suspendLines(p,true)
        }
        const write=method!=='GET'
        let fingerprint
        if(write){
          check(idValid(key))
          fingerprint=hash([method,path,Object.keys(body).sort().map(k=>[k,body[k]])])
          const prior=p.commands[key]
          if(prior){
            if(prior.stopped)return prior.response
            check(prior.fingerprint===fingerprint,'KEY_CONFLICT')
            // Never replay confirmation text or an old alias after expiry or withdrawal.
            if(prior.private)return status(p,key)
            return prior.response
          }
        }
        const planned=await operation(p,m,input,at,channel.live,channel.localAllowance,channel.publicMember)
        // Only a new, eligible opening can prepare a transport. No replay,
        // transaction lock, story data, reservation or model request.
        if(channel.live&&channel.prepareConnection&&method==='POST'&&path==='/story-roots'&&planned.status===201){
          const quota=entitlements(p,at,m)
          prepare=quota.remainingRounds>0&&quota.remainingInput>0
        }
        if(write&&planned.body?.lineId&&planned.status<300){
          const touched=p.lines.find(x=>x.id===planned.body.lineId)
          if(touched)touched.updated=at
        }
        if(write){
          const restricted=path.endsWith('/confirmations')||path.endsWith('/alias')
          const response=planned.deferred?ok({id:key,state:'DISPATCHED',lineId:planned.deferred.lineId},202):
            restricted?ok({state:'COMMITTED'}):planned
          p.commands[key]={at,fingerprint,response,private:restricted}
        }
        for(const id of previouslyPending)if(!p.lines.some(r=>r.pending?.dispatchKey===id))running.get(id)?.abort()
        return planned
      })
      if(prepare){
        try{channel.prepareConnection()}catch{console.warn('SA_PRECONNECT_FAILED')}
      }
      if(method==='GET'&&channel.localAllowance&&Number.isInteger(planned.body?.remaining))
        return {...planned,body:{...planned.body,localAllowance:channel.localAllowance()}}
      return planned.deferred?await execute(input,planned.deferred):planned
    }catch(error){
      const code=Object.hasOwn(codeOf,error.message)?error.message:'UNAVAILABLE'
      return ok({code},codeOf[code]??503)
    }
  }
}
