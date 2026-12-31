// Explicit single-use transport check. The caller owns the separately pinned
// control channel. No DNS lookups, HTTP, account, service keys or persisted cert.
import {X509Certificate} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {connect} from 'node:tls'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {once} from 'node:events'

const site='me.qualisense.top'
const requireCheck=(value,phase)=>{if(!value)throw Error('LINK_'+phase)}
function temporary(){
  const path=process.platform==='win32'?join(process.env.ProgramFiles,'Git','usr','bin','openssl.exe'):'/usr/bin/openssl'
  const out=spawnSync(path,['req','-x509','-nodes','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1',
    '-subj','/CN=local-transport-check','-addext','basicConstraints=critical,CA:FALSE',
    '-addext','extendedKeyUsage=clientAuth','-days','1','-keyout','-','-out','-'],
    {windowsHide:true,timeout:10000,env:{...process.env,RANDFILE:process.platform==='win32'?'NUL':'/dev/null'}})
  requireCheck(out.status===0,'CERTIFICATE')
  try{
    const bytes=out.stdout.toString('ascii').replaceAll('\r','')
    const get=name=>Buffer.from(bytes.match(new RegExp('-----BEGIN '+name+'-----[\\s\\S]+?-----END '+name+'-----'))[0]+'\n')
    return {key:get('PRIVATE KEY'),cert:get('CERTIFICATE')}
  }finally{out.stdout.fill(0)}
}

async function exchange(address,anchor,identity,scenario,publicTrust){
  const leaf=new X509Certificate(anchor)
  requireCheck(!leaf.ca&&leaf.checkHost(site,{subject:'never',wildcards:false})===site,'SERVER_ID')
  const response=Buffer.from('QIYU-SA-OK-45\n')
  return new Promise(resolve=>{
    const begin=performance.now()
    let phase='CONNECT',received=0,done=false
    const socket=connect({host:address,port:18443,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',
      ...(publicTrust?{}:{ca:anchor}),rejectUnauthorized:true,servername:scenario==='wrong-host'?'invalid.invalid':site,
      ...(scenario==='no-client'?{}:identity)})
    const timer=setTimeout(()=>finish('TIMEOUT'),11000)
    function finish(status){
      if(done)return
      done=true
      clearTimeout(timer)
      socket.destroy()
      resolve({status,elapsed:Math.round(performance.now()-begin)})
    }
    socket.on('connect',()=>{phase='HANDSHAKE'})
    socket.on('error',()=>finish(phase))
    socket.on('secureConnect',()=>{
      if(!socket.authorized||socket.getProtocol()!=='TLSv1.3'||socket.isSessionReused()||
        !socket.getPeerCertificate().raw?.equals(leaf.raw))return finish('VERIFY')
      phase='FRAME'
      socket.write(scenario==='wrong-frame'?'INVALID\n':'QIYU-SA-LINK-45\n')
    })
    socket.on('data',part=>{
      if(phase!=='FRAME'||!part.equals(response.subarray(received,received+part.length)))return finish('PAYLOAD')
      received+=part.length
    })
    socket.on('close',()=>finish(received===response.length?'PASS':phase))
  })
}

export async function verifyLink(start,{remote=false,scenario='valid',publicTrust=false}={}){
  requireCheck(typeof start==='function'&&['valid','wrong-host','no-client','wrong-frame'].includes(scenario)&&
    typeof publicTrust==='boolean'&&(!remote||scenario==='valid')&&
    (!publicTrust||(!process.env.NODE_EXTRA_CA_CERTS&&!process.env.NODE_TLS_REJECT_UNAUTHORIZED&&
      !process.env.SSL_CERT_FILE&&!process.env.SSL_CERT_DIR&&!process.env.NODE_OPTIONS)),'MODE')
  const identity=temporary()
  let result,ready=false,confirmed=false,refused='',control=[]
  try{
    const child=start(identity.cert.toString('base64'))
    const completion=once(child,'close')
    const stream=createInterface({input:child.stdout,crlfDelay:Infinity})
    child.stderr.resume()
    for await(const line of stream){
      if(/^READY [A-Za-z0-9+/=]{150,4096}$/.test(line)){
        requireCheck(!ready,'DUPLICATE')
        ready=true
        result=await exchange(remote?'104.233.148.6':'127.0.0.1',Buffer.from(line.slice(6),'base64'),identity,scenario,publicTrust)
      }else if(line==='PASS')confirmed=true
      else if(/^REFUSED [A-Z_]+$/.test(line))refused=line.slice(8)
      else if(remote&&(/^PASS (TCP|release)/.test(line)||/^(load |available MiB |database cold|free MiB |20\d\d-)/.test(line))){
        control.push(line)
      }
    }
    const [status]=await completion
    if(remote)for(const line of control)console.log(line)
    if(scenario!=='valid'){
      requireCheck(ready&&!confirmed&&result?.status!=='PASS'&&status===2&&
        refused===(scenario==='wrong-frame'?'FRAME':'HANDSHAKE'),'REJECTION_'+(refused||'UNKNOWN'))
      return {scenario,rejected:true,phase:refused}
    }
    requireCheck(confirmed&&status===0&&ready&&result.status==='PASS',
      'UNCONFIRMED_'+(refused||'CONTROL')+'_'+(result?.status??'SETUP'))
    return {mode:remote?'remote':'loopback',tls:'1.3',clientCertificate:true,sni:true,publicTrust,elapsedMs:result.elapsed}
  }finally{identity.key.fill(0)}
}
