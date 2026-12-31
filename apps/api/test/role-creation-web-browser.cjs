'use strict';

// Run explicitly with node --test test/role-creation-web-browser.cjs from apps/api.
// Real candidate email bundle. Requests are intercepted and served only from
// local files, synthetic fixtures and a loopback DevelopmentStore API.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const out = path.join(root,'output','playwright','role-v3-'+process.pid+'-'+Date.now());
const prefix = '/api/email-pilot/app/';
const origin = 'http://localhost:43198';
let browser;
before(async () => {
  execFileSync(process.execPath, ['apps/api/scripts/build-role-creation-web.cjs', out], {cwd:root});
  browser = await chromium.launch({channel:'chrome',headless:true});
});
after(async () => browser?.close());

const opening = '给你留了靠窗的位置。别多想，刚好能看日落。';
const fields = {name:'周叙', gender:'male', age_years:28, occupation:'建筑设计师', art_id:'male-02',
  personality:'慢热，关心藏在细节里',relationship_to_user:'刚刚认识',opening,
  scenes:['我在听。','好事。','说来听听。','要读点东西吗？']};
const catalog = ['周叙','知秋','林屿','陆野'].map((name,i) => ({
  template_id:'test-'+i, revision:1,fields:{...fields,name,art_id:['male-02','female-01','male-01','male-03'][i]},
  bio:'会把咖啡放凉，擅长听人说话。',tags:['慢热','细心']
}));
const features = {enabled:true,catalog:true,generation:true,rehearsal:true,commit:true,adjustment:true};
function fixture() {
  return {
    notices:[{notice_id:'test-notice',state:'DISPLAYED'}], age:{status:'AGE_PASS'},
    role_creation:{...features},features:{text:true},access:{authentication:'email-otp',enabled:true,public_profile:'email-companion'},
    notifications:[], characters:[], character_management:{active_capacity:3,available_slots:3,lifecycle_enabled:false}
  };
}

async function site(t, {width=390, height=844, home=fixture(), respond=()=>{},bundle=out}={}) {
  const page = await browser.newPage({viewport:{width,height}, serviceWorkers:'block'});
  page.setDefaultTimeout(3200);
  const calls=[], errors=[], assets=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    const watch=new MutationObserver(()=>{
      if(document.querySelector('#app[data-route="home"] .apricot-nav')){
        performance.mark('role-home-ready');watch.disconnect();
      }
    });
    watch.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['data-route']});
    if(!localStorage.getItem('qiyu.email.session.v1')){
      const value = {access_token:'synthetic-role-v3',refresh_token:'synthetic-email-fixture',expires_at:Date.now()+1200000};
      localStorage.setItem('qiyu.email.session.v1',JSON.stringify({v:2,encoding:'base64',data:btoa(JSON.stringify(value))}));
    }
  });
  await page.route('**/*', async route => {
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==origin){errors.push('Unexpected external request');return route.abort()}
    if(url.pathname.startsWith(prefix+'api/v1/')){
      const name=url.pathname.slice((prefix+'api/v1').length);
      const call={name,method:req.method(),key:req.headers()['idempotency-key'],body:req.postDataJSON(),params:url.searchParams};
      calls.push(call);
      if(!req.headers()['authorization']?.startsWith('Bearer synthetic-'))errors.push('No synthetic authorization');
      let body=await respond(call,home);
      if(body===undefined){
        if(name==='/home-bootstrap')body=home;
        if(name==='/role-catalog')body={catalog_version:'v1',items:catalog,art_ids:catalog.map(p=>p.fields.art_id),remaining:{creative:10,rehearsal:12},consent:{creation:true,text:home.features.text}};
        if(name==='/role-drafts'||name==='/role-imports')body={items:[]};
        if(name==='/privacy/role-creation')body={enabled:true,version:'role-creation-v1'};
        if(name==='/privacy/trial-behavior')body={enabled:false};
      }
      if(body===undefined){errors.push(call.method+' '+name);return route.fulfill({status:404,json:{error:{code:'UNEXPECTED'}}})}
      if(body===null)return route.abort();
      if(body.sse)return route.fulfill({status:200,body:body.sse,contentType:'text/event-stream'});
      return route.fulfill({status:body.httpStatus||200,json:body});
    }
    assets.push(url.pathname);
    let file=url.pathname.slice(prefix.length)||'index.html';
    if(/^\/assets\/role-voices\/[0-6]\.mp3$/.test(url.pathname))file=path.resolve(root,'output/qiyu-first-meet-v3/voices',path.basename(url.pathname));
    else if(url.pathname.startsWith('/assets/'))file=path.resolve(root,'apps/web',url.pathname.slice(1));
    else if(file.startsWith('chat-attachments-'))file=path.join(root,'deploy/email-pilot/chat-attachments.css');
    else file=path.resolve(bundle,file);
    if(file.startsWith(root+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
    return route.fulfill({status:404});
  });
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])});
  await page.goto(origin+prefix);
  await page.waitForFunction(()=>document.querySelector('#app[data-route]'));
  const check = async name=>{
    await page.evaluate(async()=>{
      await document.fonts.ready;
      await Promise.all([...document.images].map(img=>img.decode().catch(()=>undefined)));
      await Promise.allSettled(document.getAnimations().filter(a=>Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a=>a.finished));
    });
    if(process.env.QIYU_ROLE_UI_TRACE==='1') console.log(name,await page.evaluate(()=>['.device-shell','#app','.role-v3','.rcMain','.tryChat','.rcPanel','.page','.scroll'].map(sel=>{
      const el=document.querySelector(sel);
      if(!el)return sel+' absent';
      const c=getComputedStyle(el);return sel+' '+[c.height,c.minHeight,c.position,c.display,c.containerType,c.flex].join(' ');
    })));
    assert.equal(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('.role-v3 .scroll,.role-v3 .sheet')].every(el=>el.scrollWidth<=el.clientWidth+2)),true,name+' horizontal overflow');
    await page.screenshot({path:path.join(out,name+'-'+width+'.png')});
  };
  const click=async name=>page.getByRole('button',{name,exact:true}).first().click();
  return {page,calls,click,check,assets};
}
test('邮箱站 V3 未开启时使用原有创建页，不查询新接口',async t=>{
  const home=fixture(); delete home.role_creation;
  const {page,calls}=await site(t,{home});
  await page.locator('#character-form').waitFor();
  assert.deepEqual(calls.map(c=>c.name),['/home-bootstrap']);
});
test('年龄不符合时不会访问目录或草稿',async t=>{
  const home=fixture();home.age={status:'AGE_UNVERIFIED',reason_codes:[]};
  const {page,calls}=await site(t,{home});
  assert.equal(await page.locator('#app').getAttribute('data-route'),'age');
  assert.deepEqual(calls.map(c=>c.name),['/home-bootstrap']);
});
test('切换偏好和自定义入口时保留自由输入，关闭后不自动创建',async t=>{
  const {page,calls,click,check}=await site(t);
  const query=page.getByLabel('描述你心中的 TA',{exact:true});
  await query.waitFor();
  await page.getByRole('button',{name:'认识周叙'}).waitFor();
  await check('fixture-discover');
  const raw='30 岁女摄影师，我希望 TA 能听我说完。';
  await query.fill(raw);await click('温柔');await click('换一组偏好');
  assert.equal(await query.inputValue(),raw);
  await click('自定义专属角色');
  assert.ok((await page.getByLabel('角色描述',{exact:true}).inputValue()).includes(raw));
  await check('fixture-custom');
  await click('返回');
  assert.equal(await query.inputValue(),raw);
  assert.equal(calls.some(c=>c.method!=='GET'),false);
});

