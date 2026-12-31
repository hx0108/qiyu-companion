'use strict';
const {createHash}=require('node:crypto');
const registries=new WeakSet();
const fail=(code='STORY_GRAPH_INVALID')=>{throw Object.assign(new Error(code),{code,status:409});};
function canonical(value){if(Array.isArray(value))return value.map(canonical);if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));return value;}
function storyContentHash(pack){return createHash('sha256').update(JSON.stringify(canonical(pack))).digest('hex');}
function text(value,max=4000){return typeof value==='string'&&value.trim().length>0&&value.length<=max;}
function compileStoryGraph(pack,{allowUnreviewedDevelopment=false,reviewReceipt}={}){
 if(!pack||pack.domain!=='FICTION'||!text(pack.id,100)||!text(pack.title,100)||!['string','number'].includes(typeof pack.version)||!text(String(pack.version),100)||!Array.isArray(pack.nodes)||pack.nodes.length<1||pack.nodes.length>30||!Array.isArray(pack.endings)||pack.endings.length<1||pack.endings.length>10)fail();
 if(typeof pack.version==='number'&&(!Number.isSafeInteger(pack.version)||pack.version<1))fail();
 const hash=storyContentHash(pack);
 if(!allowUnreviewedDevelopment){
  const r=reviewReceipt;
  if(pack.review_status!=='APPROVED'||pack.exposure!=='ENABLED'||!r||r.status!=='APPROVED'||r.content_id!==pack.id||r.version!==pack.version||r.content_hash!==hash||!text(r.reviewer_id,128)||!Number.isFinite(Date.parse(r.reviewed_at)))fail('STORY_REVIEW_REQUIRED');
 }
 const nodes=new Map(),endings=new Map();
 for(const node of pack.nodes){
  if(!node||!text(node.id,100)||nodes.has(node.id)||!text(node.text)||!text(node.goal,500)||!text(node.location,500)||!Array.isArray(node.known_information)||node.known_information.some(x=>!text(x,1000))||node.exit_allowed!==true||!Array.isArray(node.choices)||node.choices.length<1||node.choices.length>8)fail();
  const ids=new Set();for(const choice of node.choices){if(!choice||!text(choice.id,100)||ids.has(choice.id)||!text(choice.label,200)||!text(choice.next,100))fail();ids.add(choice.id);}nodes.set(node.id,node);
 }
 for(const ending of pack.endings){if(!ending||!text(ending.id,100)||nodes.has(ending.id)||endings.has(ending.id)||!text(ending.text))fail();if(ending.memento&&(ending.memento.save!=='OPT_IN'||ending.memento.kind!=='TEXT_CARD'||!text(ending.memento.text)))fail();endings.set(ending.id,ending);}
 if(!nodes.has(pack.start))fail();
 const visited=new Set(),visiting=new Set(),reachedEndings=new Set();
 function visit(id){if(endings.has(id)){reachedEndings.add(id);return;}const n=nodes.get(id);if(!n||visiting.has(id))fail();if(visited.has(id))return;visiting.add(id);for(const c of n.choices)visit(c.next);visiting.delete(id);visited.add(id);}
 visit(pack.start);if(visited.size!==nodes.size||reachedEndings.size!==endings.size)fail();
 return {format:'STORY_GRAPH_V1',content:structuredClone(pack),content_hash:hash,development_only:allowUnreviewedDevelopment,review_receipt:allowUnreviewedDevelopment?null:structuredClone(reviewReceipt)};
}
// Registry is server-owned and branded. HTTP bodies cannot provide a compiled pack.
function createStoryRegistry({packs=[],reviewReceipts=[]}={}){
 if(!Array.isArray(packs)||!Array.isArray(reviewReceipts))fail();const compiled=new Map();
 for(const pack of packs){if(compiled.has(pack.id))fail();const receipt=reviewReceipts.find(r=>r.content_id===pack.id&&r.version===pack.version);compiled.set(pack.id,compileStoryGraph(pack,{reviewReceipt:receipt}));}
 const registry=Object.freeze({get:id=>{const item=compiled.get(id);return item?structuredClone(item):null;},list:()=>[...compiled.values()].map(item=>({id:item.content.id,title:item.content.title,version:item.content.version}))});registries.add(registry);return registry;
}
function registryStory(registry,id){if(!registries.has(registry))fail('STORY_REGISTRY_INVALID');return registry.get(id);}
function storyRegistryCatalog(registry){if(!registries.has(registry))fail('STORY_REGISTRY_INVALID');return registry.list();}
function storyNode(activity){return activity.story_graph?activity.content.nodes.find(node=>node.id===activity.checkpoint_json.node_id):activity.content.nodes[activity.checkpoint_json.node];}
function publicStoryNode(activity){if(activity.state==='COMPLETED'||activity.state==='CANCELLED')return null;const node=storyNode(activity);if(!node)return null;return structuredClone({...node,choices:node.choices.map(choice=>typeof choice==='string'?choice:{id:choice.id,label:choice.label})});}
module.exports={compileStoryGraph,createStoryRegistry,registryStory,storyRegistryCatalog,storyContentHash,storyNode,publicStoryNode};
