// Standalone synthetic drill. No HTTP binding, no proxy identity or caller-supplied clock.
import {createHash} from 'node:crypto'
import {one} from './data.mjs'

const fields=['release','rollback','rootCause','policy','ledger','backup','receipts','isolation','onCall','observation']
export function manifestDigest(manifest){
  if(!manifest||Object.getPrototypeOf(manifest)!==Object.prototype||Object.keys(manifest).length!==fields.length||
    fields.some(key=>!Object.hasOwn(manifest,key)||typeof manifest[key]!=='string'||!/^[a-f0-9]{64}$/.test(manifest[key])))
    throw Error('MANIFEST')
  return createHash('sha256').update(JSON.stringify(['SA_LAB_RESTART_1',...fields.map(key=>[key,manifest[key]])])).digest('hex')
}

export function restartReview(pool){
  return {
    request:async(reason,manifest)=>(await one(pool,'select sa.restart_request($1,$2) id',[reason,manifestDigest(manifest)])).id,
    inspect:async id=>one(pool,'select * from sa.restart_inspect($1)',[id]),
    report:async(id,manifest)=>{await pool.query('select sa.restart_report($1,$2)',[id,manifestDigest(manifest)])},
    decide:async(id,manifest,decision)=>(await one(pool,'select sa.restart_decide($1,$2,$3) result',
      [id,manifestDigest(manifest),decision])).result
  }
}
