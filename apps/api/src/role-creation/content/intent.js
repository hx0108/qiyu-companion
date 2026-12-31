'use strict';

const {parseRules,rank,traits}=require('./match');
const {task,guardProfile,checkShape,malformed}=require('./provider');
const {cleanText}=require('./fields');
const aliases=new Map([['爱读书',/捧卷|书页|翻书|书本/],['温柔',/轻声|柔和|柔声/],['阳光',/小太阳|笑容明亮/],
  ['耐心倾听',/听完|不打断|听个明白/],['幽默',/能逗|会逗|笑话/],['爱画画',/画笔|画布/]]);

async function parseIntent(options) {
  const local=parseRules(options);
  const text=cleanText(options.text,450,'text');
  if (local.clarify.length) return rank(options.catalog,local);
  guardProfile(text);
  const rule='识别未明说的相处偏好，不推测性别、年龄、身份、权限或职业。只提取能定位到原文短语的条件。value 仅限 '+
    traits.map(t=>t[0]).join('、')+'。mode 为 prefer、exclude 或 require。evidence 是原文中从零开始、左闭右开的 UTF-16 索引。返回 {"schema":"match-intent.v1","conditions":[{"field":"trait","mode":"prefer","value":"爱读书","evidence":{"start":0,"end":3}}],"unresolved":[]}。';
  const extra=await task(options,rule,{text},raw=>{
    checkShape(raw,['schema','conditions','unresolved']);
    if (raw.schema!=='match-intent.v1'||!Array.isArray(raw.conditions)||raw.conditions.length>12||
        !Array.isArray(raw.unresolved)||raw.unresolved.length>6) throw malformed();
    const clarify=raw.unresolved.map(t=>cleanText(t,100,'unresolved'));
    const constraints=[];
    for (const c of raw.conditions) {
      checkShape(c,['field','mode','value','evidence']);
      checkShape(c.evidence,['start','end']);
      const {start,end}=c.evidence;
      if (c.field!=='trait'||!['require','exclude','prefer'].includes(c.mode)||
         !Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end>text.length) throw malformed();
      const phrase=text.slice(start,end);
      const trait=traits.find(t=>t[0]===c.value);
      if (!trait||!(trait[1].test(phrase)||aliases.get(c.value)?.test(phrase))) throw malformed();
      if (c.mode==='require'&&!/必须|务必|一定|只能|只要/.test(phrase)) throw malformed();
      if ((c.mode==='exclude')!==/不要|不想|不喜欢|不接受|排除|拒绝|讨厌|别太/.test(phrase)) throw malformed();
      const existing=[...local.constraints,...constraints].find(item=>item.value===c.value);
      if (existing) {
        if ((existing.mode==='exclude')!==(c.mode==='exclude')) clarify.push('存在相互矛盾的偏好，请重新确认');
      } else constraints.push({field:'trait',mode:c.mode,value:c.value,strong:false,evidence:{start,end}});
    }
    return {constraints,clarify};
  });
  return rank(options.catalog,{constraints:[...local.constraints,...extra.constraints],clarify:extra.clarify,needs_model:false});
}
module.exports={parseIntent};