// DevelopmentStore is isolated per test. Bootstrap/session are the only
// browser shims. All creation, consent, turn and commit calls go to createApp.
async function localApp(t,options={}){
  const {createApp}=require('../src/app');
  const {DevelopmentStore}=require('../src/domain/store');
  const roles=require('../src/role-creation');
  const {randomUUID}=require('node:crypto');
  const store=new DevelopmentStore();
  const replies=[];
  const change=(field,value)=>({field,value,op:'set'});
  const rc={enabled:true,demo:true,textConsent:options.text!==false,maxExternalCalls:100,
    moderate:async()=>({decision:'PASS'}),
    generate:async({system,text})=>{
      const input=JSON.parse(text);
      if(system.includes('reply-preview.v1')){
        replies.push(input.user_text);
        return {text:JSON.stringify({schema:'reply-preview.v1',lines:[input.fields.advice==='less'?'那一下挺难受吧。':'你想聊聊吗？']})};
      }
      if(system.includes('match-intent.v1')){
        return {text:JSON.stringify({schema:'match-intent.v1',conditions:[],unresolved:[]})};
      }
      const data=system.includes('在原角色基础上')?{expression_style:'爱分享书中故事'}:system.includes('只润色')?{description:'希望 TA 能耐心听我说话。'}:
        {name:'小棠',age_years:30,gender:'female',occupation:'花店店主',personality:'温柔',relationship_to_user:'刚刚认识',opening:'送你一束花。'};
      return {text:JSON.stringify({schema:'role-patch.v1',changes:Object.entries(data).map(([k,v])=>change(k,v)),unresolved:[]})};
    },...options.flags};
  const formalReviews=[];
  const server=createApp({store,roleCreation:rc,
    textModerator:async request=>{
      formalReviews.push(request.direction);
      return rc.moderate(request);
    },
    replyGenerator:async()=>({provider:'local-synthetic',model_version:'browser-fixture',ai_generated:true,reply_text:'那就一起走走吧。'})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()}));
  const localUrl='http://127.0.0.1:'+server.address().port+'/api/v1';
  const requests=[];
  const api=async(name,body,method=body?'POST':'GET',key=randomUUID(),search='')=>{
    const headers={'content-type':'application/json',authorization:'Bearer dev-alice-token'};
    if(key)headers['idempotency-key']=key;
    const r=await fetch(localUrl+name+(search?'?'+search:''),{headers,method,body:body?JSON.stringify(body):undefined});
    if(r.headers.get('content-type')?.includes('text/event-stream'))return {sse:await r.text()};
    const result=await r.json();
    requests.push([method,name,r.status,result?.error?.code||result?.phase]);
    return {...result,httpStatus:r.status};
  };
  const notice=(await api('/required-notices')).notices[0];
  assert.ok((await api('/required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version})).httpStatus<300);
  assert.ok((await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true})).httpStatus<300);
  let lost=false,unknown=false;
  const respond=async(call)=>{
    const {name,body,method,key,params}=call;
    if(name==='/home-bootstrap'){
      const characters=[...store.characters.values()];
      const character=characters[0],conversation=[...store.conversations.values()][0];
      const home={...fixture(),features:{text:rc.textConsent},characters,character,conversation,
        character_management:{active_capacity:1,available_slots:characters.length?0:1,lifecycle_enabled:false}};
      delete home.role_creation;
      const aid='acct_dev_alice';
      return roles.home(home,{roleCreation:store.roleCreationAccounts?.get(aid)},aid,rc);
    }
    if(name==='/privacy/trial-behavior')return {enabled:false};
    if(name==='/rooms/catalog')return {items:[]};
    if(name==='/privacy/companion-features'){
      if(body?.feature==='text')rc.textConsent=body.enabled===true;
      return {text:rc.textConsent,kimi_text:rc.textConsent&&body?.version==='bailian-kimi-tencent-v2'};
    }
    const result=await api(name,body,method,key,params.toString());
    if(options.loseTurn&&!lost&&method==='POST'&&name.endsWith('/turns')){
      lost=true;return null;
    }
    if(options.loseTurn&&lost&&!unknown&&name.startsWith('/role-operations/')&&name!=='/role-operations/lookup'){
      unknown=true;return {operation_id:result.operation_id,phase:'UNKNOWN'};
    }
    if(options.loseCommit&&!lost&&method==='POST'&&name.endsWith('/commit')){
      lost=true;return null;
    }
    return result;
  };
  const fixtureSite=await site(t,{width:options.width,height:options.height,respond});
  const {page}=fixtureSite;
  page.setDefaultTimeout(5500);
  t.after(async()=>{
    if(t.passed===false||process.env.QIYU_ROLE_UI_TRACE==='1')console.log(requests.slice(-12));
  });
  return {...fixtureSite,store,replies,api,rc,formalReviews,respond};
}
test('官方角色可试聊、修改、撤销，再带入正式聊天。提交断网不重复创建',async t=>{
  const {page,click,check,calls,store,formalReviews}=await localApp(t,{loseCommit:true});
  await page.getByRole('button',{name:'认识周叙'}).waitFor();await check('discover');
  await click('认识周叙');await page.locator('.preview').waitFor();await check('preview');
  assert.match(await page.locator('.preview .rcSaving').innerText(),/试聊最多 30 分钟/);
  assert.ok(await page.locator('.preview .rcSaving').evaluate(el=>{
    const r=el.getBoundingClientRect();
    return r.height>0 && r.top>=0 && r.bottom<=innerHeight && el.closest('footer')!==null;
  }),'trial retention notice stays visible with the action buttons');
  await click('先试聊');
  const input=page.getByLabel('试聊消息',{exact:true});
  await input.fill('又加班了，还被批评了');
  await click('发送');await page.getByText('你想聊聊吗？',{exact:true}).waitFor();await check('trial');
  assert.equal(store.characters.size,0);assert.equal(store.conversations.size,0);assert.equal(store.messages.size,0);
  await click('少讲道理');await page.getByRole('dialog').waitFor();await check('compare');
  await click('使用专属版本');
  await click('撤销上次调整');
  await page.locator('[data-rc=undo]').waitFor({state:'hidden'});
  await click('就选 TA');
  const carryNotice=await page.getByRole('dialog').innerText();
  assert.match(carryNotice,/按正式聊天的期限保存，可删除/);
  assert.match(carryNotice,/仅供本次对话前 3 轮接话，不写入长期记忆/);
  await click('带上试聊记录，继续聊');
  await page.locator('#message-form').waitFor();await check('carried');
  const picker=page.locator('#message-form .context-image-picker');
  assert.equal(await picker.count(),1);
  assert.equal((await picker.textContent()).trim(),'','上传图片按钮不应显示模板源码');
  assert.equal(await picker.locator('svg').isVisible(),true);
  const fileChooser=page.waitForEvent('filechooser');
  await picker.click();
  const chooser=await fileChooser;
  assert.equal(await chooser.element().getAttribute('id'),'context-image-file');
  assert.equal(chooser.isMultiple(),true);
  await chooser.setFiles([]);
  assert.equal(store.characters.size,1);assert.equal(store.conversations.size,1);assert.equal(store.messages.size,0);
  assert.equal(calls.filter(c=>c.name.endsWith('/commit')&&c.method==='POST').length,1);
  assert.equal(await page.locator('.role-intro').count(),3);
  await click('调整相处方式');await click('更温柔');await click('确认调整');
  await click('撤销上次调整');await click('继续聊天');
  assert.equal(store.characters.size,1);assert.equal(await page.locator('.role-intro').count(),3);
  const composer=page.locator('#message-form [name="message"]');
  await composer.fill('陪我走走吧');await click('发送');
  await page.getByText('那就一起走走吧。',{exact:true}).first().waitFor();
  assert.deepEqual(formalReviews,['INPUT','OUTPUT']);
  assert.equal(store.messages.size,2);
  assert.equal(await page.locator('.role-intro').count(),3);
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('[data-action=role-intro-delete]').first().click();
  await page.waitForFunction(()=>document.querySelectorAll('.role-intro').length===2);
  assert.equal(store.messages.size,2);
});
test('只有授权后的描述可生成，正式聊天前必须确认创作权利',async t=>{
  const {page,click,check,store}=await localApp(t);
  await page.getByLabel('描述你心中的 TA',{exact:true}).fill('想认识一位温柔的花店店主');
  await click('帮我找找');await click('按描述生成全新角色');
  await click('同意并继续');await click('确认并预览');
  await page.locator('.preview').waitFor();await check('generated');
  await click('开始聊天');await click('同意并继续');assert.equal(store.characters.size,0);
  await page.getByRole('checkbox').check();await click('同意并继续');
  await page.locator('#message-form').waitFor();
  assert.equal([...store.characters.values()][0].name,'小棠');
  assert.equal(await page.locator('.role-intro').count(),1);
});
test('自定义手填名字不会被生成覆盖，试聊后重新开始不携带旧文字',async t=>{
  const {page,click,check,store}=await localApp(t,{width:320,height:620});
  await click('自定义专属角色');await check('custom');
  await page.locator('[data-field="form.name"]').fill('小柒');
  await page.getByLabel('角色描述',{exact:true}).fill('杭州花店店主，喜欢猫。');
  await click('AI 帮我完善');await click('同意并继续');await click('采用这些设定');
  assert.equal(await page.locator('[data-field="form.name"]').inputValue(),'小柒');
  await click('预览我的角色');await page.locator('.preview').waitFor();await check('preview');
  await click('先试聊');await page.getByRole('checkbox').check();await click('同意并继续');
  await page.getByLabel('试聊消息',{exact:true}).fill('只在试聊里提到的小秘密');
  await click('发送');await page.getByText('你想聊聊吗？',{exact:true}).waitFor();
  await check('trial');await click('就选 TA');await click('从新的开场白开始');
  await page.locator('#message-form').waitFor();
  assert.equal([...store.characters.values()][0].name,'小柒');
  assert.equal(await page.locator('.role-intro').count(),1);
  assert.equal(await page.getByText('只在试聊里提到的小秘密').count(),0);
});


