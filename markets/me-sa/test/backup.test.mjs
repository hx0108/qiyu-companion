import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto'
import {sealBackup,checkpoint,openBackup,watermark} from '../src/backup.mjs'

const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const realm=randomUUID(),now=1800000000000
const bytes=Buffer.from('PGDMP synthetic fixture')
const inventory={realm,cursor:'12',requests:[],accounts:[],turns:[],assets:[]}
const archive=sealBackup({privateKey,bytes,realm,now:now-60000})
const sheet=checkpoint({inventory,archive,privateKey,now})
const args={bytes,archive,sheet,realm,publicKey,now,expected:watermark(inventory)}
test('T09 · even a separately signed legacy archive cannot carry pre-review state into the new drill',()=>{
  for(const kind of ['SA_SYNTHETIC_PG16_V10','SA_SYNTHETIC_PG16_V11','SA_SYNTHETIC_PG16_V12']){
    const data=JSON.stringify({...JSON.parse(archive.data),kind})
    const previous={data,signature:sign(null,Buffer.from(data),privateKey)}
    const bound=checkpoint({inventory,archive:previous,privateKey,now})
    assert.throws(()=>openBackup({...args,archive:previous,sheet:bound}),/ARCHIVE/)
  }
})
test('T07-B · quarantine accepts only a bound, current, signed backup and ledger',()=>{
  assert.equal(openBackup(args).releaseAllowed,false)
  for(const patch of [{bytes:Buffer.concat([bytes,Buffer.of(1)])},{realm:randomUUID()},
    {publicKey:generateKeyPairSync('ed25519').publicKey},{expected:undefined},{expected:watermark({...inventory,cursor:'13'})},
    {sheet:{...sheet,data:sheet.data+' '}},{archive:{...archive,data:archive.data+' '}},
    {sheet:{...sheet,signature:Buffer.alloc(64)}},{archive:{...archive,signature:Buffer.alloc(64)}}]){
    assert.throws(()=>openBackup({...args,...patch}))
  }
  const other=sealBackup({privateKey,bytes,realm,now:now-60000})
  assert.throws(()=>openBackup({...args,archive:other}),/BINDING/)
})
test('T07-B · stale ledger, backwards time and 30-day archive boundary always refuse',()=>{
  const oldest=now-30*86400000
  const attempt=(start,at)=>{
    const a=sealBackup({privateKey,bytes,realm,now:start})
    const s=checkpoint({inventory,archive:a,privateKey,now})
    return openBackup({...args,archive:a,sheet:s,now:at})
  }
  assert.throws(()=>attempt(oldest,now),/EXPIRED/)
  assert.equal(attempt(oldest+1,now).releaseAllowed,false)
  assert.throws(()=>attempt(now+1,now),/EXPIRED/)
  assert.throws(()=>attempt(now-1,now-1),/EXPIRED/)
  assert.throws(()=>attempt(now-1,now+60000),/EXPIRED/)
  assert.equal(attempt(now-1,now+59999).releaseAllowed,false)
})
test('T07-B · rejected plans cannot carry commands or unbound deletion targets',()=>{
  const target=randomUUID(),owner=randomUUID(),request=randomUUID()
  const task={owner,request,scope:'message',target}
  const make=patch=>checkpoint({inventory:{...inventory,...patch},archive,privateKey,now})
  assert.doesNotThrow(()=>make({requests:[task]}))
  for(const invalid of [{realm:randomUUID()},{cursor:'-1'},{releaseAllowed:true},{requests:[task,task]},
    {requests:[{...task,scope:'account'}]},{requests:[{...task,scope:'other'}]},
    {requests:[{...task,owner:'text'}]},{turns:[{owner,id:target,body:'not permitted'}]}]){
    assert.throws(()=>make(invalid))
  }
})
