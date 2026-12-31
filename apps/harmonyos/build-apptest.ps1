#Requires -Version 7.0
# Unsigned staging only. Never open the phone's DevEco project or its signing profile.
[CmdletBinding()]
param(
    [ValidatePattern('^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$')]
    [string]$BundleName = 'com.qiyu.companion',
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string]$VersionName = '0.4.0',
    [ValidateRange(1, 2147483647)]
    [int]$VersionCode = 5,
    [string]$BuildRoot = 'E:\QiyuHarmonyBuild'
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($BundleName -match '\.(dev|debug)$') { throw '邀请测试不能使用调试包名。' }

$root = (Get-Item -LiteralPath $BuildRoot).FullName
$sdk = Join-Path $root 'DevEco'
$userDir = Join-Path $root 'BuildUser'
$work = Join-Path $root ('AppTest-' + [guid]::NewGuid().ToString('N').Substring(0, 12))
$null = & "$PSScriptRoot\prepare-local.ps1" -Destination $work
$manifest = Join-Path $work 'AppScope\app.json5'
$meta = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
$meta.app.bundleName = $BundleName
$meta.app.versionName = $VersionName
$meta.app.versionCode = $VersionCode
$meta | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $manifest -Encoding utf8NoBOM

# Limit configuration to the child process and use the existing offline tool cache.
$command = [Diagnostics.ProcessStartInfo]::new("$sdk\tools\node\node.exe")
$command.WorkingDirectory = $work
$command.UseShellExecute = $false
$command.CreateNoWindow = $true
$settings = $command.Environment
$settings.Clear()
foreach ($key in 'SystemRoot','windir','ComSpec','PATHEXT','SystemDrive','OS','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS') {
    $settings[$key] = [Environment]::GetEnvironmentVariable($key)
}
$settings['PATH'] = "$sdk\tools\node;$sdk\tools\ohpm\bin;$sdk\tools\hvigor\bin;$sdk\jbr\bin;$env:SystemRoot\System32;$env:SystemRoot"
$settings['JAVA_HOME'] = "$sdk\jbr"
$settings['DEVECO_SDK_HOME'] = "$sdk\sdk"
$settings['USERPROFILE'] = $userDir
$settings['HOME'] = $userDir
$settings['APPDATA'] = "$userDir\AppData\Roaming"
$settings['LOCALAPPDATA'] = "$userDir\AppData\Local"
$settings['npm_config_cache'] = "$userDir\npm-cache"
$settings['npm_config_offline'] = 'true'
$settings['TEMP'] = "$root\Temp"
$settings['TMP'] = "$root\Temp"
foreach ($arg in "$sdk\tools\hvigor\bin\hvigorw.js",'assembleApp','--mode','project','-p','product=default',
    '-p','buildMode=release','--no-daemon','--no-parallel','--analyze=false') {
    $command.ArgumentList.Add($arg)
}
Write-Host "AppTest $BundleName $VersionName ($VersionCode) $work"
$job = [Diagnostics.Process]::Start($command)
$job.WaitForExit()
if ($job.ExitCode -ne 0) { throw "assembleApp failed ($($job.ExitCode))" }
$packages = @(Get-ChildItem -LiteralPath "$work\build\outputs" -File -Recurse -Filter '*-unsigned.app')
if ($packages.Count -ne 1) { throw '未生成唯一未签名 .app。' }
& "$PSScriptRoot\verify-apptest.ps1" -Path $packages[0].FullName -BundleName $BundleName -VersionName $VersionName -VersionCode $VersionCode