test('首次进入时补完告知与年龄门槛后重读服务端，不误进旧模板页',async t=>{
  const home=fixture();delete home.role_creation;delete home.character_management;
  home.notices[0]={notice_id:'n1',notice_version:'v1',state:'REQUIRED'};
  home.age={status:'AGE_UNVERIFIED',reason_codes:[]};
  const {page,calls}=await site(t,{home,respond:call=>{
    if(call.name==='/required-notices/n1/displayed'){
      home.notices[0].state='DISPLAYED';return {};
    }
    if(call.name==='/required-notices')return {notices:home.notices};
    if(call.name==='/age/declarations'){
      home.age.status='AGE_PASS';home.role_creation={...features};
      home.character_management=fixture().character_management;return {};
    }
    if(call.name==='/age/status')return {age:home.age};
  }});
  await page.locator('[data-notice-check]').check();
  await page.locator('[data-action="submit-notices"]').click();
  await page.locator('[name="birth_date"]').fill('1990-01-01');
  await page.locator('#age-form').evaluate(form=>form.requestSubmit());
  await page.getByLabel('描述你心中的 TA',{exact:true}).waitFor();
  assert.equal(calls.filter(c=>c.name==='/home-bootstrap').length,2);
  assert.ok(calls.findIndex(c=>c.name==='/role-catalog')>calls.findIndex(c=>c.name==='/age/declarations'));
});

