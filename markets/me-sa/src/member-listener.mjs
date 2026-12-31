// Linux socket activation only. The signed binding and LISTEN_* contract are
// checked by the launcher. Never pass a port or host to net.Server.listen here.
import {once} from 'node:events'
import {closeSync,fstatSync,readFileSync} from 'node:fs'
import {isIP,SocketAddress} from 'node:net'
import {endianness} from 'node:os'
import {createSocketMemberEdge,memberSocketPort} from './member-edge.mjs'

function requireListener(ok){if(!ok)throw Error('MEMBER_LISTENER')}
function families(addresses){
  requireListener(Array.isArray(addresses)&&(addresses.length===1||addresses.length===2))
  const result=Array.from(addresses,address=>{
    requireListener(typeof address==='string'&&address.length<=39&&address!=='0.0.0.0'&&address!=='::')
    const family=isIP(address)
    requireListener(family===4||family===6&&/^[a-f0-9:]+$/.test(address)&&
      new SocketAddress({address,family:'ipv6'}).address===address)
    return family
  })
  requireListener(result.length===1||result[0]===4&&result[1]===6)
  return result
}

// procfs displays one native-endian 32-bit word for IPv4 and four for IPv6.
function localEndpoint(address,family,order){
  let bytes
  if(family===4)bytes=Buffer.from(address.split('.').map(Number))
  else{
    const [left,right]=address.split('::').map(part=>part?part.split(':'):[])
    const tail=right??[]
    const parts=[...left,...Array(8-left.length-tail.length).fill('0'),...tail]
    bytes=Buffer.from(parts.map(hex=>hex.padStart(4,'0')).join(''),'hex')
  }
  if(order==='LE')bytes.swap32()
  return bytes.toString('hex').toUpperCase()+':'+memberSocketPort.toString(16).toUpperCase()
}

// Pure comparison for offline tests. Neither procfs nor fd numbers can be
// substituted in the production constructor. Keep inode numbers as strings.
export function matchMemberListeners(addresses,inodes,tables,order=endianness()){
  try{
    const types=families(addresses)
    if(!['LE','BE'].includes(order)||!Array.isArray(inodes)||inodes.length!==types.length||
      new Set(inodes).size!==types.length)return false
    return types.every((family,i)=>{
      const inode=inodes[i]
      if(typeof inode!=='string'||!/^[1-9][0-9]*$/.test(inode))return false
      const text=tables[family===4?'tcp':'tcp6']
      const endpoint=localEndpoint(addresses[i],family,order)
      const remote='0'.repeat(family===4?8:32)+':0000'
      let matches=0
      for(const line of text.split('\n')){
        const fields=line.trim().split(/\s+/,10)
        if(fields[9]!==inode)continue
        if(++matches!==1||fields[1]!==endpoint||fields[2]!==remote||fields[3]!=='0A')return false
      }
      return matches===1
    })
  }catch{return false}
}

function socketInode(fd){
  try{
    const stat=fstatSync(fd,{bigint:true})
    if(stat.isSocket()&&stat.ino>0n)return String(stat.ino)
  }catch{}
  return null
}
function releaseRaw({fd,inode}){
  // Never close a non-socket or a descriptor reused by another resource.
  if(inode&&socketInode(fd)===inode)closeSync(fd)
}
async function stop(entry){
  const server=entry.server
  if(!server?.listening)return releaseRaw(entry)
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))
}

export function takeMemberListeners(input){
  requireListener(process.platform==='linux'&&Array.isArray(input))
  const addresses=Object.freeze(Array.from(input))
  const types=families(addresses)
  const entries=addresses.map((address,i)=>({address,fd:3+i,inode:socketInode(3+i)}))
  let ready=false,closing
  function verify(){
    const tables={}
    if(types.includes(4))tables.tcp=readFileSync('/proc/self/net/tcp','utf8')
    if(types.includes(6))tables.tcp6=readFileSync('/proc/self/net/tcp6','utf8')
    requireListener(matchMemberListeners(addresses,entries.map(entry=>entry.inode),tables))
    requireListener(entries.every(entry=>socketInode(entry.fd)===entry.inode))
  }
  try{verify()}catch{
    for(const entry of entries)try{releaseRaw(entry)}catch{}
    throw Error('MEMBER_LISTENER')
  }
  const close=()=>closing??=(async()=>{
    ready=false
    // Stop accepting on both interfaces before waiting for either to drain.
    const results=await Promise.allSettled(entries.map(stop))
    requireListener(results.every(r=>r.status==='fulfilled'))
  })()
  const listen=async options=>{
    try{
      requireListener(!closing&&!entries.some(entry=>entry.server))
      // Site checks may have awaited I/O. Verify again before adopting *any* fd.
      verify()
      for(const entry of entries)entry.server=createSocketMemberEdge(options,()=>ready)
      const opened=await Promise.allSettled(entries.map(async({server,address,fd},i)=>{
        server.listen({fd,exclusive:true})
        await once(server,'listening')
        const actual=server.address()
        requireListener(actual?.port===memberSocketPort&&actual.address===address&&actual.family==='IPv'+types[i])
      }))
      requireListener(!closing&&opened.every(result=>result.status==='fulfilled'))
      ready=true
      return memberSocketPort
    }catch{
      await close()
      throw Error('MEMBER_LISTENER')
    }
  }
  return Object.freeze({listen,close})
}
