// Independent, opt-in synthetic return visits. The short-lived and editable demos never use this site.
import {pathToFileURL} from 'node:url'
import {exercise} from './mail-lab.mjs'
import {withReturnSite} from './return-site.mjs'
import {expire,cleanup} from '../src/operations.mjs'

export async function runReturn(testId,visit,smtp=false){
  if((testId===undefined)!==(visit===undefined))throw Error('RETURN_MODE')
  const start=performance.now()
  return withReturnSite(async(stores,mode)=>{
    // Only the operator demo or its dedicated end-to-end test, never a network-supplied adapter.
    async function maintenance(){
      await expire(stores.worker,Date.now())
      for(let remaining=5;remaining>0;remaining--)if(!await cleanup(stores.worker,Date.now()))break
    }
    if(!visit)console.log(mode==='CREATE'?'Preparing new local test accounts.':'Opening saved local test accounts.')
    await exercise(stores,{check:!!visit,maintenance,smtp,
      visit:visit&&((ui)=>visit({...ui,stores,mode,start}))})
  },testId)
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv.length!==3||!['--interactive','--smtp'].includes(process.argv[2]))throw Error('MODE_REQUIRED')
  try{await runReturn(undefined,undefined,process.argv[2]==='--smtp')}
  catch(error){
    // Do not forward Docker, PostgreSQL or browser exceptions containing test state.
    const code=/^(RETURN_[A-Z_]+|TEST_CERTIFICATE_UNAVAILABLE)$/.test(error.message)?error.message:'RETURN_FAILED'
    console.error(code+'. Preserve both the existing database volume and Windows profile. See README.')
    process.exitCode=1
  }
}
