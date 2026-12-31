// Local operator tool for one non-public, provider-free stage. No private signing key is exported.
import {randomBytes,generateKeyPairSync,sign} from 'node:crypto'
import {mkdir,writeFile,readFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {seal,fingerprint,sha,authenticate,insist} from './manifest.mjs'

const [home,realm,dbCA,assetCA]=process.argv.slice(2)
insist(process.argv.length===6,'USAGE')
const base=resolve(home),dir=join(base,'attestation')
const inventory=JSON.parse(await readFile(join(base,'inventory.json'),'utf8'))
const {buildDigest,entries}=await fingerprint(join(base,'unpacked'))
const sourceRevision=sha(JSON.stringify(entries.filter(([name])=>!name.startsWith('node_modules/'))))
insist(buildDigest===inventory.buildDigest&&sourceRevision===inventory.sourceRevision,'INVENTORY')
const domain='stage.sa-qiyu.test'
const binding={market:'SA',environment:'STAGING',domain,issuer:'https://'+domain,realm,
  project:'sa-stg-vps',keyDomain:'sa-stg-private',bucket:'sa-stg-preview',
  dbPort:5432,listenPort:17081,assetPort:17444,dbCA,assetCA}
const bindingDigest=seal(binding)
const {publicKey,privateKey}=generateKeyPairSync('ed25519')
const key=publicKey.export({format:'pem',type:'spki'})
const now=Date.now()
const manifest={market:'SA',environment:'STAGING',releaseId:'sa-stg-'+randomBytes(10).toString('hex'),
  sourceRevision,buildDigest,schemaVersion:1,policyVersion:'restricted-1',providerSet:[],contentPack:'disabled',
  evalReport:'incomplete',bindingDigest,issuedAt:now-60000,expiresAt:now+30*86400000}
const data=Buffer.from(JSON.stringify(manifest))
const signature=sign(null,data,privateKey)
authenticate({data,signature,key,binding,installed:buildDigest,now})
await mkdir(dir,{mode:0o700})
for(const [name,value] of Object.entries({'manifest.json':data,'manifest.sig':signature,'release.pub':key,
  'stamp':sha(data)+'\n','binding.json':JSON.stringify(binding)})){
  await writeFile(join(dir,name),value,{flag:'wx',mode:0o600})
}
console.log('SA internal preview only',sha(data),'expires',new Date(manifest.expiresAt).toISOString())
