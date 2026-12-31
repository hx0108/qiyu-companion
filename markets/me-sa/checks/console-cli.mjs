import {spawn} from 'node:child_process'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'

const child=spawn(process.execPath,[fileURLToPath(new URL('./experience.mjs',import.meta.url)),'--interactive'],
  {windowsHide:true,stdio:['pipe','pipe','inherit']})
let log='',step=0,stalled=false
const timer=setTimeout(()=>{
  stalled=true
  child.stdin.end('exit\n')
},65000)
child.stdout.on('data',chunk=>{
  log+=chunk
  if(step===0&&log.includes('SA synthetic only')){step++;child.stdin.write('status\n')}
  else if(step===1&&log.includes('externalInvitations')){step++;child.stdin.write('halt\n')}
  else if(step===2&&log.includes('service: false')){step++;child.stdin.write('audit\n')}
  else if(step===3&&log.includes('HALT')){step++;child.stdin.write('exit\n')}
})
const status=await new Promise((resolve,reject)=>child.once('error',reject).once('exit',resolve))
clearTimeout(timer)
assert.equal(step,4)
assert.equal(stalled,false,'must exit without the caller first closing its pipe')
assert.equal(status,0)
assert.ok(['erasePending','eraseLookup','eraseReview','eraseDueSoon','eraseOverdue'].every(name=>log.includes(name)))
assert.ok(['usagePending','usageReview','usageVariance','unconfirmedInput'].every(name=>log.includes(name)))
console.log('Interactive console passed: status, stop, audited transition, exit with caller pipe open')
