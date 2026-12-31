// Workspace maintenance. Hash only fixed synthetic fixtures. Never read browser drafts, logs or a database.
import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {normalize} from './normalize.mjs'
import historical from './exposed.json' with {type:'json'}
import published from './ui-exposed.json' with {type:'json'}

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8').replaceAll('\r\n','\n')
const browser=read('../checks/editor-browser.mjs')
const api=read('../checks/verify-editor.mjs')
// Extract known single-quoted literals only. Do not load or execute the integration tests.
const text=s=>s.replaceAll('\\n','\n')
const examples=Array.from(browser.matchAll(/await send\('([^'\n]+)'\)/g),m=>text(m[1]))
const mixed=/const mixed=lang==='ar-SA'\?'([^'\n]+)':'([^'\n]+)'/.exec(browser)
const phrase=/const phrase='([^'\n]+)'/.exec(browser)
const submitted=/const mixed='([^'\n]+)'\+'([^'\n]+)'/.exec(api)
assert.ok(examples.length===9&&mixed&&phrase&&submitted,'Review changed editor fixtures before updating the index')
const inputs=[...examples,text(mixed[1]),text(mixed[2]),text(phrase[1]),text(submitted[1]+submitted[2]),
  '🌙'.repeat(4000),'different content','I am in immediate danger.','أشعر أنني في خطر الآن','يهددوني بالقتل',
  'ahli bydrbooni','I had a long day.','Test 1 مرحبا 🌙','Test 2 مرحبا 🌙','Fictional sample.',
  'Fictional unsent text. 🌙 اختبار مسودة']
const prefix='اختبار 🌙\nSam، وش رأيك؟\n'
inputs.push(prefix+'🌙'.repeat(4000-[...prefix].length))
// Keep both positive and negative nickname fixtures out of future holdouts.
const names=read('../test/names.test.mjs')
const lists=Array.from(names.matchAll(/for\(const s of \[([^\]]+)\]\)/g),m=>m[1])
const phrases=lists.flatMap(s=>Array.from(s.matchAll(/'([^'\\]+)'/g),m=>m[1]))
assert.ok(lists.length===2&&phrases.length===19,'Review nickname fixtures before updating the index')
inputs.push(...phrases,'Ordinary sample','Slow reply')
const typed=/\.fill\(arabic\?'([^']+)':'([^']+)'\)/.exec(read('../checks/names-browser.mjs'))
assert.ok(typed&&typed.slice(1).every(s=>inputs.includes(s)),'Unindexed nickname fixture')
const digest=s=>createHash('sha256').update(normalize([s])).digest('hex')
const current=[...new Set(inputs.map(digest))].sort()
const file=new URL('./editor-exposed.json',import.meta.url)
if(process.argv[2]==='--init'){
  writeFileSync(file,JSON.stringify({digests:current},null,2)+'\n',{flag:'wx'})
}else assert.equal(process.argv[2],'--verify')
const saved=JSON.parse(read('./editor-exposed.json'))
assert.ok(current.every(d=>saved.digests.includes(d)),'Keep archived digests and add missing synthetic editor examples')
const old=new Set([...historical.digests,...published.digests])
const combined=new Set([...old,...saved.digests])
console.log({current:current.length,previous:old.size,added:combined.size-old.size,combined:combined.size})
