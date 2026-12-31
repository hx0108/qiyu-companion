'use strict';
const path=require('node:path');
const {strictParse}=require('./json');
const {check}=require('./records');
const assets=new Map(['story-ui.js','story.css','assets/story-covers.png'].map(name=>['/'+name,{
  file:path.resolve(__dirname,'../../../../web',name),
  type:name.endsWith('.png')?'image/png':name.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8'
}]));
function localOnly(req){
  const host=req.headers.host;
  check(['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)&&
    /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)&&
    (!req.headers.origin||req.headers.origin==='http://'+host)&&
    (!req.headers['sec-fetch-site']||['same-origin','none'].includes(req.headers['sec-fetch-site'])),'LOCAL_ONLY',403);
}
async function read(req){
  check(/^application\/json(?:;|$)/i.test(req.headers['content-type']||''),'INVALID_JSON',400);
  const buffers=[];let size=0;
  for await(const buffer of req){
    size+=buffer.length;check(size<=16384,'PAYLOAD_TOO_LARGE',413);buffers.push(buffer);
  }
  try{return strictParse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(buffers)))}
  catch{check(false,'INVALID_JSON',400)}
}
module.exports={assets,localOnly,read};
