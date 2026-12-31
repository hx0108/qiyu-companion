import { createHash } from 'node:crypto';
import cards from '../../role-creation/content/catalog-v3.js';

// A display label never selects a template.
const ids = ['lin-yu','zhou-xu','lu-ye','zhi-qiu','xu-ning','su-he','shen-yan'];
export const actors = Object.freeze(ids.map(id => {
  const {fields, revision} = cards.find(card => card.template_id === id);
  return Object.freeze({
    id, name: fields.name, active: true, address: '你',
    personaVersion: revision, castVersion: 1,
    traits: fields.personality, style: fields.expression_style,
    limits: Object.freeze([...fields.hard_boundaries])
  });
}));
export function fail(code) { throw Object.assign(new Error(code), {code}); }
function fingerprint(actor) {
  const data = ['id','name','active','address','personaVersion','castVersion','traits','style','limits']
    .map(key => actor[key]);
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}
export function validateSnapshot(copy, current = copy) {
  if (!current?.active || !copy || fingerprint(copy) !== copy.fingerprint ||
      copy.fingerprint !== fingerprint(current)) fail('PERSONA_CHANGED');
  return current;
}
export function role(s, options, custom='用自己的话自然回应对方。') {
  const idx = ids.indexOf(s.actor.id);
  if (idx < 0 && s.actor.id==='custom') return custom;
  if (!options[idx]) fail('PERSONA_UNAVAILABLE');
  return options[idx].replaceAll(actors[idx].name,s.name);
}


export function bindActor(character,templateId){
  const p=character.persona||{};
  const template=actors.find(a=>a.id===templateId);
  const clean=(s,max=100)=>typeof s==='string'?s.normalize('NFKC').replace(/[\p{C}]/gu,'').slice(0,max):'';
  const actor={id:template?.id||'custom',name:clean(character.name,40),active:character.status==='ACTIVE',
    address:'你',personaVersion:character.active_persona_version,castVersion:character.version,
    traits:clean(p.personality)||template?.traits||'尊重对方的选择',
    style:clean(p.expression_style)||template?.style||'平实自然、简洁',
    limits:(Array.isArray(p.hard_boundaries)?p.hard_boundaries:template?.limits||[]).slice(0,8).map(v=>clean(v,48))};
  if(!actor.name||!actor.active||!actor.personaVersion)fail('PERSONA_UNAVAILABLE');
  return {...actor,fingerprint:fingerprint(actor)};
}
