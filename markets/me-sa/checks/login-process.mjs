// Launched only by verify-login. One disposable site via private IPC, no CLI or env secrets.
import pg from 'pg'
import {attachLoginSite} from '../src/login-site.mjs'
import {localRealm} from '../src/isolation.mjs'
import {startLab} from '../src/lab.mjs'
import {startMailbox} from './mail-relay.mjs'

if(!process.send)throw Error('PARENT_REQUIRED')
const stores={}
let lab,relay,stopping
function close(){
  return stopping??=(async()=>{
    await lab?.close()
    await relay?.close()
    await Promise.all(Object.values(stores).map(pool=>pool.end()))
    if(process.connected)process.disconnect()
  })()
}
process.once('message',async({port,access,realm,seed})=>{
  try{
    if(!Number.isInteger(port)||port<1024||port>65535||!Array.isArray(access)||access.length!==4||
      ![...access,seed].every(s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s)))throw Error('BAD_INPUT')
    for(const [n,role] of ['identity','app','ops','worker'].entries()){
      stores[role]=new pg.Pool({user:'sa_'+role,password:access[n],host:'127.0.0.1',port,
        database:'qiyu_sa_lab',ssl:false,connectionTimeoutMillis:3000,statement_timeout:6000,max:3})
    }
    attachLoginSite(stores,{...localRealm,realm},Buffer.from(seed,'hex'))
    relay=await startMailbox()
    lab=await startLab(stores,{mailbox:relay.send})
    if(!process.connected)return await close()
    process.once('disconnect',close)
    process.on('message',async command=>{
      if(command==='close')return close()
      // Return the synthetic code to the parent test only. No inbox HTTP reader.
      const message=relay.take(command)?.message
      process.send({code:message?.text.match(/\u2066(\d{6})\u2069/)?.[1]??null})
    })
    process.send({origin:lab.origin})
  }catch{
    process.exitCode=1
    await close()
  }
})
