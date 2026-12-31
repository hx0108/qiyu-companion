import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {pilotDisclosure,validDisclosure} from '../src/pilot-disclosure.mjs'

const logo='<img src="/samarna.png" alt="" width="32" height="32">'
const globe='<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><circle cx="10" cy="10" r="8"/><ellipse cx="10" cy="10" rx="3.5" ry="8"/><path d="M2 10h16"/></svg>'
const sun='<svg width="128" height="22" viewBox="0 0 128 22" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true"><path d="M2 12h33m58 0h33M50 17h28M56 17a8 8 0 0 1 16 0M64 2v3m-8-1 2 3m-8 2 3 2m19-7-2 3m8 2-3 2"/><path fill="currentColor" d="m4 9 3 3-3 3-3-3zm120 0 3 3-3 3-3-3z"/></svg>'

function page(ar){
  const t=(a,b)=>ar?a:b
  const lang=t('ar-SA','en'),dir=t('rtl','ltr'),other=t('en','ar')
  return `<!doctype html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#fff0d8">
<meta name="robots" content="noindex,nofollow">
<title>${t('سَمَرنا','Samarna')}</title>
<link rel="icon" type="image/png" href="/samarna.png">
  <link rel="apple-touch-icon" href="/samarna.png">
<link rel="preload" as="image" href="/entry-scenes.webp">
<link rel="stylesheet" href="/entry.css">
</head>
<body>
<main>
<header><strong>${logo}${t('سَمَرنا','Samarna')}</strong>
<a href="/${other}" lang="${other}" hreflang="${other}" dir="ltr">${globe}${t('English','العربية')}</a></header>
<section>
<div class="intro">${sun}
<h1>${t('لكلّ حكايةٍ بداية','Every story begins somewhere')}</h1>
<p>${t('مساحة هادئة للحديث مع رفيقة بالذكاء الاصطناعي','A quiet place to talk with an AI companion.')}</p>
</div>
<div class="prints" dir="ltr">
<figure><div></div><figcaption dir="${dir}">${t('بين الكتب','Book nook')}</figcaption></figure>
<figure><div></div><figcaption dir="${dir}">${t('تحت النجوم','Stargazing')}</figcaption></figure>
</div>
</section>
<footer>
<div class="status"><span></span>${t('لم يُفتح التسجيل بعد','Registration hasn’t opened yet')}</div>
<p>${t('تسجيل الدخول وإرسال رموز التحقق والدردشة غير متاحة حاليًا.','Sign-in, email codes and chat are currently unavailable.')}</p>
<details>
<summary>${t('حول سَمَرنا والخصوصية','About Samarna & privacy')}</summary>
<div class="notice">
<p>${t('سَمَرنا مساحة للحديث مع شخصيات خيالية تعمل بالذكاء الاصطناعي، مخصّصة للبالغين في السعودية.','Samarna is a place for adults in Saudi Arabia to talk with fictional AI companions.')}</p>
<p>${t('لا تطلب هذه الصفحة بريدك ولا تستخدم ملفات تعريف الارتباط. يعالج الخادم في الولايات المتحدة عنوان الشبكة مؤقتًا لتقديم الصفحة والحد من الطلبات المتكررة.','This page does not ask for your email or set cookies. The server in the United States processes your network address temporarily to deliver the page and limit repeated requests.')}</p>
<p>${t('المشغّل','Operator')} · ${t('hexing، الولايات المتحدة','hexing, United States')}<br>${t('للاستفسار عن الخصوصية','Privacy contact')} · <bdi dir="ltr">${pilotDisclosure.contact}</bdi></p>
</div>
</details>
</footer>
</main>
</body></html>`
}

export async function pages(){
  if(!validDisclosure(pilotDisclosure))throw Error('DISCLOSURE')
  const content={'ar.html':Buffer.from(page(true)),'en.html':Buffer.from(page(false)),
    'entry.css':await readFile(new URL('./entry.css',import.meta.url))}
  for(const [name,expected] of Object.entries({
    'samarna.png':'2f781f07139cb1eb5d09ae87a5aa55d297bc42bb1314d2b8e109d7c08a931b2a',
    'scenes.webp':'94e1e1a8a6b41fb6bb6c6af3fa75286f5f9856d6cf2175bfa2746e360bf6b082',
    'oasis.webp':'d26083fb064a6bbc4d7f7c2dd1234478d5b75f57eafe335e4c5c26b14339880c'
  })){
    const bytes=await readFile(new URL('../web/'+name,import.meta.url))
    if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('ART')
    content[name]=bytes
  }
  return content
}
