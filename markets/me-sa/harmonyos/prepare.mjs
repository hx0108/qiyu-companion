import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const main = 'entry/src/main/'
const resources = 'AppScope/resources/base/'
const here = fileURLToPath(new URL('.',import.meta.url))
const template = path.resolve(here,'../../../apps/harmonyos')
const read = file => readFileSync(path.join(template,file),'utf8')
const json = data => JSON.stringify(data,null,2)+'\n'

export function projectFiles(){
  const files = new Map()
  for(const name of ['build-profile.json5','hvigorfile.ts','oh-package.json5','hvigor/hvigor-config.json5',
    'entry/oh-package.json5','entry/build-profile.json5','entry/hvigorfile.ts',main+'resources/base/profile/main_pages.json']){
    const body=read(name)
    assert(!/signingConfig|keyPassword|storePassword|https?:\/\//i.test(body))
    files.set(name,body)
  }
  const {module} = JSON.parse(read(main+'module.json5'))
  assert.equal(module.abilities.length,1)
  assert.deepEqual(module.requestPermissions,[{name:'ohos.permission.INTERNET'}])
  const icon='$media:samarna'
  Object.assign(module.abilities[0],{icon,startWindowIcon:icon})
  files.set(main+'module.json5',json({module}))
  files.set('AppScope/app.json5',json({app:{
    bundleName:'com.qiyu.companion.me.dev',vendor:'qiyu',versionCode:3,versionName:'0.1.2',icon,label:'$string:app_name'
  }}))
  for(const [locale,value] of [['base','Samarna'],['en','Samarna'],['ar','سَمَرنا']]){
    files.set(`AppScope/resources/${locale}/element/string.json`,json({string:[{name:'app_name',value}]}))
  }
  files.set(resources+'media/samarna.png',readFileSync(path.join(here,'../brand/app-icon.png')))
  files.set(main+'resources/base/element/color.json',json({color:[{name:'start_window_background',value:'#FFF8EC'}]}))
  for(const [file,dest] of [['Index.ets',main+'ets/pages/'],['Site.ts',main+'ets/data/'],
    ['EntryAbility.ets',main+'ets/entryability/']]){
    files.set(dest+file,readFileSync(path.join(here,file),'utf8'))
  }
  return files
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const dir=path.resolve(process.argv[2] || '.')
  assert.match(dir,/^E:\\QiyuHarmonyBuild\\QiyuME[0-9]{2}$/)
  assert.equal(realpathSync(path.dirname(dir)),path.dirname(dir))
  assert(!existsSync(dir),'Use a new QiyuME project number')
  const files=projectFiles()
  mkdirSync(dir)
  for(const [file,body] of files){
    const to=path.join(dir,file)
    mkdirSync(path.dirname(to),{recursive:true})
    writeFileSync(to,body,{flag:'wx'})
  }
  console.log('Prepared Samarna 0.1.2',dir,files.size,'files')
}
