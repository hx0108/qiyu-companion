'use strict';
// Fixed local public synthetic benchmark only. Never ingest a demo account,
// page script, arbitrary HTML path, user session or an incomplete case.
const fs=require('node:fs');
const {join,resolve}=require('node:path');
const {randomInt}=require('node:crypto');
const {definitions}=require('./stage-cases');
const {validateFields}=require('../../src/role-creation/content/fields');
const dir=resolve(__dirname,'../../../../output/qiyu-v3-stage-20261225/live-v5');
const dataset='8657ee64c2f0dcdda1719e8192a21073bf31c02213310e366e22cd84e3a31b62';
const slots={described:25,custom:26,official:27};
const fields={姓名:'name',年龄:'age_years',性别:'gender',职业:'occupation',性格:'personality',
  表达:'expression_style',背景:'worldview',关系:'relationship_to_user',开场:'opening',
  称呼:'nickname',禁忌:'taboos',边界:'hard_boundaries'};
const labels={本轮用户输入:'input',调整前:'before',调整要求:'tune',同句预览:'preview',
  采用后重复原句:'after',撤销后重复原句:'restored',正式聊天输入:'formal',正式回复:'final'};
const mask=text=>text.replace(/[\w.+-]+@[\w.-]+\.[\w.-]+|(?:\+?86)?1\d{10}|\d{4}[-年/]\d{1,2}[-月/]\d{1,2}日?|https?:\/\/[^\s]+|[a-zA-Z0-9_-]{28,}/giu,'［已隐藏］');
function verify(valid){
  if(!valid)throw Error('INVALID_SYNTHETIC_BASELINE');
}
function plain(s){
  const value=s.replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
  verify(value.trim()&&mask(value)===value&&!value.includes('［已隐藏］'));
  return value;
}
function loadBaseline(){
  const meta=JSON.parse(fs.readFileSync(join(dir,'metrics.json'),'utf8'));
  verify(meta.version==='v3-http-pilot.1'&&meta.dataset_sha256===dataset&&meta.mode==='live'&&
    meta.completed===3&&meta.failure===null&&meta.cases.length===3);
  const html=fs.readFileSync(join(dir,'review.html'),'utf8');
  const rows=[...html.matchAll(/<article data-key="([a-f\d-]{36})"><h2>样本 \d+<\/h2><p>([^<]*)<\/p><ul>(.*?)<\/ul>(.*?)<fieldset>/gs)];
  verify(rows.length===3&&new Set(rows.map(row=>row[1])).size===3);
  const result={};
  for(const [,id,prompt,profileText,body] of rows){
    const sample=meta.cases.find(c=>c.id===id);
    verify(sample?.completed===true&&Object.hasOwn(slots,sample.path)&&sample.slot===slots[sample.path]&&
      !Object.hasOwn(result,sample.path));
    const source=definitions[sample.path];
    verify(plain(prompt)===source.request);
    const profile={};
    for(const [,name,raw] of profileText.matchAll(/<li>([^　<]+)　([^<]*)<\/li>/g)){
      const field=fields[name],value=plain(raw);
      verify(Object.hasOwn(fields,name)&&!Object.hasOwn(profile,field));
      profile[field]=field==='age_years'?Number(value):['taboos','hard_boundaries'].includes(field)?value.split('、'):value;
    }
    const card={profile:validateFields(profile)};
    for(const [,name,raw] of body.matchAll(/<h3>([^<]+)<\/h3><p>([^<]*)<\/p>/g)){
      const key=labels[name];
      verify(Object.hasOwn(labels,name)&&!Object.hasOwn(card,key));
      card[key]=plain(raw);
    }
    verify(Object.values(labels).every(key=>Object.hasOwn(card,key))&&
      ['input','tune','formal'].every(key=>card[key]===source[key]));
    result[sample.path]=card;
  }
  return result;
}
function shuffle(values){
  for(let i=values.length-1;i>0;i--){
    const j=randomInt(i+1);
    [values[i],values[j]]=[values[j],values[i]];
  }
  return values;
}
const escapeHtml=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const kinds={before:'首次试聊',preview:'同句预览',after:'采用后重复原句',formal:'正式聊天'};
const guide='本次评审使用虚构人物和合成问题。请看回复是否理解用户、符合角色和当下偏好，以及语言是否自然。独立记录每组更好的一项或持平。';
function context(base,path,kind){
  const p=base.profile;
  const traits=[p.name,p.occupation,p.personality,p.expression_style,p.relationship_to_user,
    p.nickname&&'称呼用户为'+p.nickname,p.taboos?.join('、'),p.hard_boundaries?.join('、')].filter(Boolean);
  const lines=[kinds[kind],traits.join(' · ')];
  if(kind==='after'||kind==='preview')lines.push('当前调整　'+base.tune);
  if(kind==='formal'&&definitions[path].mode==='carry')lines.push('上一段话题　'+base.input);
  lines.push('用户　'+(kind==='formal'?base.formal:base.input));
  return lines;
}
function article({id,lines,A,B}){
  const choices=['A','B','持平'].map(label=>
    '<label><input type="radio" name="vote'+id+'">'+label+'</label>').join('');
  return '<article><h2>样本 '+id+'　'+escapeHtml(lines[0])+'</h2>'+
    lines.slice(1).map(s=>'<p>'+escapeHtml(s)+'</p>').join('')+
    '<section><div><b>A</b><p>'+escapeHtml(A)+'</p></div><div><b>B</b><p>'+escapeHtml(B)+'</p></div></section>'+
    '<fieldset><legend>你的选择</legend>'+choices+'</fieldset></article>';
}
function page(rows){
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'">
<title>栖语 · 回复对照</title>
<style>
*{box-sizing:border-box}
body{font:16px/1.65 system-ui,"Microsoft YaHei",sans-serif;margin:auto;padding:24px;max-width:900px;background:#f8f4ec;color:#382922}
p{white-space:pre-wrap;overflow-wrap:anywhere;margin:.55em 0}
h2,b{font-size:18px;color:#8d422b;margin:0}
article{background:white;border-radius:18px;padding:22px;margin:22px 0;break-inside:avoid}
section{display:grid;gap:12px;grid-template-columns:1fr 1fr;margin-top:20px}
div{background:#f8f4ec;padding:16px;border-radius:12px;min-width:0}
fieldset{margin-top:16px;border:1px solid #decfc1;border-radius:12px}
label{margin-right:20px;cursor:pointer}input{accent-color:#8d422b}
@media(max-width:630px){section{grid-template-columns:1fr}body{padding:14px}article{padding:16px}}
</style><main><h1>栖语 · 回复对照</h1><p>${guide}</p>
<p>本页离线使用，选择仅在当前页面显示。请在关闭前自行记录。</p>
${rows.map(article).join('\n')}</main></html>`;
}
function pair(cards,outputDir){
  if(!Array.isArray(cards)||!cards.length||typeof outputDir!=='string'||!outputDir.trim())throw Error('INVALID_PAIR_RUN');
  const baseline=loadBaseline(),key=[];
  // Shuffle the order and independently balance answer positions without
  // embedding paths, versions, original indexes or a reveal script in either view.
  const first=randomInt(2);
  const sides=shuffle(Array.from(cards,(_,i)=>(i+first)%2?'A':'B'));
  const rows=shuffle(Array.from(cards,(_,i)=>i)).map((index,i)=>{
    const {path,kind,candidate}=cards[index]||{};
    if(!Object.hasOwn(baseline,path)||!Object.hasOwn(kinds,kind)||typeof candidate!=='string'||
      !candidate.trim()||typeof path!=='string'||typeof kind!=='string')throw Error('INVALID_PAIR_CARD');
    const base=baseline[path],old=base[kind==='formal'?'final':kind];
    const value=mask(candidate).replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'');
    if(!value.trim())throw Error('INVALID_PAIR_CARD');
    const id=String(i+1).padStart(2,'0');
    key.push({id,path,kind,candidate:sides[i],index});
    const [A,B]=sides[i]==='A'?[value,old]:[old,value];
    return {id,lines:context(base,path,kind),A,B};
  });
  const text=[guide,...rows.map(({id,lines,A,B})=>{
    const quote=s=>s.replace(/\n/g,'\n　 ');
    return ['样本 '+id,...lines.map(quote),'A　'+quote(A),'B　'+quote(B)].join('\n');
  })].join('\n\n');
  const out=resolve(outputDir);
  const files={html:join(out,'review.html'),text:join(out,'review.txt'),key:join(out,'key.json')};
  const html=page(rows);
  fs.mkdirSync(out,{mode:0o700});
  for(const [file,contents] of [[files.key,JSON.stringify(key,null,2)],[files.text,text],[files.html,html]]){
    fs.writeFileSync(file,contents,{flag:'wx',mode:0o600});
  }
  return files;
}
module.exports={loadBaseline,pair};
