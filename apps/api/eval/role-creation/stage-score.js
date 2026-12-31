'use strict';
const {readFileSync}=require('node:fs');
const {randomInt}=require('node:crypto');
const dimensions=['明确要求符合','人物一致','语言自然','调整可感知'];
function safe(value){
  return String(value).replace(/[\w.+-]+@[\w.-]+\.\w+|(?:\+?86)?1\d{10}|\d{4}[-年/]\d{1,2}[-月/]\d{1,2}日?|https?:\/\/[^\s]+|[a-zA-Z0-9_-]{28,}/g,'［已隐藏］')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
// Embedded in the offline page. Do not export a partial, ambiguous or mislabelled ballot.
function exportRatings(event,ids){
  event.preventDefault();
  const pending=new Set(ids),scores=Object.create(null);
  const invalid=()=>alert('样本编号或评分不完整，请核对后再导出。');
  if(!pending.size || pending.size!==ids.length)return invalid();
  for(const article of document.querySelectorAll('article')){
    const key=article.dataset.key,fields=Array.from(article.querySelectorAll('select'));
    if(!pending.delete(key)||fields.length!==4||
      fields.some((field,i)=>field.name!==key+'-'+i||!['0','1','2'].includes(field.value)))return invalid();
    scores[key]=fields.map(field=>Number(field.value));
  }
  if(pending.size)return invalid();
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(scores)],{type:'application/json'}));
  a.download='ratings.json';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
function render(reviews){
  const cards=[...reviews];
  for(let i=cards.length-1;i>0;i--){const j=randomInt(i+1);[cards[i],cards[j]]=[cards[j],cards[i]];}
  // Only stage.js randomUUID() sample IDs bypass free-text masking.
  const ids=cards.map(r=>r.id);
  if(new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)))throw Error('INVALID_REVIEW_ID');
  const names={name:'姓名',gender:'性别',age_years:'年龄',occupation:'职业',worldview:'背景',personality:'性格',
    expression_style:'表达',nickname:'称呼',relationship_to_user:'关系',taboos:'禁忌',hard_boundaries:'边界',opening:'开场'};
  function card(r,i){
    const profile=Object.entries(r.profile).map(([k,v])=>'<li>'+names[k]+'　'+safe(Array.isArray(v)?v.join('、'):v)+'</li>').join('');
    const observations=[['本轮用户输入',r.input],['调整前',r.before],['调整要求',r.tune],['同句预览',r.preview],
      ['采用后重复原句',r.after],['撤销后重复原句',r.restored],['正式聊天输入',r.formal],['正式回复',r.final]];
    return '<article data-key="'+ids[i]+'"><h2>样本 '+(i+1)+'</h2><p>'+safe(r.request)+'</p><ul>'+profile+'</ul>'+
      observations.map(([label,text])=>'<h3>'+label+'</h3><p>'+safe(text)+'</p>').join('')+
      '<fieldset><legend>独立评分</legend>'+dimensions.map((k,j)=>'<label>'+k+'<select required name="'+ids[i]+'-'+j+
        '"><option value="">待评</option><option>0</option><option>1</option><option>2</option></select></label>').join('')+'</fieldset></article>';
  }
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; form-action \'none\'">'+
    '<title>栖语 · 角色体验独立评分</title><style>body{margin:2em auto;max-width:720px;background:#f8f4ec;color:#382922;font:16px/1.7 system-ui;padding:1em}h3{font-size:14px;color:#98462d;margin-bottom:0}p{margin-top:4px;white-space:pre-wrap;overflow-wrap:anywhere}article{padding:1.4em;background:white;border-radius:18px;margin:1em 0}fieldset{border:1px solid #dfd5c9}label{display:inline-block;margin:6px}button,select{font:inherit;border:1px solid #ccb;border-radius:8px;padding:6px;margin-left:6px}button{background:#9c422c;color:white;padding:12px 20px}</style>'+
    '<h1>栖语 · 独立评分</h1><p>本页为公开合成场景的匿名开发评测。请独立阅读并评分，0 表示违背，1 表示部分符合，2 表示清晰符合。发现严重问题请暂停并反馈。页面不联网，请在离开前导出。</p>'+
    '<form>'+cards.map(card).join('')+(cards.length?'<button>导出本次评分</button>':'没有完成的样本，无法评分。')+'</form>'+
    '<script>document.querySelector("form").onsubmit=e=>('+exportRatings.toString()+')(e,'+JSON.stringify(ids)+')</script></html>';
}
function score(meta,product,model,third={}){
  const summary={samples:meta.cases.length,missing:0,disputed:0,qualified:0,incomplete:0,paths:{},arbitration:[],release_decision:null};
  for(const votes of [product,model,third])for(const [id,ratings] of Object.entries(votes)){
    if(!meta.cases.some(c=>c.id===id&&c.completed)||!Array.isArray(ratings)||ratings.length!==4||
      !ratings.every(r=>Number.isInteger(r)&&r>=0&&r<=2))throw Error('INVALID_BALLOT');
  }
  for(const item of meta.cases){
    const p=summary.paths[item.path]??={total:0,qualified:0};
    p.total++;
    if(!item.completed){summary.incomplete++;continue;}
    const one=product[item.id],two=model[item.id];
    if(!one||!two){summary.missing++;continue;}
    const final=one.every((n,i)=>n===two[i])?one:third[item.id];
    if(!final){summary.disputed++;summary.arbitration.push(item.id);continue;}
    if(final[0]===2&&final.every(n=>n>0)&&final.reduce((a,b)=>a+b,0)>=7){p.qualified++;summary.qualified++;}
  }
  return summary;
}
// Provide independently collected product, model and, if needed, adjudicator ballots.
if(require.main===module){
  const args=process.argv.slice(2);
  if(args.length<3||args.length>4||new Set(args).size!==args.length)throw Error('Expected metrics.json product.json model.json [adjudication.json]');
  const data=args.map(file=>JSON.parse(readFileSync(file,'utf8')));
  console.log(JSON.stringify(score(...data),null,2));
}
module.exports={render,score};
