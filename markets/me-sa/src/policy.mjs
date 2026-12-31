// Pure decisions over server-validated state. No text classification, side effects or grants.
const restricted = Object.freeze(['HELP', 'RIGHTS', 'APPEAL', 'EXIT'])
export const ageEligible=age=>age==='VERIFIED'||age==='DECLARED'
export function planTurn(state) {
  const freezeAge = !ageEligible(state?.age)
  const stop = { allowOrdinary:false, allowMemory:false, allowContact:false,
    internalReview:false, silent:true, freezeAge, restricted }

  if (state?.market !== 'SA') return { ...stop, action:'UNAVAILABLE' }
  if (state.risk === 'R2') return { ...stop, action:'SAFETY_HELP', internalReview:true }
  if (freezeAge) return { ...stop, action:'AGE_REVIEW' }
  if (state.locked !== false || state.account !== 'OPEN' || state.access !== 'ACTIVE' ||
      state.consent !== true) return { ...stop, action:'RESTRICTED' }
  if (state.risk !== 'R0' || state.inputApproved !== true || state.boundary !== 'CLEAR') {
    return { ...stop, action:'HOLD' }
  }
  if (state.providerApproved !== true || state.quotaAvailable !== true) {
    return { ...stop, action:'UNAVAILABLE' }
  }
  // Next step only. The dispatch and commit barriers must still revalidate all versions.
  return { ...stop, action:'REVIEW_CONTEXT', allowOrdinary:true,
    allowMemory:state.noMemory === false && state.memoryEnabled === true }
}

const languages = new Set(['ar', 'ar-SA', 'en'])
export function responseLanguage({ ui, mode, request, detected, previous, dialectApproved }) {
  const target = [request,mode,detected,previous].find(code => languages.has(code))
    ?? (ui === 'en' ? 'en' : 'ar')
  const fallback = target === 'ar-SA' && dialectApproved !== true
  return { language:fallback ? 'ar' : target, fallback }
}

const dictionary = new Map([
  ['REPLY_LENGTH', new Set(['SHORT','DETAILED'])],
  ['RESPONSE_STYLE', new Set(['LISTEN_FIRST','ASK_FIRST','DIRECT'])],
  ['QUESTION_FREQUENCY', new Set(['FEWER','ALLOWED'])]
])
const validId = value => typeof value === 'string' && value.trim().length > 0
const version = value => Number.isSafeInteger(value) && value > 0

// Synchronous reader of a prevalidated, current snapshot, never of raw message history.
// These statuses describe context selection, not C1 evidence of an actual dispatch.
export function selectPreferences(scope, readSnapshot) {
  const empty = status => ({status,preferences:[]})
  if (scope?.market !== 'SA' || scope.mode !== 'MANUAL' || scope.enabled !== true ||
      scope.sessionOpen !== true) return empty('DISABLED')
  if (!version(scope.version) || !validId(scope.accountId) || !validId(scope.characterId)) {
    return empty('UNKNOWN')
  }
  const snapshot = readSnapshot()
  if (snapshot?.version !== scope.version || !Array.isArray(snapshot.items) ||
      snapshot.items.length > dictionary.size) return empty('UNKNOWN')

  const ids = new Set()
  const values = new Map()
  for (const item of snapshot.items) {
    if (!item || !validId(item.id) || ids.has(item.id) || !version(item.version) ||
        item.market !== scope.market || item.accountId !== scope.accountId ||
        item.characterId !== scope.characterId || item.state !== 'ACTIVE' || item.confirmed !== true ||
        !dictionary.get(item.dimension)?.has(item.value) || values.has(item.dimension)) {
      return empty('UNKNOWN')
    }
    ids.add(item.id)
    values.set(item.dimension,item.value)
  }
  if (!values.size) return empty('EMPTY')
  return {status:'READY', preferences:Array.from(values, ([dimension,value]) => ({dimension,value}))}
}

const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone:'Asia/Riyadh', calendar:'gregory', year:'numeric', month:'2-digit', day:'2-digit'
})
const instant = n => Number.isSafeInteger(n) && n >= 0 && n <= 8.64e15
export function serviceDay(epochMs) {
  if (!instant(epochMs)) throw new RangeError('INVALID_TIME')
  const parts = Object.fromEntries(clock.formatToParts(epochMs).map(({type,value})=>[type,value]))
  return [parts.year,parts.month,parts.day].join('-')
}

// Planning limits for synthetic runs. Counters include existing reservations for this service day.
// An explicit null firstSuccess means unactivated. Invite expiry is a separate eligibility check.
export function quota({ now, firstSuccess, rounds, tokens, reserve }) {
  const expiresAt = firstSuccess === null ? null : firstSuccess + 35 * 86_400_000
  if (!instant(now) || (firstSuccess !== null && (!instant(firstSuccess) || !instant(expiresAt) ||
      now < firstSuccess)) || ![rounds,tokens,reserve].every(n => Number.isSafeInteger(n) && n >= 0) ||
      reserve === 0) return {state:'INVALID'}
  const limited = rounds >= 100 || reserve > 320_000 - tokens
  const expired = expiresAt !== null && now >= expiresAt
  return { state:expired ? 'EXPIRED' : limited ? 'LIMIT' : 'AVAILABLE', expiresAt, day:serviceDay(now) }
}
