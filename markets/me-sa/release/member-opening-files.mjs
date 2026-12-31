// Offline first opening only. Neither runtime configuration nor CLI arguments select input paths.
import {createPrivateKey,X509Certificate} from 'node:crypto'
import {constants} from 'node:fs'
import fs from 'node:fs/promises'
import {createSecureContext} from 'node:tls'
import {saApplicationHost} from '../src/site-host.mjs'
import {sha} from './manifest.mjs'
import {authenticateMember} from './member-authorization.mjs'
import {memberSocketPort} from './member-socket.mjs'
import {decodeMemberSecrets,installedMember} from './member-start.mjs'

const app='/opt/qiyu-sa-member',trust='/etc/qiyu-sa-member'
const records='/etc/qiyu-sa-opening',secrets='/etc/qiyu-sa-member-private'
const files={
  [trust]:{'manifest.json':4096,'binding.json':4096,'chain.pem':32768,
    'legal.pub':4096,'release.pub':4096,'legal.sig':64,'release.sig':64},
  [records]:{'application.json':65536,'report.json':4194304,'cohort.json':8192},
  [secrets]:{'member.json':8192,'tls.key':16384}
}
const roots=[app,trust,records,secrets]
const refused=()=>Error('MEMBER_OPENING_FILES')
const check=ok=>{if(!ok)throw refused()}
const parse=bytes=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
const within=(path,parent)=>path===parent||path.startsWith(parent==='/'?'/':parent+'/')

export function checkOpeningMounts(mounts){
  const rows=mounts.trim().split('\n').map(line=>line.split(' '))
  const sources=[]
  for(const path of roots){
    const matches=rows.filter(row=>row[4]&&within(row[4],path))
    check(matches.length===1&&matches[0][4]===path)
    const [,,device,source,,mode]=matches[0]
    const flags=mode?.split(',')
    check(source?.startsWith('/')&&flags?.includes('ro')&&!flags.includes('rw'))
    check(!sources.some(([id,root])=>device===id&&(within(source,root)||within(root,source))))
    sources.push([device,source])
  }
}

export async function checkOpeningLayout(metadata){
  // The separate runtime fingerprint signs bytes, not filesystem ownership or modes.
  const stats=new Map()
  async function walk(path,dir,restricted,limit){
    const stat=await metadata.lstat(path),mode=stat.mode&0o7777
    check(stat.uid===0&&stat.gid===0&&await metadata.realpath(path)===path)
    if(!dir){
      check(stat.isFile()&&stat.nlink===1&&stat.size>0&&stat.size<=limit&&
        (restricted?[0o400,0o600]:[0o444,0o644]).includes(mode))
      if(limit===64)check(stat.size===64)
      stats.set(path,stat)
      return
    }
    check(stat.isDirectory()&&(restricted?mode===0o700:[0o555,0o755].includes(mode)))
    const list=await metadata.readdir(path)
    if(Object.hasOwn(files,path)){
      const expected=files[path]
      check(list.length===Object.keys(expected).length&&list.every(name=>Object.hasOwn(expected,name)))
      for(const name of list)await walk(path+'/'+name,false,restricted,expected[name])
    }else{
      for(const name of list){
        check(/^[A-Za-z0-9._@-]+$/.test(name)&&name!=='.'&&name!=='..')
        const entry=path+'/'+name
        await walk(entry,(await metadata.lstat(entry)).isDirectory(),false,4194304)
      }
    }
  }
  try{
    for(const path of roots)await walk(path,true,path===records||path===secrets)
    return stats
  }catch{throw refused()}
}

export function checkOpeningTLS(chain,key,expiresAt){
  try{
    const leaf=new X509Certificate(chain)
    check(!chain.includes('PRIVATE KEY')&&!leaf.ca&&
      leaf.checkHost(saApplicationHost,{subject:'never',wildcards:false})===saApplicationHost&&
      leaf.checkPrivateKey(createPrivateKey(key))&&leaf.validFromDate.getTime()<=Date.now()&&
      leaf.validToDate.getTime()>=expiresAt)
    createSecureContext({key,cert:chain,minVersion:'TLSv1.2'})
  }catch{throw refused()}
}

