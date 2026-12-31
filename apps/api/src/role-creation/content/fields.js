'use strict';

const STYLE_FIELDS = Object.freeze(['reply_length','initiative','actions','advice','sharing','tone']);
const IDENTITY_FIELDS = Object.freeze(['name','age_years','gender','occupation','art_id','voice_id']);
const textLimits = Object.freeze({
  name:15, occupation:32, worldview:500, relationship_to_user:500, personality:500,
  expression_style:500, nickname:18, opening:500
});
const listLimits = Object.freeze({hard_boundaries:[10,200], example_behaviors:[10,200], taboos:[20,40], scenes:[4,500]});
const enums = Object.freeze({
  gender:['male','female','unspecified'], reply_length:['short','balanced','long'],
  initiative:['normal','more','less'], advice:['normal','less'], sharing:['normal','more'],
  tone:['default','gentle','funny']
});
const FIELD_NAMES = Object.freeze([...Object.keys(textLimits),...Object.keys(listLimits),...Object.keys(enums),'actions','age_years','art_id','voice_id']);
const CUSTOM_FIELDS = Object.freeze(FIELD_NAMES.filter(k=>k!=='scenes'));
const ART_IDS = Object.freeze(['original','male-01','male-02','male-03','female-01','female-02','female-03']);

const error = (status,code,message,details={}) => Object.assign(new Error(message),{status,code,details});
const slug = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype,null].includes(Object.getPrototypeOf(value));
function invalid(field) {
  throw error(400,'VALIDATION_ERROR','请检查角色资料的格式和长度',{field});
}
function cleanText(value,max,field,empty=false) {
  if (typeof value !== 'string' || value.length>max || (!empty && !value.trim()) ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) || !value.isWellFormed()) invalid(field);
  return value.trim();
}

// This only checks structure unless authority-scoped art_ids and voices are supplied.
// Voice selections do not authorize synthesis or set character_voice_bindings.
function validateFields(fields,{partial=false,art_ids,voices,readLegacy=false}={}) {
  if (!object(fields)) invalid('fields');
  const out={};
  for (const [field,value] of Object.entries(fields)) {
    if (!FIELD_NAMES.includes(field)) invalid('fields');
    if (Object.hasOwn(textLimits,field)) {
      const max=readLegacy && field==='name'?80:readLegacy && field==='nickname'?40:textLimits[field];
      out[field]=cleanText(value,max,field,true);
    } else if (Object.hasOwn(listLimits,field)) {
      const [count,limit]=listLimits[field];
      if (!Array.isArray(value) || value.length>count || (field==='scenes' && value.length!==count)) invalid(field);
      out[field]=Array.from(value,x=>cleanText(x,limit,field));
    } else if (Object.hasOwn(enums,field)) {
      if (!enums[field].includes(value)) invalid(field);
      out[field]=value;
    } else if (field==='age_years') {
      if (!Number.isSafeInteger(value)||value<18||value>120) invalid(field);
      out[field]=value;
    } else if (field==='actions') {
      if (typeof value !== 'boolean') invalid(field);
      out[field]=value;
    } else {
      if (!slug(value) || (field==='art_id' && !ART_IDS.includes(value))) invalid(field);
      if ((field==='art_id' && art_ids && !art_ids.includes(value)) ||
          (field==='voice_id' && voices && !voices.some(v=>v.voice_id===value))) {
        throw error(422,'ASSET_UNAVAILABLE','该形象或声音暂不可用，请重新选择',{field});
      }
      out[field]=value;
    }
  }
  if (!partial) {
    for (const field of ['name','age_years','relationship_to_user','opening']) if (!out[field]) invalid(field);
    if (!out.occupation && !out.personality && !out.worldview) invalid('occupation');
  }
  return out;
}

module.exports={validateFields,FIELD_NAMES,CUSTOM_FIELDS,STYLE_FIELDS,IDENTITY_FIELDS,cleanText,object,error,slug};
