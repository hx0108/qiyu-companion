import {readFile} from 'node:fs/promises'
import {idValid} from '../content.mjs'
export const storyFiles=['story.mjs','story.css','story.png','story-faces.webp','story-faces-small.webp','story-art-small.webp']
export const storyRoutes=[
  'GET /stories','POST /story-consents','GET /story-settings','PATCH /story-settings',
  'GET /story-roots','POST /story-roots','GET /story-lines/:id','POST /story-confirmations/:id/cancel',
  'GET /story-commands/:id','GET /story-turns/:id','POST /story-turns/:id/cancel','POST /story-turns/:id/revisions',
  'PUT /story-lines/:id/alias','DELETE /story-lines/:id/alias',
  ...['pause','resume','turns','confirmations','forks','restarts'].map(action=>'POST /story-lines/:id/'+action),
  ...['story-roots','story-turns'].flatMap(kind=>['GET /'+kind+'/:id/deletion-impact','DELETE /'+kind+'/:id'])
].map(path=>path.replace(' /',' /me/v1/')).concat(storyFiles.map(x=>'GET /'+x))
const approved=new Set(storyRoutes)
export function storyEdgeRoute(method,url){
  if(!url.startsWith('/me/v1/stor'))return method==='GET'&&storyFiles.includes(url.slice(1))&&url.startsWith('/')
  const parts=url.split('/')
  if(parts.length>=5){
    if(!idValid(parts[4]))return false
    parts[4]=':id'
  }
  return approved.has(method+' '+parts.join('/'))
}
export async function storyAsset(file){
  const content=await readFile(new URL('../../web/'+file,import.meta.url))
  if(file!=='member.html')return content
  return Buffer.from(content.toString().replace('  <script type="module" src="/member.mjs">',
    '  <link rel="stylesheet" href="/story.css">\n  <script type="module" src="/story.mjs"></script>\n  <script type="module" src="/member.mjs">'))
}
