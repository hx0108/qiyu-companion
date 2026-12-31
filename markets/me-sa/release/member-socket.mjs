// Only a signed binding can select this mode. PID 1 supplies the descriptors;
// the site verifies each actual listening socket against this ordered list.
import {isIP} from 'node:net'
import {types} from 'node:util'
import {insist} from './manifest.mjs'

export const memberDescriptorName='qiyu-sa-member-tls'
export const memberSocketPort=18443
const mode='SYSTEMD_TLS_V1'
const requireAddress=ok=>insist(ok,'MEMBER_INGRESS')
const dataField=(object,key)=>{
  const d=Object.getOwnPropertyDescriptor(object,key)
  return d?.enumerable&&Object.hasOwn(d,'value')
}

function addressFamily(value){
  requireAddress(typeof value==='string'&&value.length<=39&&!value.includes('%'))
  const family=isIP(value)
  if(family===4){
    const first=Number(value.split('.')[0])
    requireAddress(first>0&&first<224&&!value.startsWith('169.254.'))
  }else{
    requireAddress(family===6&&new URL('http://['+value+']/').hostname==='['+value+']'&&
      (value==='::1'||!value.startsWith('::'))&&!/^(?:fe[89ab]|ff)/.test(value))
  }
  return family
}

export function validateMemberIngress(input){
  requireAddress(input&&!types.isProxy(input)&&Object.getPrototypeOf(input)===Object.prototype&&
    Reflect.ownKeys(input).length===2&&dataField(input,'mode')&&dataField(input,'addresses')&&input.mode===mode)
  const list=input.addresses
  requireAddress(!types.isProxy(list)&&Array.isArray(list)&&Object.getPrototypeOf(list)===Array.prototype&&
    (list.length===1||list.length===2)&&Reflect.ownKeys(list).length===list.length+1&&
    dataField(list,0)&&(list.length===1||dataField(list,1)))
  const addresses=Array.from(list)
  const families=addresses.map(addressFamily)
  if(addresses.length===2){
    requireAddress(families[0]===4&&families[1]===6&&
      addresses[0].startsWith('127.')===(addresses[1]==='::1'))
  }
  return Object.freeze({mode,addresses:Object.freeze(addresses)})
}

export function memberSocketAddresses(ingress,env,pid){
  const keys=Object.keys(env).filter(key=>/^LISTEN_/i.test(key))
  if(ingress===undefined){
    insist(keys.length===0,'MEMBER_ACTIVATION')
    return null
  }
  const {addresses}=validateMemberIngress(ingress)
  insist(Number.isSafeInteger(pid)&&pid>0&&keys.length===3&&
    ['LISTEN_PID','LISTEN_FDS','LISTEN_FDNAMES'].every(key=>keys.includes(key))&&
    env.LISTEN_PID===String(pid)&&env.LISTEN_FDS===String(addresses.length)&&
    env.LISTEN_FDNAMES===addresses.map(()=>memberDescriptorName).join(':'),'MEMBER_ACTIVATION')
  return addresses
}
