'use strict';

const {validateFields,slug} = require('./fields');
const hashes = require('../../domain/request-body-hash');

// Only bundled, public template data is static. Keep approvals and audio
// outside this snapshot so a changed grant takes effect on the next read.
const cards=Object.freeze(require('./catalog-v3').map(source=>{
  const card=structuredClone(source);
  card.fields=validateFields(card.fields);
  for (const record of [card,card.fields]) {
    for (const value of Object.values(record)) if (Array.isArray(value)) Object.freeze(value);
    Object.freeze(record);
  }
  return card;
}));

// Both levels contain scalar fields and lists of strings. Copy every list
// before handing a card to a caller that may edit its own draft.
function copyRecord(record) {
  const copy={...record};
  for (const key of Object.keys(copy)) if (Array.isArray(copy[key])) copy[key]=[...copy[key]];
  return copy;
}

function approved(approval,now) {
  const expires=typeof approval.expires_at==='string' ? Date.parse(approval.expires_at) : NaN;
  return typeof approval.review_ref==='string' && approval.review_ref.trim() &&
    typeof approval.asset_ref==='string' && approval.asset_ref.trim() && !approval.revoked_at &&
    (!approval.status || approval.status==='APPROVED') && expires>now;
}

// Only deployment-owned, reviewed records enter the returned directory. Do not
// project review identifiers, rights metadata or raw files into the response.
function catalog({approvals=[],demo=false,now=Date.now(),verifiedAudio}={}) {
  const offline=demo===true && ['test','development'].includes(process.env.NODE_ENV || 'development');
  const output=[];
  for (const [i,card] of cards.entries()) {
    const approvalsForCard=approvals.filter(a=>a?.template_id===card.template_id && a.revision===card.revision);
    const [approval]=approvalsForCard;
    if (!offline && (approvalsForCard.length!==1 || !approved(approval,now))) continue;
    const item=copyRecord(card);
    item.fields=copyRecord(card.fields);
    if (offline) {
      item.audio_id=String(i);
      item.fields.voice_id='demo-'+i;
    } else {
      if (slug(approval.voice_id) && !approval.voice_id.startsWith('demo-') &&
          typeof approval.voice_ref==='string' && approval.voice_ref.trim()) {
        item.fields.voice_id=approval.voice_id;
        if(slug(approval.audio_id) && !/^[0-6]$/.test(approval.audio_id) &&
            verifiedAudio?.has(approval.audio_id)) item.audio_id=approval.audio_id;
      }
    }
    output.push(item);
  }
  return output;
}

// The bundled card revisions above are immutable. Only their inclusion,
// approved voice and audio can vary in the public rendering. Recheck all
// grants first, then reuse one digest, never an approval or a caller's cards.
let lastVersion;
function catalogSnapshot(config) {
  const items=catalog(config);
  const key=JSON.stringify(items.map(c=>[c.template_id,c.revision,c.fields.voice_id,c.audio_id]));
  if (lastVersion?.key!==key) lastVersion={key,version:hashes.stableHash(items).slice(0,16)};
  return {catalog:items,catalogVersion:lastVersion.version};
}

function assets(config) {
  return assetsFromCatalog(catalog(config));
}
function assetsFromCatalog(items) {
  const voices=new Map();
  for (const {fields:{name,voice_id},audio_id} of items) {
    if (voice_id && !voices.has(voice_id)) voices.set(voice_id,{voice_id,label:name,...(audio_id?{audio_id}:{})});
  }
  return {art_ids:[...new Set(items.map(t=>t.fields.art_id))], voices:[...voices.values()]};
}
module.exports={catalog,catalogSnapshot,assets,assetsFromCatalog};
