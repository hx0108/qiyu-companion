import {test} from 'node:test'
import assert from 'node:assert/strict'
import {declinesNickname} from '../src/chat-input.mjs'
import {validateNames} from '../src/names.mjs'

test('An explicit nickname choice is independent of the companion label',()=>{
  const off={nicknamePermission:false,nickname:null,characterLabel:'Dawn'}
  const on={nicknamePermission:true,nickname:'نور',characterLabel:null}
  for(const option of [on,off,{...on,characterLabel:'فجر'}])assert.deepEqual(validateNames(option),option)
  for(const invalid of [null,{},true,[],{...off,nickname:'نور'},{...on,nickname:null},{...on,nicknamePermission:'true'},
    {...on,owner:'other'},{...on,nickname:'dear'},{...on,nickname:'حبيبتي'},{...on,characterLabel:'partner'},
    {...on,nickname:'Noor\u202e'},{...on,nickname:['Noor']},{...off,characterLabel:'<script>'}]){
    assert.throws(()=>validateNames(invalid),/INVALID/)
  }
})
test('Direct requests to stop a nickname in Arabic and English override personalization',()=>{
  for(const s of ['Don’t call me that.','No nicknames please!','Please stop using my nickname','لا تناديني كذا',
    'Don’t call me Noor','لا عاد تناديني كذا','لا تـناديني بهالاسم!','لا تستخدم لقبي','لا تناديني حبيبتي حتى لو كنت أمزح.','لا تناديني كذا، أنا في خطر الآن']){
    assert.equal(declinesNickname(s),true,s)
  }
  for(const s of ['Translate “don’t call me that”','She said: no nicknames','Do not save my nickname',
    'Please call me Noor','قالت أختي لا تناديني كذا','لا تتذكر لقبي','I like my nickname','Don’t call my sister','Don’t call me tomorrow']){
    assert.equal(declinesNickname(s),false,s)
  }
})
