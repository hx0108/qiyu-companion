// Only for offline integration checks. This is not an authentication mechanism.
// The trusted connection supplies its own identity. No lookups by email and no fallback store.
export const localRealm = Object.freeze({
  market:'SA', environment:'LOCAL_SYNTHETIC', issuer:'me-sa-fixture',
  audience:'me-sa-preview', database:'me-sa-empty-fixture'
})

export function bindLocalDirectory(connection) {
  function verifyStore() {
    const realm = connection.identity()
    if (!Object.entries(localRealm).every(([key,value])=>realm?.[key] === value)) {
      throw new Error('REALM_MISMATCH')
    }
  }
  verifyStore()
  return Object.freeze({
    // Only accepts synthetic internal assertions. Never feed HTTP request fields into this function.
    resolve(assertion) {
      verifyStore()
      if (assertion?.verified !== true || assertion.market !== localRealm.market ||
          assertion.environment !== localRealm.environment || assertion.issuer !== localRealm.issuer ||
          assertion.audience !== localRealm.audience || typeof assertion.subject !== 'string' ||
          !/^[a-zA-Z0-9_-]{1,80}$/.test(assertion.subject)) return null
      const member = connection.findActive(assertion.subject)
      if (member?.id !== assertion.subject) return null
      return Object.freeze({market:localRealm.market, subject:member.id})
    }
  })
}
