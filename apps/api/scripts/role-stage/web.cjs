'use strict';
// An allowlisted, loopback-only static layer. All session and API calls fall
// through to the stage server. Do not serve arbitrary paths from the checkout.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {landing,landingClient,stageBar,stageClient,stageCSS}=require('./web-client.cjs');
const root=path.resolve(__dirname,'../../../..');
const app='/api/email-pilot/app/';
const types={
  '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.mp3':'audio/mpeg','.svg':'image/svg+xml','.png':'image/png','.jpeg':'image/jpeg','.webp':'image/webp'
};
const localhost=new Set(['127.0.0.1','::ffff:127.0.0.1','::1']);
const hash=buf=>crypto.createHash('sha256').update(buf).digest('hex');

function pagePolicy(html){
  const permitted=[...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map(([,body])=>body)
    .filter(Boolean).map(body=>"'sha256-"+crypto.createHash('sha256').update(body.replace(/\r\n?/g,'\n')).digest('base64')+"'");
  return [
    "default-src 'none'","base-uri 'self'","connect-src 'self'","frame-ancestors 'none'","frame-src 'none'",
    "object-src 'none'","worker-src 'none'","form-action 'self'","media-src 'self' blob:",
    "img-src 'self' data: blob:","font-src 'self' data:","style-src 'self' 'unsafe-inline'",
    "script-src 'self' "+permitted.join(' ')
  ].join('; ');
}

function respond({bytes,type,policy},req,res){
  res.setHeader('Content-Type',type);
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Cache-Control',type.startsWith('image/')||type==='audio/mpeg'?'private, max-age=600':'no-store');
  if(policy){
    res.setHeader('Content-Security-Policy',policy);
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=(), display-capture=()');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  }
  if(type==='audio/mpeg'){
    res.setHeader('Accept-Ranges','bytes');
    const range=req.headers.range;
    if(range){
      const match=/^bytes=(\d*)-(\d*)$/.exec(range);
      const start=!match?NaN:match[1]?Number(match[1]):Math.max(0,bytes.length-Number(match[2]));
      const end=match?.[1]&&match[2]?Math.min(bytes.length-1,Number(match[2])):bytes.length-1;
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end){
        res.writeHead(416,{'Content-Range':'bytes */'+bytes.length}).end();
        return true;
      }
      res.statusCode=206;
      res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+bytes.length);
      bytes=bytes.subarray(start,end+1);
    }
  }
  res.setHeader('Content-Length',bytes.length);
  res.end(req.method==='HEAD'?undefined:bytes);
  return true;
}

async function prepareWeb({out,origin,kimi=false}){
  const here=new URL(origin);
  if(!out||!['127.0.0.1','localhost','[::1]'].includes(here.hostname)||here.protocol!=='http:'
    ||!here.port||here.username||here.password||here.pathname!=='/'||here.search||here.hash)
    throw Error('A local output directory and loopback HTTP origin with a port are required');
  const dir=path.resolve(out);
  // The builder only needs Node, the reviewed esbuild installation and a temp directory.
  const env={};
  for(const key of ['PATH','SystemRoot','SystemDrive','TEMP','TMP','TMPDIR','QIYU_ESBUILD_MODULE']){
    if(process.env[key])env[key]=process.env[key];
  }
  if(kimi)env.QIYU_LOCAL_ROLE_DIALOGUE='kimi-k3-v9';
  await promisify(execFile)(process.execPath,[path.join(__dirname,'../build-role-creation-web.cjs'),dir],{cwd:root,env,windowsHide:true});
  const {files}=JSON.parse(fs.readFileSync(path.join(dir,'build.json'),'utf8'));
  const resources=new Map();
  function add(url,content,type=types[path.extname(url)]){
    if(!type)throw Error('Unrecognized stage resource');
    const bytes=Buffer.isBuffer(content)?content:Buffer.from(content);
    resources.set(url,{bytes,type,policy:type.startsWith('text/html')?pagePolicy(bytes.toString()):null});
  }
  const local=(url,file)=>add(url,fs.readFileSync(path.join(root,file)));
  const page=(url,content)=>add(url,content,types['.html']);
  for(const [file,digest] of Object.entries(files)){
    if(!/^(?:index\.html|home-[a-f0-9]{16}\.js|morning-album-[a-f0-9]{16}\.css)$/.test(file))
      throw Error('Unexpected stage output');
    const content=fs.readFileSync(path.join(dir,file));
    if(hash(content)!==digest)throw Error('Candidate digest mismatch');
    if(file==='index.html'){
      const shell=content.toString('utf8');
      if(!shell.includes('<body>')||!shell.includes('</head>'))throw Error('Candidate shell not recognized');
      const html=shell.replace(/<link rel="manifest"[^>]*>/,'')
        .replace('</head>','<link rel="stylesheet" href="/__stage/bar.css"><script src="/__stage/bar.js" defer></script></head>')
        .replace('<body>','<body>'+stageBar);
      page(app,html);page(app+'index.html',html);
    }else add(app+file,content);
  }
  for(const address of ['/','/api/email-pilot','/api/email-pilot/'])page(address,landing);
  add('/__stage/entry.js',landingClient);
  add('/__stage/bar.css',stageCSS);
  add('/__stage/bar.js',stageClient);
  local('/__stage/device-session.js','apps/web/encrypted-session.js');
  local('/favicon.svg','apps/web/favicon.svg');
  local(app+'chat-attachments-95c7a22cfc4217d0.css','deploy/email-pilot/chat-attachments.css');
  for(const asset of ['qiyu-character.png','album-balcony.jpeg','album-topics.webp','qiyu-night-scene.png',
    'player-play-filled.svg','player-pause-filled.svg','home-v1/original.webp','home-v1/apricot-reference.webp']){
    local('/assets/'+asset,'apps/web/assets/'+asset);
  }
  for(let i=0;i<7;i++){
    if(i){
      const id=(i<=3?'male-0':'female-0')+((i-1)%3+1);
      for(const image of ['portraits/'+id+'.png','home-v1/'+id+'.webp'])
        local('/assets/'+image,'apps/web/assets/'+image);
    }
    local('/assets/role-voices/'+i+'.mp3','output/qiyu-first-meet-v3/voices/'+i+'.mp3');
  }
  return async function serve(req,res){
    if(!['GET','HEAD'].includes(req.method))return false;
    const resource=resources.get(req.url.split('?')[0]);
    if(!resource)return false;
    if(req.headers.host!==here.host||!localhost.has(req.socket.remoteAddress)||
       req.headers.origin&&req.headers.origin!==here.origin||
       req.headers['sec-fetch-site']==='cross-site'&&req.headers['sec-fetch-mode']!=='navigate'){
      res.writeHead(403,{'Cache-Control':'no-store'}).end();
      return true;
    }
    return respond(resource,req,res);
  };
}
module.exports={prepareWeb};