test('描述匹配选择改编，取消不入库，确认后保留官方身份并完成直达',async t=>{
  const {page,click,check,store}=await localApp(t);
  await page.getByLabel('描述你心中的 TA',{exact:true}).fill('耐心听我说话，喜欢读书的男生');
  await click('帮我找找');await page.locator('.suggestion').first().waitFor();await check('matches');
  const name=await page.locator('.suggestion .who b').first().textContent();
  await click('按描述调整');await click('同意并继续');
  await click('再改改');
  assert.equal(store.characters.size,0);
  await click('按描述调整');await click('使用专属版本');
  await page.locator('.preview').waitFor();
  assert.equal(await page.locator('.nameRow h2').textContent(),name);
  await click('开始聊天');await page.getByRole('checkbox').check();await click('同意并继续');
  await page.locator('#message-form').waitFor();assert.equal(store.characters.size,1);
});
test('OC 待审时不可创建，重新载入可查看审核状态',async t=>{
  const {page,click,store,calls}=await localApp(t);
  await click('自定义专属角色');await click('导入 OC');
  await page.locator('[data-field=source]').fill('背景：住在江边的书店店主。\n年龄：29岁\n关系：老朋友\n性格：耐心而温和');
  await page.locator('[data-field=ocRights]').check();
  await click('提交权利审核');await page.getByRole('heading',{name:'审核中'}).waitFor();
  assert.equal(await page.locator('[data-rc="openOC"]').count(),0);
  await page.reload();await click('继续上次创建');
  await page.locator('[data-rc="import:0"]').click();
  await page.getByRole('heading',{name:'审核中'}).waitFor();
  assert.equal(calls.some(c=>c.name==='/role-drafts'&&c.method==='POST'),false);
  assert.equal(store.characters.size,0);
  // Simulate a completed staff review in this isolated test store only.
  const review=[...store.contentRightsReviews.values()][0];
  review.state='APPROVED';
  await click('刷新进度');await click('查看设定');
  const approvals=page.getByRole('checkbox');
  await approvals.first().waitFor();assert.equal(await approvals.count(),4);
  await click('确认设定并预览');
  assert.equal(calls.some(c=>c.method==='PATCH'),false);
  for(const item of await approvals.all())await item.check();
  await click('确认设定并预览');
  await page.locator('.rcSheet [data-field="form.name"]').fill('小芙');
  await click('确认并预览');await click('同意并继续');
  await page.locator('.preview').waitFor();
  await click('开始聊天');await page.locator('#message-form').waitFor();
  assert.equal([...store.characters.values()][0].name,'小芙');
});
test('关闭 OC 导入时保留手填入口和旧审核进度，已批准的草稿仅供查看',async t=>{
  const {page,click,api,store,calls,rc}=await localApp(t);
  const approved=await api('/characters/imports',{source_text:'年龄：29岁\n性格：耐心\n关系：朋友',original_or_authorized:true});
  store.contentRightsReviews.get(approved.content_rights_review.review_id).state='APPROVED';
  await api('/role-drafts',{origin:'oc',import_ref:approved.oc_import.import_id});
  rc.ocImport=false;
  await page.reload();await click('继续上次创建');
  await page.locator('[data-rc="import:0"]').click();
  await page.getByRole('heading',{name:'审核通过'}).waitFor();
  assert.equal(await page.locator('[data-rc=openOC]').count(),0);
  await click('返回选人');await click('继续上次创建');
  await page.locator('[data-rc="resume:0"]').click();
  await page.getByRole('dialog').getByText('耐心',{exact:true}).waitFor();
  assert.equal(await page.locator('[data-rc=confirmOC],[data-rc=start],[data-rc=trial]').count(),0);
  await click('关闭');
  await click('自定义专属角色');
  await page.getByLabel('角色描述',{exact:true}).waitFor();
  assert.equal(await page.locator('[data-rc=oc]').count(),0);
  await page.getByLabel('角色描述',{exact:true}).fill('人物背景'+('山'.repeat(460)));
  await click('预览我的角色');
  await page.getByRole('heading',{name:'补齐预览设定'}).waitFor();
  assert.equal(await page.locator('[data-rc=ocBrief]').count(),0);
  assert.equal(calls.some(c=>c.method==='POST'&&['/role-drafts','/characters/imports'].includes(c.name)),false);
});
test('首次官方直达只请求文字授权，试听互斥且不发送内容到模型',async t=>{
  const {page,click,calls,store}=await localApp(t,{text:false,width:402,height:874});
  await click('听周叙的开场白');await click('听知秋的开场白');
  assert.equal(await page.locator('[data-playing]').count(),1);
  await click('换一批');await page.locator('[data-playing]').waitFor({state:'detached'});
  await click('换一批');await click('认识周叙');await click('开始聊天');
  assert.equal(await page.getByRole('checkbox').count(),0);
  await click('同意并继续');await page.locator('#message-form').waitFor();
  assert.equal(store.characters.size,1);
  assert.equal(calls.filter(c=>c.name==='/privacy/companion-features'&&c.method==='POST').length,1);
  assert.equal(calls.filter(c=>c.name==='/privacy/role-creation'||c.name==='/role-proposals').length,0);
});
test('慢音频未就绪时可换人和换批，迟到的播放错误不影响新页面',async t=>{
  const {page,click}=await localApp(t);
  await page.getByRole('button',{name:'听周叙的开场白'}).waitFor();
  await page.evaluate(()=>{
    window.pendingAudio=[];
    window.Audio=class {
      play(){return new Promise((_,reject)=>window.pendingAudio.push({audio:this,reject}))}
      pause(){this.paused=true}
    };
  });
  await click('听周叙的开场白');await click('听知秋的开场白');
  assert.equal(await page.locator('[data-playing]').getAttribute('aria-label'),'听知秋的开场白');
  await click('换一批');
  await page.locator('[data-playing]').waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>{
    for(const request of window.pendingAudio)request.reject(new Error('synthetic cancellation'));
    return window.pendingAudio.map(({audio})=>audio.paused);
  }),[true,true]);
  assert.equal(await page.locator('[data-rc-status]').innerText(),'');
});
test('调校关闭时预览和试聊均不提供发起调校的入口',async t=>{
  const {page,click}=await localApp(t,{flags:{adjustment:false}});
  await click('认识周叙');await page.locator('.preview').waitFor();
  assert.equal(await page.locator('[data-rc=refine]').count(),0);
  await click('先试聊');await page.getByLabel('试聊消息',{exact:true}).waitFor();
  assert.equal(await page.locator('[data-rc=refine],[data-rc^="tune:"]').count(),0);
});
test('已确认的正式调整在开关关闭后仍可撤销，不能再申请新调整',async t=>{
  const {page,click,rc,calls}=await localApp(t);
  await click('认识周叙');await click('开始聊天');await page.locator('#message-form').waitFor();
  await click('调整相处方式');await click('更温柔');await click('确认调整');
  await click('继续聊天');
  rc.accounts=['not-in-rollout'];
  await page.reload();
  await page.locator('.apricot-nav [data-action=back-chat]').click();
  await click('查看相处调整');
  await page.getByRole('button',{name:'撤销上次调整'}).waitFor();
  assert.equal(await page.locator('[data-rc^="tune:"],[data-rc=tuneText]').count(),0);
  await click('撤销上次调整');await click('继续聊天');
  assert.equal(calls.filter(c=>c.name.endsWith('/undo')).length,1);
});
test('新模型远端调校先展示用途，拒绝文字授权不请求候选，同意后按 V2 提交',async t=>{
  const {page,click,calls}=await localApp(t,{text:false,flags:{dialogueModel:'kimi-k3',
    generate:async()=>({text:JSON.stringify({schema:'role-patch.v1',changes:[{field:'tone',op:'set',value:'gentle'}],
      preview:'我在这里。',unresolved:[]})})}});
  async function begin(){
    await click('调整 TA');await page.locator('[data-field=instruction]').fill('希望说话温柔一些');
    await click('预览变化');
  }
  await click('认识周叙');await begin();
  const dialog=page.getByRole('dialog');
  await page.getByText('允许创作辅助与审核',{exact:true}).waitFor();
  assert.match(await dialog.innerText(),/通义/);
  assert.match(await dialog.innerText(),/Kimi K3/);
  await click('同意并继续');
  await page.getByText('开启文字聊天',{exact:true}).waitFor();
  assert.match(await dialog.innerText(),/Kimi K3/);
  await click('关闭');
  assert.equal(calls.filter(c=>c.name==='/role-proposals').length,0);
  assert.equal(calls.filter(c=>c.name==='/privacy/companion-features'&&c.method==='POST').length,0);
  await begin();await click('同意并继续');
  await page.locator('[data-rc=apply]').waitFor();
  assert.equal(calls.find(c=>c.name==='/privacy/companion-features'&&c.method==='POST')?.body.version,'bailian-kimi-tencent-v2');
  assert.equal(calls.filter(c=>c.name==='/role-proposals').length,1);
});
test('首次正式调校授权变更只更新授权代次，按新版本请求预览',async t=>{
  const {page,click,calls}=await localApp(t,{flags:{
    generate:async()=>({text:JSON.stringify({schema:'role-patch.v1',changes:[{field:'tone',op:'set',value:'gentle'}],
      preview:'我在这里。',unresolved:[]})})}});
  await click('认识周叙');await click('开始聊天');await page.locator('#message-form').waitFor();
  await click('调整相处方式');
  await page.locator('[data-field=instruction]').fill('希望说话温柔一些');
  await click('预览变化');await click('同意并继续');
  await page.getByRole('button',{name:'确认调整',exact:true}).waitFor();
  assert.equal(calls.filter(c=>c.name==='/role-proposals').length,1);
});
test('只有草稿的账号退回只读，创建页仍可进入数据中心撤权并保留未提交文字',async t=>{
  const {page,click,api,rc,calls}=await localApp(t);
  const grant=await api('/privacy/role-creation');
  await api('/privacy/role-creation',{version:grant.version,enabled:true});
  const d=await api('/role-drafts',{origin:'custom',description:'本地的草稿'});
  Object.assign(rc,{enabled:false,readExisting:true});
  await page.reload();
  const input=page.locator('#character-form [name=character_name]');
  await input.fill('小竹');
  await page.locator('#character-form [data-action=open-data]').click();
  page.once('dialog',dialog=>dialog.accept());
  await click('关闭创作辅助与审核');
  await page.locator('[data-action=revoke-role-creation]').waitFor({state:'hidden'});
  assert.equal((await api('/privacy/role-creation')).enabled,false);
  assert.equal((await api('/role-drafts/'+d.draft_id)).description,'本地的草稿');
  await page.locator('[data-action=back-chat]').first().click();
  assert.equal(await input.inputValue(),'小竹');
  assert.equal(calls.some(c=>c.name==='/characters'&&c.method==='POST'),false);
});
test('保留旧角色但无新角色展示数据时，只读开关仍支持从数据中心撤权',async t=>{
  const {page,click,api,rc,store}=await localApp(t);
  const grant=await api('/privacy/role-creation');
  await api('/privacy/role-creation',{version:grant.version,enabled:true});
  await click('认识周叙');await click('开始聊天');await page.locator('#message-form').waitFor();
  store.roleCreationAccounts.get('acct_dev_alice').presentations.clear();
  Object.assign(rc,{enabled:false,readExisting:true});
  await page.reload();
  await page.locator('.apricot-nav [data-action=open-profile]').click();
  await page.locator('[data-action=open-data]').first().click();
  page.once('dialog',dialog=>dialog.accept());
  await click('关闭创作辅助与审核');
  await page.locator('[data-action=revoke-role-creation]').waitFor({state:'hidden'});
  assert.equal((await api('/privacy/role-creation')).enabled,false);
});
test('旧页面放弃试聊遇到另一端确认的新偏好时提示重读，不覆盖、不自动重试',async t=>{
  const {page,click,api,calls}=await localApp(t);
  await click('认识周叙');await click('先试聊');await click('回到角色预览');
  const draft=(await api('/role-drafts')).items[0];
  const path='/role-drafts/'+draft.draft_id;
  const {base_versions}=await api(path);
  const q=await api('/role-proposals',{kind:'tune',target:{draft_id:draft.draft_id},base_versions,instruction:'少讲道理'});
  const applied=await api('/role-proposals/'+q.proposal_id+'/apply',{base_versions,accepted_paths:['advice']});
  assert.equal(applied.fields.advice,'less');
  await click('返回');await click('确认离开');
  await page.getByRole('button',{name:'读取最新版本'}).waitFor();
  assert.equal((await api(path)).fields.advice,'less');
  const sent=calls.filter(c=>c.method==='DELETE');
  assert.equal(sent.length,1);
  assert.equal(sent[0].body.draft_rev,draft.rev);
  await click('读取最新版本');
  await page.getByRole('button',{name:'撤销调整'}).waitFor();
  assert.equal(calls.filter(c=>c.method==='DELETE').length,1);
});
test('老用户从聊天顶部的名字创建新角色，保留旧角色且不会提前提交',async t=>{
  const home=fixture();
  home.character_management.available_slots=2;
  home.characters=[{name:'小禾',character_id:'existing',status:'ACTIVE'}];
  home.character=home.characters[0];
  home.conversation={conversation_id:'existing-chat',character_id:'existing'};
  const {page,calls}=await site(t,{home,width:375});
  await page.locator('.apricot-nav [data-action="back-chat"]').click();
  const name=page.getByRole('button',{name:'切换角色，当前小禾'});
  assert.equal(await name.innerText(),'小禾');
  assert.equal(await page.locator('.composer .context-image-picker').innerText(),'');
  await name.click();
  assert.equal(await page.locator('#character-picker-dialog .apricot-chat-menu-items button').first().getAttribute('data-action'),'add-character');
  await page.getByRole('button',{name:'创建新角色',exact:true}).click();
  await page.getByRole('button',{name:'认识周叙'}).waitFor();
  assert.ok(await page.getByRole('button',{name:'帮我找找'}).isVisible());
  assert.ok(await page.getByRole('button',{name:'自定义专属角色'}).isVisible());
  assert.equal(calls.some(c=>c.method!=='GET' && c.name.startsWith('/role-')),false);
});

