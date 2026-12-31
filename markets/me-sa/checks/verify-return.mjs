// Only removes the random QA volume created here. No user profile or site name input.
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {unlink,rmdir,readFile,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {verifiedTestFixture,returnTarget,withReturnSite} from './return-site.mjs'

const flags=process.argv.slice(2)
if(flags.length&&!(flags.length===1&&flags[0]==='--smtp'))throw Error('TEST_ONLY')
const id=randomUUID(),target=returnTarget(id)
const docker=(...args)=>execFileSync('docker',['--context','desktop-linux',...args],{
  encoding:'utf8',windowsHide:true,timeout:90000,stdio:['ignore','pipe','pipe']}).trim()
const list=()=>docker('volume','ls','--filter','name=^'+target.volume+'$','--format','{{.Name}}')
assert.equal(list(),'')
function visit(part){
  const script=fileURLToPath(new URL('./return-visit.mjs',import.meta.url))
  try{
    execFileSync(process.execPath,[script,id,part,...flags],{windowsHide:true,stdio:['ignore','inherit','ignore']})
  }catch{throw Error('VISIT_FAILED_'+part)}
}
try{
  visit('first')
  const afterFirst=performance.now()
  const sealed=await readFile(target.file)
  try{
    await writeFile(target.file,'invalid synthetic profile')
    await assert.rejects(withReturnSite(async()=>{throw Error('UNSAFE_FALLBACK')},id),/RETURN_PROFILE/)
  }finally{await writeFile(target.file,sealed)}
  assert.ok((await verifiedTestFixture(id)).volume===target.volume)
  console.log('PASS invalid profile refused before startup; same original profile and volume available')
  await wait(Math.max(0,61000-(performance.now()-afterFirst)))
  visit('again')
  visit('erased')
  assert.ok((await readFile(target.file)).equals(sealed))
  console.log('PASS stable protected profile, three fresh applications and independent database container starts')
}finally{
  if(list()===target.volume){
    const {volume,file,dir}=await verifiedTestFixture(id)
    assert.ok(volume==='qiyu_sa_return_qa_'+id)
    assert.ok(docker('volume','rm',volume)===volume)
    await unlink(file)
    await rmdir(dir)
    assert.equal(list(),'')
    console.log('PASS disposable test volume and profile removed')
  }
}
