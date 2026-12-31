// Read-only metadata only. No addresses, signing secrets, provider IDs or payloads in output.
import {get} from 'node:https'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {rootCertificates} from 'node:tls'
import {setTimeout as wait} from 'node:timers/promises'
import {loadPilotProviders} from './pilot-provider-inputs.mjs'
// Compare in the current user's DPAPI context. Neither secret goes in argv or logs.
function matchSaved(secret){
  if(process.platform!=='win32'||typeof secret!=='string'||!/^whsec_[a-zA-Z0-9+/]{32,128}={0,2}$/.test(secret))
    throw Error('HOOK')
  const ps=String.raw`
  $ErrorActionPreference='Stop'
  try {
    Add-Type -AssemblyName System.Security
    $dir=[Environment]::GetFolderPath('LocalApplicationData')
    foreach($p in @('Qiyu-SA','Pilot','resend-webhook.dpapi')){
      $dir=Join-Path $dir $p
      $item=Get-Item -LiteralPath $dir -Force
      if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){exit 2}
    }
    if($item.PSIsContainer -or $item.Length -gt 8192){exit 2}
    $salt=[Text.Encoding]::UTF8.GetBytes('Qiyu-SA/Pilot/v1/resend-webhook')
    $raw=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($dir),$salt,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    try {
      $record=ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($raw))
      if($record.version -ne 1 -or $record.kind -cne 'resend-webhook' -or $record.value -isnot [string] -or
        ![string]::Equals($record.value,[Console]::In.ReadToEnd(),[StringComparison]::Ordinal)){exit 2}
    }finally{[Array]::Clear($raw,0,$raw.Length)}
    exit 0
  }catch{exit 2}`
  const result=spawnSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(ps,'utf16le').toString('base64')],
    {input:secret,stdio:['pipe','ignore','ignore'],windowsHide:true,timeout:15000})
  if(result.status!==0||result.error)throw Error('HOOK')
}
const {resendKey}=await loadPilotProviders()
function read(path){
  return new Promise((resolve,reject)=>{
    get({hostname:'api.resend.com',path,headers:{Authorization:'Bearer '+resendKey},
      ca:rootCertificates,rejectUnauthorized:true,agent:false,signal:AbortSignal.timeout(16000)},r=>{
      let s=''
      r.setEncoding('utf8').on('error',reject).on('data',part=>{
        s+=part
        if(s.length>96000)r.destroy(Error('SIZE'))
      }).on('end',()=>{
        if(r.statusCode!==200||!r.socket?.authorized)return reject(Error('HTTP'))
        try{resolve(JSON.parse(s))}catch{reject(Error('DATA'))}
      })
    }).on('error',reject)
  })
}
try{
  const d=await read('/domains')
  const ok=d.has_more===false&&d.data.length===1&&d.data[0].name==='auth.me.qualisense.top'&&
    d.data[0].status==='verified'&&d.data[0].capabilities.sending==='enabled'
  if(!ok)throw Error('DOMAIN')
  await wait(1000)
  const hooks=await read('/webhooks')
  const matched=hooks.data.filter(h=>h.endpoint==='https://me.qualisense.top:18443/resend/events')
  if(hooks.has_more!==false||matched.length!==1)throw Error('HOOK')
  const hook=matched[0]
  const events=['email.bounced','email.failed','email.suppressed','email.complained','email.delivered']
  const correct=Array.isArray(hook.events)&&hook.events.length===5&&events.every(e=>hook.events.includes(e))
  const region=d.data[0].region
  console.log(JSON.stringify({domainVerified:ok,singleHook:true,disabled:hook.status==='disabled',eventsCorrect:correct,
    region:typeof region==='string'&&/^[a-z]{2}-[a-z]+-[0-9]$/.test(region)?region:null}))
  if(hook.status!=='disabled'||!correct)process.exitCode=2
  await wait(1000)
  const usage=await read('/usage')
  const quota=value=>{
    const {used,limit}=value
    if(![used,limit].every(v=>Number.isSafeInteger(v)&&v>=0))throw Error('DATA')
    return {used,limit,remaining:Math.max(0,limit-used)}
  }
  if(usage.object!=='usage')throw Error('DATA')
  const daily=quota(usage.emails.daily),monthly=quota(usage.emails.monthly)
  const freeLimits=daily.limit===100&&monthly.limit===3000
  const windowFits=freeLimits&&Math.min(daily.remaining,monthly.remaining)>=60
  console.log(JSON.stringify({checkedUTC:new Date().toISOString(),daily,monthly,freeLimits,windowFits}))
  if(!windowFits)process.exitCode=2
  if(process.argv[2]==='--match-saved'){
    if(process.exitCode||!/^[-a-z0-9]{1,80}$/.test(hook.id))throw Error('HOOK')
    await wait(1000)
    const current=await read('/webhooks/'+hook.id)
    if(current.id!==hook.id||current.endpoint!==hook.endpoint||current.status!=='disabled')throw Error('HOOK')
    matchSaved(current.signing_secret)
    console.log('PASS disabled callback matches sealed local signing secret. No events sent.')
  }
}catch(e){
  console.error('STOP Resend metadata',/^(HTTP|DATA|SIZE|DOMAIN|HOOK)$/.test(e.message)?e.message:'UNAVAILABLE')
  process.exitCode=1
}
