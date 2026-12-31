// Only this exact host is an approved application within the domestic registered domain.
// Host syntax is an input check. Deployment still pins one host, HTTPS issuer, site and signing key.
export const saApplicationHost='me.qualisense.top'

export function isSaudiSiteHost(value){
  if(typeof value!=='string'||value.length>238||!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]{2,63}$/.test(value))return false
  if(value===saApplicationHost)return true
  return !/(?:^|\.)qualisense\.top(?:\.|$)/.test(value)&&!/\.(?:localhost|cn|local)$/.test(value)
}
