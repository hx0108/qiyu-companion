'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const app=fs.readFileSync(require('node:path').join(__dirname,'../../web/app.js'),'utf8');
const source=app.slice(app.indexOf('function renderSharing(){'),app.indexOf('async function mutateSharing('));
test('sharing selection is explicit, escapes private content and requires source plus recipient',()=>{
 const state={shareView:{token:'t',sources:[{id:'m',text:'<secret>',version:2}],grants:[],sourceId:'',targetId:''},characters:[{character_id:'b',name:'<recipient>',status:'ACTIVE'}]};
 const ctx={state,bearerToken:()=> 't',screen:x=>x,escapeHtml:x=>String(x).replaceAll('<','&lt;').replaceAll('>','&gt;')};vm.createContext(ctx);vm.runInContext(source,ctx);
 let html=ctx.renderSharing();assert.ok(!html.includes('checked'));assert.match(html,/sharing-create" disabled/);assert.ok(!html.includes('<secret>'));
 state.shareView.sourceId='m';html=ctx.renderSharing();assert.match(html,/sharing-create" disabled/);
 state.shareView.targetId='b';html=ctx.renderSharing();assert.ok(!html.includes('sharing-create" disabled'));assert.ok(html.includes('将「&lt;secret&gt;」共享给 &lt;recipient&gt;'));
 state.shareView.token='old';assert.equal(ctx.renderSharing(),'');
});
