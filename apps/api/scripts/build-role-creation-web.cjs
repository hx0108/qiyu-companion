'use strict';
// Local email candidate only. The release that was already verified is read-only.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {gzipSync}=require('node:zlib');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../../..');
const archive=path.join(root,'output/memory-v31-release-6cf69a0e');
const original=fs.existsSync(archive)
  ? name=>fs.readFileSync(path.join(archive,'web',name))
  : name=>require('node:zlib').gunzipSync(fs.readFileSync(path.join(root,'apps/api/test/fixtures/email-143/web',name+'.gz')));
const overlay=path.join(root,'development/.email-release/candidate/apps/web');
const shared=path.join(root,'apps/web');
const digest=data=>crypto.createHash('sha256').update(data).digest('hex');
const shell=original('index.html').toString('utf8');
const oldJs='home-5c99135934f2c3f1.js',oldCss='morning-album-d25f6ebae10209e7.css';
const size=data=>({bytes:data.length,gzip:gzipSync(data).length});
async function build() {
  assert.equal(digest(shell),'f78a60a09aab76f1e049733637c30e0cceb047b86f0db01eb0ba66307e340000','Unexpected email baseline');
  assert.equal(shell.split(oldJs).length,3);
  assert.equal(shell.split(oldCss).length,2);
  const esbuild=require(process.env.QIYU_ESBUILD_MODULE || 'esbuild');
  assert.equal(esbuild.version,'0.25.12','Use the reviewed email builder version');
  const result=await esbuild.build({
    // The email shell and ES modules are UTF-8. Keep Chinese copy compact.
    entryPoints:[path.join(overlay,'app.js')],bundle:true,format:'esm',charset:'utf8',minify:true,write:false,
    plugins:[{name:'email-overlay',setup(b){
      if(process.env.QIYU_LOCAL_ROLE_DIALOGUE==='kimi-k3-v9'){
        b.onLoad({filter:/(?:^|[\\/])app\.js$/},args=>{
          if(args.path!==path.join(overlay,'app.js'))return;
          const original=fs.readFileSync(args.path,'utf8');
          assert.equal(original.split('阿里云百炼通义').length,3,'Recheck local text consent');
          const contents=original.replaceAll('阿里云百炼通义','阿里云百炼北京渠道的 Kimi K3')
            .replace('百炼声明不会使用客户数据训练模型。','')
            .replace('通义 · 自由聊天','Kimi K3 · 自由聊天');
          return {contents,loader:'js'};
        });
      }
      b.onResolve({filter:/^\.\//},args=>{
        for(const folder of [overlay,shared]) {
          const file=path.resolve(folder,args.path.split('?')[0]);
          if(file.startsWith(folder+path.sep) && fs.existsSync(file)) return {path:file};
        }
        throw Error('Email module missing '+args.path);
      });
    }}]
  });
  const script=Buffer.from(result.outputFiles[0].contents);
  const style=Buffer.concat([fs.readFileSync(path.join(shared,'morning-album.css')),Buffer.from('\n'),
    fs.readFileSync(path.join(shared,'role-creation.css')),Buffer.from('\n'),
    fs.readFileSync(path.join(overlay,'cn-membership.css'))]);
  const js='home-'+digest(script).slice(0,16)+'.js';
  const css='morning-album-'+digest(style).slice(0,16)+'.css';
  const html=Buffer.from(shell.replaceAll(oldJs,js).replace(oldCss,css));
  const files={[js]:script,[css]:style,'index.html':html};
  const metrics={baseline:{js:size(original(oldJs)),css:size(original(oldCss))},candidate:{js:size(script),css:size(style)},
    files:Object.fromEntries(Object.entries(files).map(([name,buf])=>[name,digest(buf)]))};
  const out=path.resolve(process.argv[2]||path.join(root,'output','qiyu-role-creation-v3-review',digest(html).slice(0,16)));
  fs.mkdirSync(out,{recursive:true});
  for(const [name,buf] of Object.entries({...files,'build.json':Buffer.from(JSON.stringify(metrics,null,2))})) {
    const dest=path.join(out,name);
    if(fs.existsSync(dest)) assert.equal(digest(fs.readFileSync(dest)),digest(buf),'Choose an empty candidate directory');
    else fs.writeFileSync(dest,buf,{flag:'wx'});
  }
  console.log(JSON.stringify({out,...metrics}));
}
build().catch(e=>{console.error(e.message);process.exitCode=1;});
