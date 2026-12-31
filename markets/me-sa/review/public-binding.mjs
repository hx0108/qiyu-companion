// Local-only credential preparation. The only stdout value is a digest, never the launch bundle.
import {randomBytes} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {decodeMemberSecrets} from '../release/member-start.mjs'
import {sha} from '../release/manifest.mjs'
import {loadPilotProviders} from '../checks/pilot-provider-inputs.mjs'
const fields=['identitySecret','webSecret','identity','app','ops','worker']
const keys=['modelKey','resendKey','feedbackSecret']
const valid=(obj,expected)=>obj&&Object.getPrototypeOf(obj)===Object.prototype&&
  Reflect.ownKeys(obj).length===expected.length&&expected.every(k=>typeof obj[k]==='string')
const check=value=>{if(!value)throw Error('BINDING_REFUSED')}
export function localMaterial(){
  return Object.fromEntries(fields.map(key=>[key,randomBytes(32).toString('hex')]))
}
function processMaterial(local,providers,use){
  let data,parsed
  try{
    check(valid(local,fields)&&fields.every(k=>/^[0-9a-f]{64}$/.test(local[k]))&&valid(providers,keys))
    const {identitySecret,webSecret,identity,app,ops,worker}=local
    const {modelKey,resendKey,feedbackSecret}=providers
    data=Buffer.from(JSON.stringify({identitySecret,webSecret,modelKey,resendKey,feedbackSecret,identity,app,ops,worker}))
    parsed=decodeMemberSecrets(data)
    return use(data)
  }catch{throw Error('BINDING_REFUSED')}
  finally{data?.fill(0);parsed?.identitySecret.fill(0);parsed?.webSecret.fill(0)}
}
export function credentialFingerprint(local,providers){return processMaterial(local,providers,sha)}

// Invoke only via anonymous pipes. CreateNew refuses racing writers and existing keys.
// Provider credentials stay at their existing locations. Only six new random secrets are protected.
const command=String.raw`
$ErrorActionPreference='Stop'
try {
  Add-Type -AssemblyName System.Security
  if(![Console]::IsInputRedirected -or ![Console]::IsOutputRedirected){exit 2}
  function Confirm-LocalPath($p,$folder){
    $f=Get-Item -Force -LiteralPath $p
    if($f.PSIsContainer -ne $folder -or ($f.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'PATH'}
    if(!$folder -and ($f.Length -lt 32 -or $f.Length -gt 8192)){throw 'SIZE'}
  }
  $action=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
  $root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Qiyu-SA'
  Confirm-LocalPath $root $true
  $source=Join-Path $root 'Pilot'
  Confirm-LocalPath $source $true
  $web=Join-Path $source 'resend-webhook.dpapi'
  Confirm-LocalPath $web $false
  $utf=[Text.Encoding]::UTF8
  $scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
  $salt=$utf.GetBytes('Qiyu-SA/Public/sa-prod-public-055/v1')
  $hook=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($web),$utf.GetBytes('Qiyu-SA/Pilot/v1/resend-webhook'),$scope)
  $rec=ConvertFrom-Json -InputObject $utf.GetString($hook)
  [Array]::Clear($hook,0,$hook.Length)
  if($rec.kind -cne 'resend-webhook' -or $rec.version -ne 1 -or $rec.value -cnotmatch '\Awhsec_[A-Za-z0-9+/]{32,128}={0,2}\z'){throw 'HOOK'}
  $folder=Join-Path $root 'Public'
  $path=Join-Path $folder 'sa-prod-public-055.dpapi'
  if($action.mode -ceq '--prepare'){
    $null=[IO.Directory]::CreateDirectory($folder)
    Confirm-LocalPath $folder $true
    if(Test-Path -LiteralPath $path){throw 'EXISTS'}
    $items=$action.keys.PSObject.Properties
    if(@($items).Count -ne 6){throw 'FORMAT'}
    foreach($k in @('identitySecret','webSecret','identity','app','ops','worker')){
      if($action.keys.$k -cnotmatch '\A[0-9a-f]{64}\z'){throw 'FORMAT'}
    }
    $plain=$utf.GetBytes((ConvertTo-Json -InputObject $action.keys -Compress))
    try{$sealed=[Security.Cryptography.ProtectedData]::Protect($plain,$salt,$scope)}
    finally{[Array]::Clear($plain,0,$plain.Length)}
    $dest=[IO.FileStream]::new($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try{$dest.Write($sealed,0,$sealed.Length);$dest.Flush($true)}finally{$dest.Dispose()}
  }elseif($action.mode -cne '--verify'){throw 'MODE'}
  Confirm-LocalPath $folder $true
  Confirm-LocalPath $path $false
  $plain=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($path),$salt,$scope)
  try{
    $stored=ConvertFrom-Json -InputObject $utf.GetString($plain)
    $out=ConvertTo-Json -InputObject @{local=$stored;hook=$rec.value} -Compress -Depth 3
    [Console]::Out.Write($out)
  }finally{[Array]::Clear($plain,0,$plain.Length)}
  exit 0
}catch{exit 2}`
async function localRecord(mode,use){
  check(process.platform==='win32'&&['--prepare','--verify'].includes(mode))
  const providers=await loadPilotProviders()
  const expected=mode==='--prepare'?localMaterial():null
  const input=Buffer.from(JSON.stringify({mode,keys:expected}))
  let out
  try{
    const result=spawnSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],
      {windowsHide:true,stdio:['pipe','pipe','ignore'],maxBuffer:8192,timeout:15000,input})
    out=result.stdout
    check(!result.error&&result.status===0)
    const {local,hook}=JSON.parse(out.toString())
    if(expected)check(fields.every(k=>local[k]===expected[k]))
    return processMaterial(local,{...providers,feedbackSecret:hook},use)
  }finally{input.fill(0);out?.fill(0)}
}
// Only for the dedicated operator transport. A synchronous writer must consume the
// validated payload during the callback. Any changed field requires a new binding.
export async function withBoundCredential(expected,writer){
  check(typeof writer==='function')
  return localRecord('--verify',data=>{
    check(sha(data)===expected)
    check(writer(data)===true)
  })
}
async function run(){
  check(process.argv.length===3)
  const credentials=await localRecord(process.argv[2],sha)
  console.log(JSON.stringify({credentials,profile:'sa-prod-public-055',sealed:true,uploaded:false,activated:false}))
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  run().catch(()=>{console.error('STOP local binding, check existing record and current user. No overwrite or upload.');process.exitCode=2})
}
