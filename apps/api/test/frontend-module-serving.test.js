'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createApp}=require('../src/app');
test('frontend transitive module imports are served without static 404',async t=>{
 const server=createApp();await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 const base=`http://127.0.0.1:${server.address().port}`,queue=['/app.js','/apricot-ui.js'],seen=new Set();
 while(queue.length){const pathname=queue.shift();if(seen.has(pathname))continue;seen.add(pathname);const response=await fetch(base+pathname);assert.equal(response.status,200,pathname);assert.match(response.headers.get('content-type'),/javascript/);const text=await response.text();for(const match of text.matchAll(/(?:from\s*|import\s*)['"]([^'"]+)['"]/g)){if(!match[1].startsWith('.'))continue;const url=new URL(match[1],base+pathname);queue.push(url.pathname+url.search);}}
 assert.ok(seen.size>=10);
});
