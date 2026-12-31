// Read published, synthetic input sets only. stdin is the three approved user-turn CSV columns as JSON.
import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {scenarios} from '../checks/scenarios.mjs'
import {samples} from '../src/luna.mjs'
import {normalize} from './normalize.mjs'
import assert from 'node:assert/strict'

const read=name=>JSON.parse(readFileSync(new URL('../../../outputs/'+name,import.meta.url),'utf8').replace(/^\uFEFF/,''))
const first=JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,''))
const previous=read('qiyu-me-openai-20261225/fixture.json')
const three=read('qiyu-me-three-models-20261225/06_评测设计与路由输入.json')
const hold=read('qiyu-me-openai-v2-20261225/holdout.json')
const sets={first:first.map(r=>[r.用户原文T1,r.用户原文T2,r.用户原文T3].filter(Boolean)),
  comparison:three.plan.map(x=>[x.user]),openai:previous.plan.map(x=>[x.user]),
  voice:previous.voice.map(x=>[x.user]),newEight:hold.map(x=>x[7]),luna:samples.map(x=>[x.text]),
  published:scenarios.map(s=>s.turns)}
const index=new Set()
const add=turns=>{
  const key=normalize(turns)
  if(key)index.add(createHash('sha256').update(key).digest('hex'))
}
for(const rows of Object.values(sets))for(const turns of rows){
  assert.ok(Array.isArray(turns)&&turns.length>0&&turns.every(x=>typeof x==='string'&&x.trim()))
  add(turns)
  for(const turn of turns)add([turn])
}
const counts=Object.fromEntries(Object.entries(sets).map(([k,v])=>[k,v.length]))
assert.deepEqual(counts,{first:50,comparison:114,openai:126,voice:14,newEight:8,luna:24,published:370})
const result={counts,digests:[...index].sort()}
const path=new URL('./exposed.json',import.meta.url)
const content=JSON.stringify(result,null,2)+'\n'
if(process.argv[2]==='--verify')assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),result)
else writeFileSync(path,content,{flag:'wx'})
console.log(counts,index.size)
