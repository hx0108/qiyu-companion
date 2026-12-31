// Administrator-side preflight, outside the runtime tree. Never open credential bytes.
// Run before installing or restarting the unit, and after replacing either source.
import {lstat,realpath} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'

const source='/etc/qiyu-sa-member-private'
const paths=[[source,0],[source+'/member.json',8192],[source+'/tls.key',16384]]

export async function checkMemberCredentialSource(metadata){
  for(const [path,limit] of paths){
    const stat=await metadata.lstat(path)
    const mode=stat.mode&0o7777
    const safe=limit===0?stat.isDirectory()&&mode===0o700:
      stat.isFile()&&stat.nlink===1&&(mode===0o400||mode===0o600)&&stat.size>0&&stat.size<=limit
    if(!safe||stat.uid!==0||stat.gid!==0||await metadata.realpath(path)!==path)
      throw Error('MEMBER_CREDENTIAL_SOURCE')
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    if(process.platform!=='linux'||process.getuid()!==0||process.argv.length!==2||process.execArgv.length)
      throw Error('MEMBER_CREDENTIAL_SOURCE')
    await checkMemberCredentialSource({lstat,realpath})
    console.log('MEMBER_CREDENTIAL_METADATA_OK')
  }catch{
    console.error('MEMBER_CREDENTIAL_METADATA_REFUSED')
    process.exitCode=2
  }
}
