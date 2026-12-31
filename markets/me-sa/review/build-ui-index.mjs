// Run in the engineering workspace only. Read public synthetic fixtures, never a private chat.
import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {normalize} from './normalize.mjs'
import historical from './exposed.json' with {type:'json'}

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8').replace(/\r\n/g,'\n')
const lab=read('../src/lab.mjs')
const page=read('../web/lab.mjs')
const digest=value=>createHash('sha256').update(normalize([value])).digest('hex')
// Only accept the fixed pair syntax in these two files. Never evaluate source text.
function pair(line){
  const match=/^(?:'([^'\\]+)'|"([^"\\]+)"),(?:'([^'\\]+)'|"([^"\\]+)")$/.exec(line)
  assert.ok(match,'Check the public example format before updating the index')
  return [match[1]??match[2],match[3]??match[4]]
}
function catalogue(key){
  const parts=lab.split('const '+key+'=[\n')
  assert.equal(parts.length,2)
  const lines=parts[1].split('\n]')[0].split('\n')
  return lines.flatMap(line=>{
    const row=/^\s*\[(.+)\],?$/.exec(line)
    assert.ok(row,'Expected one fixed bilingual example per line')
    return pair(row[1])
  })
}
const preview=page.split('\n').filter(s=>s.includes('<p class="mine">')&&s.includes('+text('))
assert.equal(preview.length,1)
const sets={starters:catalogue('starters'),samples:catalogue('samples'),
  preview:pair(preview[0].split('+text(')[1].split(')+')[0])}
const counts=Object.fromEntries(Object.entries(sets).map(([name,items])=>[name,items.length]))
const current=[...new Set(Object.values(sets).flat().map(digest))].sort()
assert.ok(!current.includes(digest('')))
const file=new URL('./ui-exposed.json',import.meta.url)
if(process.argv[2]==='--init'){
  writeFileSync(file,JSON.stringify({counts,digests:current},null,2)+'\n',{flag:'wx'})
}else assert.equal(process.argv[2],'--verify')
const saved=JSON.parse(read('./ui-exposed.json'))
assert.deepEqual(saved.counts,counts)
assert.ok(current.every(key=>saved.digests.includes(key)),'Retain prior digests and add missing published examples')
const combined=new Set([...historical.digests,...saved.digests])
console.log({counts,current:current.length,previous:historical.digests.length,
  added:combined.size-historical.digests.length,combined:combined.size})
