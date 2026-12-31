'use strict';

const {chromium}=require('playwright-core');

// A Windows test session can close pages but lose permission to use taskkill
// during Chrome shutdown. Retain the handle only to this test's own child.
async function isolatedChrome(options) {
  const server=await chromium.launchServer({...options,host:'127.0.0.1',port:0});
  const child=server.process();
  let browser;
  async function close() {
    try {
      if(browser)await browser.close();
    } finally {
      const timer=setTimeout(()=>{
        if(child.exitCode===null && child.signalCode===null) {
          console.log('Closing isolated Chrome via its child handle');
          child.kill();
        }
      },4000);
      try {await server.close();} finally {clearTimeout(timer);}
    }
  }
  try {
    browser=await chromium.connect(server.wsEndpoint());
    return {browser,close};
  } catch (err) {
    await close();
    throw err;
  }
}
module.exports={isolatedChrome};