test('名额用完时不允许新增，原有聊天仍能切换',async t=>{
  const home=fixture();
  home.character_management.available_slots=0;
  home.characters=['周叙','汐','林屿'].map((name,i)=>({name,character_id:'role-'+i,status:'ACTIVE'}));
  home.character=home.characters[0];
  home.conversation={conversation_id:'v1',character_id:'role-0'};
  const {page,calls}=await site(t,{home});
  await page.locator('.apricot-nav [data-action="back-chat"]').click();
  await page.locator('[data-action="open-character-picker"]').click();
  assert.equal(await page.locator('[data-action="add-character"]').count(),0);
  assert.equal(await page.locator('[data-action="select-character"]').count(),3);
  assert.match(await page.locator('#character-picker-dialog').innerText(), /已满.*3.*3/);
  assert.equal(await page.locator('#character-picker-dialog button').filter({hasText:/归档|恢复|删除/}).count(),0);
  assert.equal(calls.some(c=>c.name.startsWith('/role-')),false);
});

async function archivePicker(t,{active=3,reject,archived=true}={}){
  const home=fixture();
  const roles=['周叙','汐','林屿','苏禾'].map((name,i)=>({name,character_id:'role-'+i,version:i+2}));
  home.characters=roles.slice(0,active);
  const management=home.character_management;
  Object.assign(management,{active_count:active,available_slots:3-active,archive_enabled:true,
    archived_characters:archived?[{...roles[3],status:'ARCHIVED'}]:[]});
  const {page,calls}=await site(t,{home,width:375,height:667,respond:call=>{
    if(call.name==='/home-bootstrap'){
      const id=call.params.get('character_id');
      const selected=id?home.characters.find(c=>c.character_id===id):home.characters[0];
      if(!selected)return {httpStatus:404,error:{code:'RESOURCE_NOT_FOUND'}};
      return {...home,character:{...selected,status:'ACTIVE'},conversation:{conversation_id:'thread-'+selected.character_id,character_id:selected.character_id}};
    }
    const match=call.name.match(/^\/characters\/(role-\d+)\/(archive|restore)$/);
    if(!match)return;
    if(reject)return reject(call);
    const [,id,op]=match;
    const isArchive=op==='archive';
    const source=isArchive?home.characters:management.archived_characters;
    const dest=isArchive?management.archived_characters:home.characters;
    const index=source.findIndex(role=>role.character_id===id);
    if(index<0)return {httpStatus:409,error:{code:'VERSION_CONFLICT'}};
    const [old]=source.splice(index,1);
    const character={...old,version:old.version+1,status:isArchive?'ARCHIVED':'ACTIVE'};
    dest.push(character);
    management.active_count=home.characters.length;
    management.available_slots=3-home.characters.length;
    return {character};
  }});
  await page.locator('.apricot-nav [data-action="back-chat"]').click();
  await page.locator('[data-action="open-character-picker"]').click();
  return {page,calls,dialog:page.locator('#character-picker-dialog'),writes:()=>calls.filter(c=>c.method==='POST')};
}

