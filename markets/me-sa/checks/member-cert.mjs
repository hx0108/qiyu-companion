// Ephemeral loopback-only certificate. No file or trust store is written.
import {createHash,createPrivateKey,X509Certificate} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {saApplicationHost} from '../src/site-host.mjs'

export async function testCertificate(){
  const exe=process.platform==='win32'?join(process.env.ProgramFiles,'Git','usr','bin','openssl.exe'):'openssl'
  const result=spawnSync(exe,['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1',
    '-nodes','-keyout','-','-out','-','-days','1','-subj','/CN='+saApplicationHost,
    '-addext','subjectAltName=DNS:'+saApplicationHost,'-addext','extendedKeyUsage=serverAuth',
    '-addext','basicConstraints=critical,CA:FALSE'],{encoding:'utf8',windowsHide:true,timeout:15000})
  if(result.status!==0)throw Error('EPHEMERAL_CERTIFICATE_UNAVAILABLE')
  const key=Buffer.from(result.stdout.match(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/)[0])
  const cert=Buffer.from(result.stdout.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/)[0])
  const leaf=new X509Certificate(cert)
  const pin=createHash('sha256').update(leaf.publicKey.export({format:'der',type:'spki'})).digest('base64')
  if(leaf.checkHost(saApplicationHost)!==saApplicationHost||!leaf.checkPrivateKey(createPrivateKey(key)))throw Error('CERTIFICATE_BINDING')
  return {key,cert,pin}
}
