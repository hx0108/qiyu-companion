import {test} from 'node:test'
import assert from 'node:assert/strict'
import {parsePilotProviders} from '../checks/pilot-provider-inputs.mjs'
const m='sk-'+'x'.repeat(48),r='re_'+'z'.repeat(30)
const a='OPENAI_API_KEY='+m,b='Resend_API_KEY='+r
test('isolated operator tool reads a Windows BOM and original Resend casing but only returns the two selected fields',()=>{
  for(const s of ['\uFEFF'+a+'\r\n'+b+'\r\nOTHER=value',a+'\nexport RESEND_API_KEY="'+r+'" # approved'])
    assert.deepEqual(parsePilotProviders(s),{modelKey:m,resendKey:r})
})
test('operator tool stops on missing or ambiguous keys without ambient or arbitrary prefix fallback',()=>{
  for(const s of [a+'\nOTHER='+r,b,'# '+a+'\n'+b,a+'\n'+b+'\n'+b,a+'\n'+b+'\nRESEND_API_KEY='+r,
    a+'\n'+b+'\n'+a,a+'\n'+b+'\0',a+'\nResend_API_KEY=bad',a+'\nQIYU_CN_RESEND_API_KEY='+r]){
    assert.throws(()=>parsePilotProviders(s),{message:'PILOT_CONFIG'})
  }
})
