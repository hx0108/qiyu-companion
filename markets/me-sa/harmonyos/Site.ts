const ORIGIN: string = 'https://me.qualisense.top:18443'
export const HOME: string = ORIGIN + '/ar'

// The member edge serves exactly these documents. It owns all subresource policy.
export function isPage(url: string): boolean {
  return url === HOME || url === ORIGIN + '/en' || url === ORIGIN + '/'
}
