// Not part of any test or startup command. All inputs are fixed, synthetic, and limited to GPT-6 Luna.
import {lstat,readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {runSamples} from '../src/luna.mjs'
const path=new URL('../.env.sa.local',import.meta.url)
const dir=fileURLToPath(new URL('../../../output/qiyu-sa-luna-20261226/',import.meta.url))
const config=await lstat(path).catch(error=>{if(error.code==='ENOENT')return null;throw error})
if(!config?.isFile()||config.isSymbolicLink()||config.size>4096){
  console.log('NO_INDEPENDENT_CONFIG · 0 new calls')
  process.exitCode=2
}else{
  const lines=(await readFile(path,'utf8')).trim().split(/\r?\n/).filter(x=>x.trim()&&!x.startsWith('#'))
  const key=lines.length===1 && lines[0].match(/^QIYU_ME_SA_OPENAI_API_KEY=(sk-[A-Za-z0-9_-]{24,})$/)?.[1]
  if(!key)throw Error('INDEPENDENT_KEY_REQUIRED')
  if(process.argv[2]!=='--approved-synthetic-luna-20261226'){
    console.log('INDEPENDENT_CONFIG_PRESENT · 0 new calls')
  }else{
    const report=await runSamples({dir,send:async payload=>{
      let res
      try{
        res=await fetch('https://api.openai.com/v1/responses',{method:'POST',redirect:'error',
          headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(payload),
          signal:AbortSignal.timeout(45000)})
      }catch{throw Error('NETWORK_OUTCOME_UNKNOWN')}
      if(!res.ok)throw Error('OFFICIAL_HTTP_'+res.status)
      return res.json()
    }})
    console.log({...report,usd:report.nanoUSD/1e9})
  }
}
