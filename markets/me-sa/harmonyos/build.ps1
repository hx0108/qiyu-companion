#Requires -Version 7.0
param([ValidatePattern('^QiyuME[0-9]{2}$')][string]$Project='QiyuME01')
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$base='E:\QiyuHarmonyBuild'
$work=Join-Path $base $Project
$sdk="$base\DevEco"
$main="$work\entry\src\main"
foreach($dir in @($base,$work,"$work\entry","$work\entry\src",$main,"$main\ets","$work\AppScope","$work\build-profile.json5")){
  if((Get-Item -LiteralPath $dir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected link in ME project'}
}
$pkg=(Get-Content "$work\AppScope\app.json5" -Raw|ConvertFrom-Json).app
if($pkg.bundleName -cne 'com.qiyu.companion.me.dev' -or $pkg.versionName -cne '0.1.2' -or $pkg.versionCode -ne 3){throw 'Wrong app'}
$brandHash=(Get-FileHash -LiteralPath "$PSScriptRoot\..\brand\app-icon.png").Hash
if($brandHash -cne '5C8A4777433E06DDB95B796A19AB77F5CBEAB565CC4FB0788F968B618539853C'){throw 'Unreviewed brand source'}
if((Get-FileHash -LiteralPath "$work\AppScope\resources\base\media\samarna.png").Hash -ne $brandHash){throw 'Stale launcher image'}
$labels=@{base='Samarna';en='Samarna';ar='سَمَرنا'}
foreach($locale in $labels.Keys){
  $strings=(Get-Content -LiteralPath "$work\AppScope\resources\$locale\element\string.json" -Raw|ConvertFrom-Json).string
  if($strings.Count -ne 1 -or $strings[0].name -cne 'app_name' -or $strings[0].value -cne $labels[$locale]){throw "Wrong label: $locale"}
}
$mod=(Get-Content "$main\module.json5" -Raw|ConvertFrom-Json).module
if(($mod.requestPermissions.name -join ',') -cne 'ohos.permission.INTERNET'){throw 'Wrong permissions'}
foreach($name in @('pages\Index.ets','entryability\EntryAbility.ets','data\Site.ts')){
  $source=Join-Path $PSScriptRoot (Split-Path $name -Leaf)
  if((Get-FileHash -LiteralPath "$main\ets\$name").Hash -ne (Get-FileHash -LiteralPath $source).Hash){throw "Stale ME source: $name"}
}
$profilePath="$work\build-profile.json5"
$raw=Get-Content -LiteralPath $profilePath -Raw
if(!(Test-Path -LiteralPath "$work\.sign\sign-config.json5")){throw 'Save the DevEco debug signing configuration in the ME project first'}
if($raw -notmatch '"signingConfig"\s*:' -and $raw -notmatch 'signingConfigs'){
  $profile=$raw|ConvertFrom-Json
  if($profile.app.products.Count -ne 1 -or $profile.app.products[0].name -cne 'default'){throw 'Unexpected product'}
  Copy-Item -LiteralPath $profilePath -Destination "$work\build-profile.before-$([guid]::NewGuid().ToString('N'))"
  $profile.app.products[0]|Add-Member -NotePropertyName signingConfig -NotePropertyValue 'default'
  $profile|ConvertTo-Json -Depth 15|Set-Content -LiteralPath $profilePath -Encoding utf8NoBOM
}
$cmd=[Diagnostics.ProcessStartInfo]::new("$sdk\tools\node\node.exe")
$cmd.WorkingDirectory=$work
$cmd.UseShellExecute=$false
$cmd.CreateNoWindow=$true
$cmd.RedirectStandardOutput=$true
$cmd.RedirectStandardError=$true
$e=$cmd.Environment
$e.Clear()
foreach ($key in 'SystemRoot','windir','ComSpec','PATHEXT','SystemDrive','OS','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS','USERPROFILE','HOME','APPDATA','LOCALAPPDATA','USERNAME','HOMEDRIVE','HOMEPATH') {
  $e[$key]=[Environment]::GetEnvironmentVariable($key)
}
$e['PATH']="$sdk\tools\node;$sdk\tools\ohpm\bin;$sdk\tools\hvigor\bin;$sdk\jbr\bin;$env:SystemRoot\System32;$env:SystemRoot"
$e['JAVA_HOME']="$sdk\jbr"
$e['DEVECO_SDK_HOME']="$sdk\sdk"
$e['HVIGOR_USER_HOME']="$base\BuildUser\.hvigor"
$e['npm_config_cache']="$base\BuildUser\npm-cache"
$e['npm_config_offline']='true'
$e['TEMP']="$base\Temp"
$e['TMP']="$base\Temp"
foreach ($arg in "$sdk\tools\hvigor\bin\hvigorw.js",'assembleHap','--mode','module','-p','module=entry@default','-p','product=default','-p','buildMode=debug','--no-daemon','--no-parallel','--analyze=false'){
  $cmd.ArgumentList.Add($arg)
}
$job=[Diagnostics.Process]::Start($cmd)
$o=$job.StandardOutput.ReadToEndAsync()
$err=$job.StandardError.ReadToEndAsync()
$job.WaitForExit()
$log=($o.Result+[Environment]::NewLine+$err.Result) -replace '\x1b\[[0-9;]*m',''
$log -split '\r?\n'|Where-Object {$_ -match 'BUILD (SUCCESS|FAILED)|No signingConfig|Error Code:|ArkTS Compiler Error|^ERROR: |ERR_PNPM|FAILURE:|[0-9]+ actionable tasks|^> hvigor ERROR: |^> hvigor Finished :entry:default@SignHap' -and $_ -notmatch '(?i)key|token|password|\.p7b|profile file|certificate|alias|\.cer|user id|\.p12|\.jks|\.ohos'} |ForEach-Object {$_.Substring(0,[Math]::Min(154,$_.Length))}|Select-Object -Last 16
if($job.ExitCode -ne 0){throw "Build failed ($($job.ExitCode))"}
$hap="$work\entry\build\default\outputs\default\entry-default-signed.hap"
if(!(Test-Path -LiteralPath $hap)){throw 'Missing signed ME HAP'}
$before=(Get-FileHash -LiteralPath $hap).Hash
$reader=[IO.Compression.ZipFile]::OpenRead($hap)
function Get-QiyuSaudiEntryText([string]$name){
  $stream=[IO.StreamReader]::new($reader.GetEntry($name).Open())
  try{$stream.ReadToEnd()}finally{$stream.Dispose()}
}
try{
  $m=Get-QiyuSaudiEntryText 'module.json'|ConvertFrom-Json
  if($m.app.bundleName -cne $pkg.bundleName -or $m.app.versionName -cne $pkg.versionName -or $m.app.versionCode -ne $pkg.versionCode -or
    $m.app.debug -ne $true -or $m.app.buildMode -cne 'debug' -or ($m.module.requestPermissions.name -join ',') -cne 'ohos.permission.INTERNET' -or
    $m.module.abilities.Count -ne 1 -or $m.module.mainElement -cne 'EntryAbility' -or ($m.module.deviceTypes -join ',') -cne 'phone'){throw 'Unexpected HAP metadata'}
  $entries=@($reader.Entries.FullName)
  $ability=$m.module.abilities[0]
  if($m.app.icon -cne '$media:samarna' -or $ability.icon -cne $m.app.icon -or $ability.startWindowIcon -cne $m.app.icon -or
    $m.app.label -cne '$string:app_name' -or $ability.label -cne $m.app.label -or $entries -match '/qiyu_me\.svg$'){throw 'Wrong launcher resources'}
  $resourceIndex=Get-QiyuSaudiEntryText 'resources.index'
  if(!$resourceIndex.Contains($labels.ar) -or !$resourceIndex.Contains($labels.en) -or $resourceIndex.Contains('Qiyu ME')){throw 'Wrong compiled labels'}
  $png=$reader.GetEntry('resources/base/media/samarna.png').Open()
  # DevEco resamples this 1254px source to 512px. Pin the reviewed SDK output as well.
  try{$packedHash=(Get-FileHash -InputStream $png).Hash}finally{$png.Dispose()}
  if($packedHash -cne $brandHash -and $packedHash -cne '2F781F07139CB1EB5D09AE87A5AA55D297BC42BB1314D2B8E109D7C08A931B2A'){
    throw 'Unreviewed launcher image in HAP'
  }
  if($entries -match '(^|/)(\.sign|\.env|rawfile|operator\.json)(/|$)|\.(p7b|p12|cer|pem|keystore|key)$'){throw 'Unexpected resources'}
  $code=Get-QiyuSaudiEntryText 'ets/modules.abc'
  if(!$code.Contains('https://me.qualisense.top:18443') -or !$code.Contains('/ar') -or !$code.Contains('/en') -or
    $code -match 'qiyu\.qualisense|openapi\.alipay|membertest|\.companion\.dev'){throw 'Wrong ME destination'}
}finally{$reader.Dispose()}
$private=Join-Path $work ('verify-'+[guid]::NewGuid().ToString('N').Substring(0,12))
$null=New-Item -ItemType Directory -Path $private
Push-Location $private
try{
  $result=& "$sdk\jbr\bin\java.exe" -jar "$sdk\sdk\default\openharmony\toolchains\lib\hap-sign-tool.jar" verify-app -inFile $hap -outCertChain verify.cer -outProfile verify.p7b 2>&1
  if($LASTEXITCODE -ne 0 -or !(Test-Path verify.cer) -or !(Test-Path verify.p7b)){throw 'SDK signature verification failed'}
  if((Get-FileHash -LiteralPath $hap).Hash -ne $before){throw 'HAP changed'}
  [pscustomobject]@{bundle=$pkg.bundleName;version=$pkg.versionName;permission='INTERNET';debug=$true;signature='verified';sha256=$before;size=(Get-Item $hap).Length;iconSha256=$packedHash}
}finally{Pop-Location}
