// The trailing slash is required by the relative login and app redirects.
export const EMAIL_HOME: string = 'https://qiyu.qualisense.top/api/email-pilot/'

// Top-level documents only. The site itself owns its assets and API requests.
export function isSitePage(url: string): boolean {
  if (!url.startsWith(EMAIL_HOME) || /[\s\\]/.test(url)) return false
  const path = url.slice(EMAIL_HOME.length).split('#')[0].split('?')[0]
  return path === '' || path === 'app/' || path === 'index.html' || path === 'app/index.html'
}
