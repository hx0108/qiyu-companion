// Offline preparation. Never package this helper or the root .env in a service.
import {parseEnv} from 'node:util'
import {lstat,readFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'

const check=v=>{if(!v)throw Error('PILOT_CONFIG')}
export function parsePilotProviders(source){
  const text=source.replace(/^\uFEFF/,'')
  check(!text.includes('\u0000'))
  const obj=parseEnv(text)
  const pick=(name,format)=>{
    const names=Object.keys(obj).filter(k=>k.toUpperCase()===name.toUpperCase())
    const lines=text.split(/\r?\n/).filter(l=>new RegExp('^\\s*(?:export\\s+)?'+name+'\\s*=','i').test(l))
    check(names.length===1&&lines.length===1)
    const field=names[0],value=obj[field]
    check(format.test(value)&&parseEnv(lines[0])[field]===value)
    return value
  }
  return {modelKey:pick('OPENAI_API_KEY',/^sk-[A-Za-z0-9_-]{24,240}$/),
    resendKey:pick('Resend_API_KEY',/^re_[A-Za-z0-9_-]{12,200}$/)}
}
export async function loadPilotProviders(){
  const location=new URL('../../../.env',import.meta.url)
  const stat=await lstat(location)
  check(stat.isFile()&&stat.size>0&&stat.size<=1048576)
  return parsePilotProviders(await readFile(location,'utf8'))
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try {
    check(process.argv.length===3&&process.argv[2]==='--check')
    await loadPilotProviders()
    console.log('PASS exact provider fields parsed locally, no fallback, no network, no secrets displayed')
  }catch{
    console.error('STOP missing, invalid or ambiguous provider settings')
    process.exitCode=2
  }
}
