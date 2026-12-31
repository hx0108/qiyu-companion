import {requireThat as check} from './identity.mjs'

// Lab fixtures only. Always keep the exact spelling chosen, including across locale changes.
export const nameOptions=Object.freeze({
  nicknames:Object.freeze(['نور','نسيم','غيم','Noor','Naseem','Sky']),
  labels:Object.freeze(['فجر','أفق','ندى الصباح','Dawn','Horizon','Morning Dew'])
})

export function validateNames(value){
  check(value&&Object.getPrototypeOf(value)===Object.prototype&&Object.keys(value).length===3&&
    ['nicknamePermission','nickname','characterLabel'].every(k=>Object.hasOwn(value,k)))
  const {nicknamePermission,nickname,characterLabel}=value
  check(typeof nicknamePermission==='boolean'&&
    (nicknamePermission?nameOptions.nicknames.includes(nickname):nickname===null)&&
    (characterLabel===null||nameOptions.labels.includes(characterLabel)))
  return {nicknamePermission,nickname,characterLabel}
}
export function namesFor(a){
  return validateNames({nicknamePermission:a.nickname_permission,nickname:a.nickname,characterLabel:a.character_label})
}

// Caller holds the account lock. No record of the old name in the event or persona history.
export async function forgetNickname(c){
  await c.query(`update sa.accounts set nickname_permission=false,nickname=null,
    history_floor=coalesce((select max(ordinal) from sa.turns),0)`)
}