test('邮箱归档先确认。归档当前角色后重读名额，直接进入三种创建方式',async t=>{
  const {page,dialog,writes}=await archivePicker(t);
  const archive=dialog.getByRole('button',{name:'归档 周叙',exact:true});
  assert.ok(await archive.isVisible());
  assert.equal(await dialog.locator('[data-action="add-character"]').count(),0);
  assert.ok(await dialog.getByRole('button',{name:'恢复 苏禾'}).isDisabled());
  assert.equal(await dialog.getByText(/申请删除/).count(),0);
  let notice;
  page.once('dialog',async d=>{notice=d.message();await d.dismiss()});
  await archive.click();
  assert.match(notice,/周叙.*聊天记录.*保留/);
  assert.match(notice,/活动.*跟进.*停止/);
  assert.equal(writes().length,0);
  page.once('dialog',d=>d.accept());
  await archive.click();
  await dialog.getByRole('button',{name:'创建新角色'}).waitFor();
  assert.equal(writes().length,1);
  assert.equal(writes()[0].name,'/characters/role-0/archive');
  assert.deepEqual(writes()[0].body,{expected_version:2,confirm:true});
  assert.ok(writes()[0].key);
  assert.equal(await dialog.locator('[data-action="select-character"]').count(),2);
  assert.ok(await dialog.getByRole('button',{name:'恢复 周叙'}).isEnabled());
  assert.equal(await page.locator('[data-action="open-character-picker"]').innerText(),'汐');
  await dialog.getByRole('button',{name:'创建新角色'}).click();
  await page.getByRole('button',{name:'认识周叙'}).waitFor();
  for(const name of ['帮我找找','自定义专属角色'])assert.ok(await page.getByRole('button',{name}).isVisible());
  assert.equal(writes().length,1);
});

test('邮箱归档保留最后一个活跃角色，确认恢复后重读原角色',async t=>{
  const {page,dialog,writes}=await archivePicker(t,{active:1});
  assert.equal(await dialog.locator('button:not(:disabled)').filter({hasText:'归档 周叙'}).count(),0);
  const restore=dialog.getByRole('button',{name:'恢复 苏禾'});
  page.once('dialog',d=>d.dismiss());
  await restore.click();
  assert.equal(writes().length,0);
  page.once('dialog',d=>d.accept());
  await restore.click();
  await dialog.locator('[data-action="select-character"][data-character-id="role-3"]').waitFor();
  assert.equal(writes().length,1);
  assert.equal(writes()[0].name,'/characters/role-3/restore');
  assert.deepEqual(writes()[0].body,{expected_version:5,confirm:true});
  assert.ok(writes()[0].key);
  assert.equal(await dialog.getByRole('button',{name:'恢复 苏禾'}).count(),0);
});

test('邮箱归档保留未发送的文字，不因归档切换丢失草稿',async t=>{
  const {page,dialog,writes}=await archivePicker(t);
  await dialog.getByRole('button',{name:'关闭角色选择'}).click();
  const input=page.locator('#message-form [name="message"]');
  await input.fill('暂时不发送');
  await page.locator('[data-action="open-character-picker"]').click();
  let notice;
  page.once('dialog',async d=>{notice=d.message();await d.dismiss()});
  await dialog.getByRole('button',{name:'归档 汐',exact:true}).click();
  assert.match(notice,/未发送/);
  assert.equal(writes().length,0);
  await dialog.getByRole('button',{name:'关闭角色选择'}).click();
  assert.equal(await input.inputValue(),'暂时不发送');
});

test('邮箱归档失败或未收到回执时不释放名额，只读刷新不重发',async t=>{
  for(const reject of [()=>null,()=>({httpStatus:409,error:{code:'VERSION_CONFLICT'}}),()=>({character:{character_id:'wrong'}})]){
    const {page,dialog,writes}=await archivePicker(t,{reject});
    page.once('dialog',d=>d.accept());
    await dialog.getByRole('button',{name:'归档 汐',exact:true}).click();
    await dialog.getByRole('alert').waitFor();
    assert.equal(await dialog.locator('[data-action="add-character"]').count(),0);
    await dialog.getByRole('button',{name:'刷新角色列表'}).click();
    await dialog.getByRole('button',{name:'归档 汐',exact:true}).waitFor();
    assert.equal(writes().length,1);
    assert.equal(await dialog.locator('[data-action="select-character"]').count(),3);
  }
});

test('快捷调整可按需授权后用同一句对照，应用后新轮次变化，撤销不删消息',async t=>{
  const {page,click,calls,check}=await localApp(t);
  await click('认识周叙');await click('先试聊');
  const input=page.getByLabel('试聊消息',{exact:true});
  await input.fill('工作有点累');await click('发送');await page.getByText('你想聊聊吗？',{exact:true}).waitFor();
  await click('少讲道理');await click('用上一句对比');await click('同意并继续');
  await page.getByText('同一句话，调整后可能这样回应',{exact:true}).waitFor();
  assert.equal(await page.locator('.compareSample .self').innerText(),'工作有点累');
  await check('compare-sample');
  await click('使用专属版本');await page.locator('[data-rc=undo]').waitFor();
  await input.fill('现在还不想说');await click('发送');await page.getByText('那一下挺难受吧。',{exact:true}).waitFor();
  await click('撤销上次调整');await page.locator('[data-rc=undo]').waitFor({state:'hidden'});
  assert.equal(await page.locator('.messages article').count(),5);
  assert.equal(calls.filter(c=>c.name==='/role-proposals').length,2);
  await click('回到角色预览');await click('继续试聊');
  await page.locator('.messages article').first().waitFor();
  assert.equal(await page.locator('.messages article').count(),5);
  await click('回到角色预览');await click('返回');await click('确认离开');
  await page.getByRole('button',{name:'认识周叙'}).waitFor();
  assert.ok(calls.some(c=>c.method==='DELETE'&&c.body.discard_adjustments===true));
});


