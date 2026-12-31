import {createLunaLedger} from '../luna-runtime.mjs'
import {generateOnce,StoryReservationDeclined} from './provider.mjs'

// One closure per dispatch. Session metadata remains local and never enters the prompt.
export async function memberChannel({worker,token,authorized,transport}){
  const ledger=createLunaLedger(worker)
  const result=await worker.query(`select session_user='sa_worker' and current_database()='qiyu_sa_member'
    and has_function_privilege(current_user,to_regprocedure('sa_luna.reserve_story(uuid,text,integer,integer,integer)'),'EXECUTE')
    and not has_table_privilege(current_user,to_regclass('sa_luna.budget'),'SELECT,UPDATE') as ready`)
  if(!result.rows[0]?.ready||!token||typeof transport!=='function'||!await authorized())throw Error('STORY_BINDING')
  return Object.freeze({market:'sa',live:true,publicMember:true,
    async generate(key,request,signal,access){
      let inputTokens
      const meter={market:'sa',
        async reserve(ref,stage){
          if(ref!==key||stage!=='model'||signal.aborted||!access||!await authorized())throw Error('UNAVAILABLE')
          const {rows}=await worker.query('select sa_luna.reserve_story($1,$2,$3,$4,$5) as ok',
            [key,access.session,access.display,access.epoch,access.revision])
          if(rows.length===1&&rows[0]?.ok===false)throw new StoryReservationDeclined()
          if(rows.length!==1||rows[0]?.ok!==true)throw Error('UNAVAILABLE')
        },
        async settle(ref,_bill,validated){
          if(ref!==key||validated.attempt!==key||!await ledger.settle(validated))throw Error('RECEIPT')
          inputTokens=validated.inputTokens
        },
        async fail(){} // The committed lifetime hold remains until an observed receipt.
      }
      const answer=await generateOnce({key,request,token,signal,meter,fetcher:transport})
      return {answer,inputTokens}
    }
  })
}