async function readBound(path,stat){
  const same=other=>['dev','ino','ctimeMs','uid','gid','mode','nlink','size'].every(k=>stat[k]===other[k])
  const handle=await fs.open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  const data=Buffer.alloc(stat.size)
  try{
    check(same(await handle.stat()))
    let offset=0
    while(offset<data.length){
      const {bytesRead}=await handle.read(data,offset,data.length-offset,offset)
      check(bytesRead>0)
      offset+=bytesRead
    }
    check(same(await handle.stat())&&same(await fs.lstat(path)))
    return data
  }catch{data.fill(0);throw refused()}
  finally{await handle.close()}
}

export async function readOpeningFiles(){
  let raw,key,identitySecret
  try{
    check(arguments.length===0&&process.platform==='linux'&&process.getuid()===0&&process.getgid()===0)
    checkOpeningMounts(await fs.readFile('/proc/self/mountinfo','utf8'))
    const stats=await checkOpeningLayout(fs)
    const read=(dir,name)=>readBound(dir+'/'+name,stats.get(dir+'/'+name))
    async function record(name){
      const bytes=await read(records,name+'.json')
      try{return parse(bytes)}finally{bytes.fill(0)}
    }
    async function signer(name){
      const key=await read(trust,name+'.pub')
      check(key.toString('utf8').startsWith('-----BEGIN PUBLIC KEY-----')&&!key.includes('PRIVATE KEY'))
      return {key,signature:await read(trust,name+'.sig')}
    }
    const binding=parse(await read(trust,'binding.json'))
    const authorization={binding,data:await read(trust,'manifest.json'),installed:await installedMember(app),
      legal:await signer('legal'),release:await signer('release')}
    const approved=authenticateMember({...authorization,now:Date.now()})
    check(binding.dbPort===5432&&binding.listenPort===memberSocketPort&&approved.ingress)
    const chain=await read(trust,'chain.pem')
    check(sha(chain)===binding.certificate)
    key=await read(secrets,'tls.key')
    checkOpeningTLS(chain,key,approved.expiresAt)
    authorization.application=await record('application')
    check(!Object.hasOwn(authorization.application,'renewal'))
    authorization.report=await record('report')
    const cohort=await record('cohort')
    if(approved.publicRegistration)check(cohort&&Object.getPrototypeOf(cohort)===Object.prototype&&
      sha(JSON.stringify(cohort))===approved.cohortDigest)
    else check(cohort&&Object.getPrototypeOf(cohort)===Object.prototype&&Object.keys(cohort).length===3&&
      ['emails','batch','expires'].every(k=>Object.hasOwn(cohort,k))&&Array.isArray(cohort.emails)&&
      cohort.emails.length>=1&&cohort.emails.length<=5&&cohort.emails.every(email=>typeof email==='string')&&
      typeof cohort.batch==='string'&&Number.isSafeInteger(cohort.expires))
    raw=await read(secrets,'member.json')
    check(sha(raw)===binding.credentials)
    const decoded=decodeMemberSecrets(raw)
    identitySecret=decoded.identitySecret
    decoded.webSecret.fill(0)
    check(Object.values(decoded.passwords).every(value=>!/^(?:md5[0-9a-f]{32}$|scram-)/i.test(value)))
    // The caller checks the documentary and cohort digests before connecting to PG.
    // Ownership of both buffers passes to the caller for erasure in its finally block.
    return {authorization,cohort:{...cohort,secret:identitySecret},raw}
  }catch{
    raw?.fill(0)
    identitySecret?.fill(0)
    throw refused()
  }finally{key?.fill(0)}
}