test('预览更换形象后返回可放弃，恢复后可明确保存并重新进入',async t=>{
  const {page,click,api}=await localApp(t);
  await click('认识周叙');await page.locator('.preview').waitFor();
  const portrait=page.locator('.preview .landscape img');
  const initial=await portrait.getAttribute('src');
  async function change(){
    await click('换形象');
    await page.locator('[data-rc^="chooseArt:"]:not(.checked)').first().click();
    await page.locator('.rcSheet').waitFor({state:'hidden'});
    assert.notEqual(await portrait.getAttribute('src'),initial);
  }
  await change();
  await click('返回');await click('关闭');
  assert.notEqual(await portrait.getAttribute('src'),initial);
  await click('返回');await click('确认离开');
  await click('继续上次创建');await page.locator('[data-rc="resume:0"]').click();
  assert.equal(await portrait.getAttribute('src'),initial);
  await change();const saved=await portrait.getAttribute('src');
  await click('保存草稿');await page.getByText('已保存，24 小时内可继续').waitFor();
  await click('返回');await page.getByRole('button',{name:'认识周叙'}).waitFor();
  const drafts=await api('/role-drafts');
  assert.equal(drafts.items.length,1);
  await page.reload();await click('继续上次创建');await page.locator('[data-rc="resume:0"]').click();
  assert.equal(await portrait.getAttribute('src'),saved);
});
test('冲突时只查看服务端已确认的历史取舍，不做第二次提交',async t=>{
  const {page,click,calls,api,store}=await localApp(t);
  await click('认识周叙');await click('先试聊');
  await page.getByLabel('试聊消息',{exact:true}).fill('一件小事');
  await click('发送');await page.getByText('你想聊聊吗？',{exact:true}).waitFor();
  await click('就选 TA');
  const d=(await api('/role-drafts')).items[0],path='/role-drafts/'+d.draft_id;
  const {rev,opening_ref,rehearsal:r}=await api(path);
  const result=await api(path+'/commit',{expected_rev:rev,mode:'fresh',opening_ref,rehearsal_ref:{id:r.rehearsal_id,version:r.version},declarations:[]});
  assert.equal(result.status,'COMMITTED');
  await click('带上试聊记录，继续聊');
  await page.getByText('其他设备已选择新的开场白，未带入试聊记录。',{exact:true}).waitFor();
  await click('进入正式聊天');await page.locator('#message-form').waitFor();
  assert.equal(await page.locator('.role-intro').count(),1);
  assert.equal(store.characters.size,1);
  assert.equal(calls.filter(c=>c.name.endsWith('/commit')&&c.method==='POST').length,1);
});
test('双页签弱网确认冲突：新端回执延迟后丢失，旧端不能覆盖历史选择或重复消费',async t=>{
  const stale=await localApp(t);
  const {api,store,replies}=stale;
  await stale.click('认识周叙');await stale.click('先试聊');
  const message='路上看到一只橘猫。';
  await stale.page.getByLabel('试聊消息',{exact:true}).fill(message);
  await stale.click('发送');await stale.page.getByText('你想聊聊吗？',{exact:true}).waitFor();
  await stale.click('就选 TA');
  await stale.page.getByRole('button',{name:'带上试聊记录，继续聊'}).waitFor();
  const drafts=(await api('/role-drafts')).items;
  assert.equal(drafts.length,1);
  const path='/role-drafts/'+drafts[0].draft_id+'/commit';
  const usage=()=>[...store.roleCreationAccounts.get('acct_dev_alice').usage.values()]
    .map(({rehearsal,rehearsal_reserved,external_calls})=>({rehearsal,rehearsal_reserved,external_calls}));
  const initial=usage();
  assert.equal(initial.length,1);assert.equal(initial[0].rehearsal,1);
  assert.equal(initial[0].rehearsal_reserved,0);assert.ok(initial[0].external_calls>0);

  // Both pages use the same live loopback service, but separate Chrome contexts.
  // Hold only the response, after the server has accepted the fresh start.
  const accepted=Promise.withResolvers(),release=Promise.withResolvers();
  const current=await site(t,{respond:async call=>{
    const result=await stale.respond(call);
    if(call.name===path&&call.method==='POST'){
      accepted.resolve(result);
      await release.promise;
      return null; // site aborts the response, forcing a receipt lookup
    }
    return result;
  }});
  assert.notEqual(stale.page.context(),current.page.context());
  current.page.setDefaultTimeout(5500);
  const outcomes=[];
  stale.page.on('response',r=>{if(r.url().endsWith(path))outcomes.push([r.request().method(),r.status()])});
  let receipt;
  try{
    await current.click('继续上次创建');await current.page.locator('[data-rc="resume:0"]').click();
    await current.click('继续试聊');
    await current.page.getByText(message,{exact:true}).waitFor();
    await current.click('就选 TA');await current.click('从新的开场白开始');
    receipt=await Promise.race([accepted.promise,require('node:timers/promises').setTimeout(5500,null,{ref:false})]);
    assert.equal(receipt?.httpStatus,201);assert.equal(receipt.mode,'fresh');
    await stale.click('带上试聊记录，继续聊');
    await stale.page.getByText('其他设备已选择新的开场白，未带入试聊记录。',{exact:true}).waitFor();
    assert.deepEqual(outcomes,[['POST',409],['GET',200]]);
    assert.equal(current.calls.some(c=>c.name===path&&c.method==='GET'),false);
  }finally{release.resolve()}
  await stale.click('进入正式聊天');
  for(const tab of [stale,current]){
    await tab.page.locator('#message-form').waitFor();
    await tab.page.locator('.role-intro').first().waitFor();
    assert.equal(await tab.page.locator('.role-intro').count(),1);
    assert.equal(await tab.page.getByText(message,{exact:true}).count(),0);
    assert.deepEqual(tab.calls.filter(c=>c.name===path).map(c=>c.method),['POST','GET']);
  }
  const saved=await api(path);
  assert.equal(saved.commit_id,receipt.commit_id);assert.equal(saved.mode,'fresh');assert.equal(saved.carried_turns,0);
  assert.equal(store.characters.size,1);assert.equal(store.conversations.size,1);assert.equal(store.messages.size,0);
  assert.deepEqual(replies,[message]);assert.deepEqual(usage(),initial);
  assert.equal([...stale.calls,...current.calls].filter(c=>c.method==='POST'&&c.name.endsWith('/turns')).length,1);
});
test('读回账号中的创作辅助授权，主动关闭需要确认，回到聊天不影响已存消息',async t=>{
  const {page,click,api}=await localApp(t);
  const grant=await api('/privacy/role-creation');
  assert.equal((await api('/privacy/role-creation',{enabled:true,version:grant.version})).enabled,true);
  await click('认识周叙');await click('开始聊天');await page.locator('#message-form').waitFor();
  await page.locator('.apricot-nav [data-action=open-profile]').click();
  await page.locator('[data-action=open-data]').first().click();
  page.once('dialog',d=>d.dismiss());
  await click('关闭创作辅助与审核');
  assert.equal((await api('/privacy/role-creation')).enabled,true);
  page.once('dialog',d=>d.accept());
  await click('关闭创作辅助与审核');
  await page.locator('[data-action=revoke-role-creation]').waitFor({state:'hidden'});
  assert.equal((await api('/privacy/role-creation')).enabled,false);
  await page.reload();
  await page.locator('.apricot-nav [data-action=back-chat]').click();
  await page.locator('.role-intro').waitFor();
});


test('已有正式对话但文字授权已撤回，快捷调整不附带任何旧消息引用',async t=>{
  const home=fixture();
  home.features.text=false;
  home.character={name:'周叙',character_id:'existing-1'};
  home.conversation={conversation_id:'old-c',character_id:'existing-1'};
  home.characters=[home.character];
  home.messages=[{actor:'USER',text:'旧会话文字',message_id:'old-user-msg',conversation_id:'old-c'}];
  const {page,calls,click}=await site(t,{home,respond:({name})=>{
    if(name.endsWith('/adjustment-state'))return {fields,base_versions:{ext_rev:0}};
    if(name==='/role-proposals')return {proposal_id:'p',changes:[{field:'tone',op:'set',value:'gentle'}],preview:'先歇会儿。',preview_source:'example'};
  }});
  await page.locator('.apricot-nav [data-action=back-chat]').click();
  await click('调整相处方式');await click('更温柔');await page.locator('[data-rc=apply]').waitFor();
  const proposal=calls.find(c=>c.name==='/role-proposals');
  assert.equal(Object.hasOwn(proposal.body,'sample_ref'),false);
  assert.equal(await page.locator('[data-rc=compare]').count(),0);
  assert.equal(JSON.stringify(proposal.body).includes('旧会话文字'),false);
});
test('试聊权益拦截展示系统响应，未发送普通回复也不展示提交按钮',async t=>{
  const {page,click,store,replies}=await localApp(t);
  await click('认识周叙');await click('先试聊');
  await page.getByLabel('试聊消息',{exact:true}).fill('我今年只有16岁');
  await click('发送');await page.getByRole('dialog').getByText(/年龄页面完成复核/).waitFor();
  assert.equal(replies.length,0);
  assert.equal(await page.getByRole('button',{name:'就选 TA'}).count(),0);
  assert.equal(store.characters.size,0);
});


