// Operator-side only. Render after authenticating the signed ingress, alongside
// 10-tls.conf. Never launch a process or install a unit from this module.
import crypto from 'node:crypto'
import {constants} from 'node:fs'
import fs from 'node:fs/promises'
import {BlockList,isIPv4} from 'node:net'
import {pathToFileURL} from 'node:url'
import {validateMemberIngress} from './member-socket.mjs'
import {memberSocketUnits} from './member-socket-units.mjs'

export const memberNodePin=Object.freeze({
  path:'/opt/qiyu-sa-node/v22.24.0/bin/node',bytes:124721368,
  sha256:'72e21d4997cdf1d1b4046a02d2d8556a5efae6d1d734d077674bc6b1e83a117e'
})
const refuse=()=>Error('MEMBER_PRIVATE_RUNTIME')
const check=ok=>{if(!ok)throw refuse()}
// The shared socket renderer also supports isolated loopback and dual-stack
// tests. This installation profile deliberately accepts neither of those.
const reserved=new BlockList()
for(const [network,prefix] of [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],
  ['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]
])reserved.addSubnet(network,prefix,'ipv4')

export function memberPrivateRuntimeDropIn(ingress){
  const validated=validateMemberIngress(ingress)
  const [address]=validated.addresses
  check(arguments.length===1&&validated.addresses.length===1&&isIPv4(address)&&!reserved.check(address,'ipv4'))
  const {dropIn}=memberSocketUnits(validated)
  const commands=dropIn.split('\n').filter(line=>line.startsWith('ExecStart='))
  check(commands.length===2&&commands[0]==='ExecStart='&&
    commands[1]==='ExecStart=/usr/bin/env -i LISTEN_PID=${LISTEN_PID} LISTEN_FDS=${LISTEN_FDS} LISTEN_FDNAMES=${LISTEN_FDNAMES} '+
      '/usr/bin/node /opt/qiyu-sa-member/release/member-start.mjs')
  return ['[Service]','BindReadOnlyPaths=/run/qiyu-sa-member/socket:/run/qiyu-sa-member-pg',
    commands[0],commands[1].replace('/usr/bin/node',memberNodePin.path),''].join('\n')
}

const directories=['/','/opt','/opt/qiyu-sa-node','/opt/qiyu-sa-node/v22.24.0','/opt/qiyu-sa-node/v22.24.0/bin']
const same=(a,b)=>['dev','ino','ctimeMs','mtimeMs','size','mode','uid','gid','nlink'].every(k=>a[k]===b[k])
async function inspect(path,file){
  const stat=await fs.lstat(path)
  const mode=stat.mode&0o7777
  check(stat.uid===0&&stat.gid===0&&await fs.realpath(path)===path)
  if(file)check(stat.isFile()&&stat.nlink===1&&stat.size===memberNodePin.bytes&&mode===0o555)
  else check(stat.isDirectory()&&mode===(path==='/'||path==='/opt'?0o755:0o555))
  return stat
}

// Call from an independently trusted administrator process, before activation.
// Hash a single open descriptor and cross-check every directory again afterwards.
export async function checkMemberPrivateRuntime(){
  try{
    check(arguments.length===0)
    const ancestors=new Map()
    for(const dir of directories)ancestors.set(dir,await inspect(dir,false))
    const {path,bytes,sha256}=memberNodePin
    const initial=await inspect(path,true)
    const handle=await fs.open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try{
      check(same(initial,await handle.stat()))
      const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(1024*1024)
      let position=0
      while(position<bytes){
        const length=Math.min(buffer.length,bytes-position)
        const {bytesRead}=await handle.read(buffer,0,length,position)
        check(bytesRead>0&&bytesRead<=length)
        hash.update(buffer.subarray(0,bytesRead))
        position+=bytesRead
      }
      check(hash.digest('hex')===sha256&&same(initial,await handle.stat()))
      for(const [dir,before] of ancestors)check(same(before,await inspect(dir,false)))
      check(same(initial,await inspect(path,true)))
    }finally{await handle.close()}
  }catch{throw refuse()}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    check(process.platform==='linux'&&process.getuid()===0&&process.getgid()===0&&
      process.argv.length===2&&process.execArgv.length===0)
    await checkMemberPrivateRuntime()
    console.log('MEMBER_PRIVATE_RUNTIME_OK')
  }catch{
    console.error('MEMBER_PRIVATE_RUNTIME_REFUSED')
    process.exitCode=2
  }
}
