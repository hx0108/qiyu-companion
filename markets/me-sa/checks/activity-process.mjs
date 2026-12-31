// Isolated child of verify-activity. No command-line, environment or file credentials.
import pg from 'pg'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'

if(!process.send)throw Error('PARENT_REQUIRED')
process.once('message',async({realm,port,access,secret,token,time,action,body})=>{
  const stores={}
  try{
    if(!Number.isInteger(port)||port<1024||port>65535||!['heartbeat','acknowledgeBreak'].includes(action)||
      !Array.isArray(access)||access.length!==2||![...access,secret].every(v=>/^[a-f0-9]{64}$/.test(v)))throw Error()
    for(const [n,role] of ['app','identity'].entries()){
      const user='sa_'+role
      const pool=stores[role]=new pg.Pool({user,password:access[n],database:'qiyu_sa_lab',
        host:'127.0.0.1',port,ssl:false,connectionTimeoutMillis:3000,statement_timeout:5000,max:1})
      const {rows}=await pool.query(`select realm_id from sa.realm where stage='SYNTHETIC' and market='SA'
        and revision=2 and current_user=$1 and current_database()='qiyu_sa_lab'`,[user])
      if(rows.length!==1||rows[0].realm_id!==realm)throw Error()
    }
    const now=()=>time
    const auth=createIdentity({stores,now,secret:Buffer.from(secret,'hex'),deliver:()=>{throw Error()}})
    const engine=createService({stores,auth,now})
    const receipt=await engine[action](token,body)
    process.send(receipt)
  }catch{process.exitCode=1}
  finally{
    await Promise.all(Object.values(stores).map(pool=>pool.end()))
    process.disconnect()
  }
})
