'use strict';
const http = require('node:http');
const fs = require('node:fs');
const { Pool } = require('node:module').createRequire('/app/apps/api/package.json')('pg');
const { readObject } = require('/app/apps/api/src/production/request-json');
const { createEmailSessionReader } = require('/app/apps/api/src/production/email-session-reader');
const base = '/api/email-pilot/';
const html = fs.readFileSync(__dirname+'/index.html');
const js = fs.readFileSync(__dirname+'/pilot.js');
const welcome = fs.readFileSync(__dirname+'/welcome.webp');
const db = url => {
  const u=new URL(url);
  u.pathname='/qiyu_email_pilot_20261127';
  return new Pool({connectionString:u.href,max:3,connectionTimeoutMillis:4000,statement_timeout:5000});
};
async function main(){
  const reader=await createEmailSessionReader(db(process.env.QIYU_EMAIL_READER_DATABASE_URL));
  const business=db(process.env.QIYU_BUSINESS_DATABASE_URL);
  const home = await require("./home").createHome(business, reader);
  http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'");
    try{
      const sessionAction = ['refresh','logout'].find(action => req.url === base+'app/api/v1/auth/email-sessions/'+action);
      if (req.url.startsWith(base+'app/') && !sessionAction) {
        req.url = req.url.slice((base+'app').length);
        return home(req, res);
      }
      if (req.method === 'POST' && sessionAction) {
        if (req.headers.origin !== 'https://qiyu.qualisense.top') { res.statusCode=403; return res.end('{}'); }
        const { refresh_token } = await readObject(req);
        const upstream = await fetch('http://qiyu-persistent-auth:3001/api/v1/auth/email-sessions/'+sessionAction, {
          method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({refresh_token}), signal:AbortSignal.timeout(12000)
        });
        res.setHeader('Content-Type','application/json');
        res.statusCode = upstream.status;
        return res.end(JSON.stringify(await upstream.json()));
      }
      if(req.method==='GET' && req.url===base+'welcome.webp'){
        res.setHeader('Content-Type','image/webp');
        return res.end(welcome);
      }
      if(req.method==='GET' && [base,base+'pilot.js'].includes(req.url)){
        const page=req.url===base;
        res.setHeader('Content-Type',page?'text/html; charset=utf-8':'text/javascript; charset=utf-8');
        return res.end(page?html:js);
      }
      res.setHeader('Content-Type','application/json');
      if(req.method==='GET' && req.url===base+'history'){
        const session=await reader.resolveSession(String(req.headers.authorization||'').replace(/^Bearer /,''));
        if(!session){res.statusCode=401;return res.end('{}');}
        const c=await business.connect();
        try{
          await c.query('BEGIN READ ONLY');
          await c.query('SET LOCAL ROLE qiyu_app');
          await c.query("SELECT set_config('app.account_id',$1,true)",[session.account_id]);
          const r=await c.query('SELECT (SELECT count(*)::int FROM characters WHERE account_id=$1) AS characters,(SELECT count(*)::int FROM conversations WHERE account_id=$1) AS conversations,(SELECT count(*)::int FROM messages m JOIN conversations c USING(conversation_id) WHERE c.account_id=$1) AS messages',[session.account_id]);
          res.end(JSON.stringify(r.rows[0]));
        } finally {try{await c.query('ROLLBACK');}finally{c.release();}}
        return;
      }
      if(req.method!=='POST'||![base+'email-challenges',base+'email-sessions'].includes(req.url)){res.statusCode=404;return res.end('{}');}
      if(req.headers.origin!=='https://qiyu.qualisense.top'){res.statusCode=403;return res.end('{}');}
      const body=await readObject(req);
      const email=String(body.email||'').trim().toLowerCase();
      if ('legacy_refresh_token' in body || 'legacy_access_token' in body || req.headers.authorization) {
        res.statusCode=410;return res.end(JSON.stringify({error:{message:'邀请码会话已停用。'}}));
      }
      const path=req.url.slice(base.length);
      const fields=path==='email-challenges'?{email}:{email,challenge_id:body.challenge_id,code:body.code};
      const upstream=await fetch('http://qiyu-persistent-auth:3001/api/v1/auth/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(fields),signal:AbortSignal.timeout(12000)});
      const data=await upstream.json();
      res.statusCode=upstream.status;
      if(upstream.ok && path==='email-sessions') return res.end(JSON.stringify({tokens:data.tokens}));
      res.end(JSON.stringify(data));
    } catch(e){if(!res.headersSent){res.statusCode=e.status||503;res.end(JSON.stringify({error:{message:'测试服务暂时无法完成请求。'}}));}}
  }).listen(3000,'0.0.0.0');
}
main().catch(()=>{console.error('Pilot startup failed');process.exitCode=1;});
