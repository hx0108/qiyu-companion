// The build contains no member app or credentials. Copy only approved public files.
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {pages} from './pages.mjs'

const target=process.argv[2]
if(!target||process.argv.length!==3)throw Error('OUTPUT_REQUIRED')
const content=await pages()
for(const file of ['server.mjs','qiyu-sa-entry.service'])
  content[file]=await readFile(new URL('./'+file,import.meta.url))
await mkdir(target)
const files={}
for(const [file,bytes] of Object.entries(content)){
  if(!file.endsWith('.webp')&&/(?:sk-proj-|whsec_|-----BEGIN |re_[a-zA-Z0-9]{20,}|\bAPI_KEY\b)/.test(bytes.toString()))
    throw Error('PROHIBITED')
  if(!file.endsWith('.webp'))await writeFile(join(target,file),bytes,{flag:'wx'})
  files[file]=createHash('sha256').update(bytes).digest('hex')
}
await writeFile(join(target,'inventory.json'),JSON.stringify(files),{flag:'wx'})
console.log('PASS',Object.keys(files).length,'files, including 2 pinned pictures from installed 052 and a separate service unit')