test('试聊持续运行 2.4 秒时自动等待，不能提前要求手动查询或重复提交',async t=>{
  let generations=0;
  const {page,click,calls}=await localApp(t,{flags:{generate:async()=>{
    generations++;
    await new Promise(resolve=>setTimeout(resolve,2400));
    return {text:JSON.stringify({schema:'reply-preview.v1',lines:['想听听你今天的故事。']})};
  }}});
  await click('认识周叙');await click('先试聊');
  await page.getByLabel('试聊消息',{exact:true}).fill('今天有件小事想告诉你');
  const polls=[];
  page.on('response',response=>{
    if(response.url().includes('/role-operations/'))polls.push(response);
  });
  const submitted=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/turns'));
  await click('发送');
  assert.equal((await submitted).status(),202);
  // The real operation API keeps reporting RUNNING with a 500 ms polling hint
  // while the local generator is busy. Multiple replies do not imply UNKNOWN.
  await new Promise(resolve=>setTimeout(resolve,2000));
  const pending=await Promise.all(polls.map(response=>response.json()));
  t.diagnostic('2 秒内收到 '+pending.filter(op=>op.phase==='RUNNING').length+' 次 RUNNING');
  assert.ok(pending.length>0&&pending.every(op=>op.phase==='RUNNING'&&op.retry_after_ms===500));
  const query=page.getByRole('button',{name:'查询结果',exact:true});
  assert.equal(await query.isVisible(),false,'正常运行中的试聊不应在第 2 秒要求用户查询结果');
  await page.getByText('想听听你今天的故事。',{exact:true}).waitFor();
  assert.equal(await query.isVisible(),false);
  assert.equal(calls.filter(c=>c.method==='POST'&&c.name.endsWith('/turns')).length,1);
  assert.equal(generations,1);
  assert.equal(await page.locator('.messages article').count(),3);
});

test('试聊送达但回执丢失时按相同幂等键查询，未知结果不重复发送',async t=>{
  const {page,click,calls,replies}=await localApp(t,{loseTurn:true});
  await click('认识周叙');await click('先试聊');
  await page.getByLabel('试聊消息',{exact:true}).fill('今天累啦');
  await click('发送');await page.getByText('正在确认上一条结果',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('dialog').isVisible(),true);
  await click('查询结果');await page.getByText('你想聊聊吗？',{exact:true}).waitFor();
  const turns=calls.filter(c=>c.method==='POST'&&c.name.endsWith('/turns'));
  assert.equal(turns.length,1);assert.ok(turns[0].key);
  const lookup=calls.find(c=>c.name==='/role-operations/lookup');
  assert.equal(lookup.key,turns[0].key);assert.equal(lookup.params.get('path'),turns[0].name);
  assert.equal(replies.length,1);
  assert.equal(await page.locator('.messages article').count(),3);
});

test('原有角色首页没有预取角色目录、试听或模型请求，记录本地首屏中位数',async t=>{
  const home=fixture();
  home.character={name:'旧角色',character_id:'existing'};
  home.characters=[home.character];home.conversation={conversation_id:'existing-conversation',character_id:'existing'};
  const publicBundle=path.join(root,'output/memory-v31-release-6cf69a0e/web');
  const oldHome={...home};delete oldHome.role_creation;
  const baseline=await site(t,{bundle:publicBundle,home:oldHome});
  const candidate=await site(t,{home});
  async function read(site){
    await site.page.reload();
    await site.page.waitForFunction(()=>performance.getEntriesByName('role-home-ready').length===1);
    return site.page.evaluate(()=>Math.round(performance.getEntriesByName('role-home-ready')[0].startTime));
  }
  const samples=[[],[]];
  for(let i=0;i<7;i++){
    for(const index of i%2?[1,0]:[0,1])samples[index].push(await read([baseline,candidate][index]));
  }
  for(const site of [baseline,candidate]){
    assert.equal(site.calls.filter(c=>c.name!=='/home-bootstrap').length,0);
    assert.equal(site.assets.filter(p=>p.startsWith('/assets/role-voices/')).length,0);
  }
  const [a,b]=samples.map(xs=>[...xs].sort((x,y)=>x-y)[3]);
  t.diagnostic('Loopback Chrome, interception disables HTTP cache, home ready ms '+JSON.stringify({samples,publicMedian:a,candidateMedian:b,delta:b-a}));
  assert.ok(b-a<=100,'Local median exceeds the 100 ms guard');
});


test('共享音色也优先播当前官方角色开场，缺少授权录音时禁用试听',async t=>{
  const {page,click}=await site(t,{respond:({name,method})=>{
    const items=catalog.map((item,i)=>({...item,fields:{...item.fields,voice_id:'shared'},audio_id:i<2?String(i):undefined}));
    if(name==='/role-catalog')return {catalog_version:'v1',items,assets:{voices:[{voice_id:'shared',label:'通用音色',audio_id:'0'}]}};
    if(name==='/role-drafts'&&method==='POST'){
      const item=items[1];return {draft_id:'draft-1',rev:1,origin:'official',status:'READY',template_ref:{template_id:item.template_id,revision:1},fields:item.fields};
    }
  }});
  await page.getByRole('button',{name:'认识知秋'}).waitFor();
  assert.equal(await page.locator('.print').nth(2).locator('[data-rc=listen]').isDisabled(),true);
  await click('认识知秋');
  assert.equal(await page.locator('.preview [data-rc=listen]').getAttribute('data-sample'),'1');
  await page.locator('[data-rc=voices]').click();
  await page.getByText(/不改变私聊朗读和通话声音/).waitFor();
});
test('未授权可先手填并保存，刷新后从自定义入口恢复，原字段不被新描述覆盖',async t=>{
  const {page,click,calls}=await localApp(t);
  await click('自定义专属角色');
  await page.getByLabel('角色描述',{exact:true}).fill('花店店主');
  await page.locator('[data-field="form.name"]').fill('小柚');
  await click('预览我的角色');
  await page.getByRole('heading',{name:'补齐预览设定'}).waitFor();
  await click('关闭');await click('保存草稿');
  await page.getByText('已保存，24 小时内可继续').waitFor();
  assert.equal(calls.some(c=>c.name==='/privacy/role-creation'||c.name==='/role-proposals'),false);
  await page.reload();await page.getByRole('button',{name:'认识周叙'}).waitFor();
  await page.getByLabel('描述你心中的 TA',{exact:true}).fill('摄影师');
  await click('自定义专属角色');
  assert.equal(await page.locator('[data-field="form.name"]').inputValue(),'小柚');
  assert.equal(await page.getByLabel('角色描述',{exact:true}).inputValue(),'花店店主');
  await click('带入刚才的描述');await click('使用这段描述');
  assert.equal(await page.getByLabel('角色描述',{exact:true}).inputValue(),'摄影师');
  assert.equal(await page.locator('[data-field="form.name"]').inputValue(),'小柚');
});
