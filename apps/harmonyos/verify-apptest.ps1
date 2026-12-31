#Requires -Version 7.0
# Checks the build's payload, not the publisher's identity or store eligibility.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Path,
    [string]$BundleName = 'com.qiyu.companion',
    [string]$VersionName = '0.4.0',
    [int]$VersionCode = 5
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Read-QiyuEntry([IO.Compression.ZipArchive]$Archive, [string]$Name) {
    $stream = [IO.StreamReader]::new($Archive.GetEntry($Name).Open())
    try { $stream.ReadToEnd() } finally { $stream.Dispose() }
}

$package = Get-Item -LiteralPath $Path
if ($package.Name -notlike '*-unsigned.app' -or $BundleName -match '\.(dev|debug)$') {
    throw '只检查独立的未签名邀请测试候选包。'
}
$app = [IO.Compression.ZipFile]::OpenRead($package.FullName)
try {
    if (($app.Entries.FullName | Sort-Object) -join ',' -cne 'entry-default.hap,pac.json,pack.info') {
        throw '外层 APP 包含额外文件或缺少必要内容。'
    }
    $info = (Read-QiyuEntry $app 'pack.info' | ConvertFrom-Json).summary
    if ($info.app.bundleName -cne $BundleName -or $info.app.version.name -cne $VersionName -or
        $info.app.version.code -ne $VersionCode -or $info.modules.Count -ne 1 -or $info.modules[0].apiVersion.compatible -ne 12) {
        throw 'APP 包名、版本或兼容性不符。'
    }
    $hap = [IO.Compression.ZipArchive]::new($app.GetEntry('entry-default.hap').Open())
    try {
        if ($hap.Entries.FullName -match '(^|/)(\.sign|META-INF|debug)(/|$)|\.(p7b|p12|cer|pem|keystore|map|key)$') {
            throw '发现不应附带的文件。'
        }
        $manifest = Read-QiyuEntry $hap 'module.json' | ConvertFrom-Json
        $identity = $manifest.app
        $entry = $manifest.module
        if ($identity.bundleName -cne $BundleName -or $identity.versionName -cne $VersionName -or
            $identity.versionCode -ne $VersionCode -or $identity.debug -isnot [bool] -or
            $identity.debug -or $identity.buildMode -cne 'release') {
            throw '内层 HAP 身份或构建模式不符。'
        }
        if (($entry.requestPermissions.name -join ',') -cne 'ohos.permission.INTERNET' -or
            ($entry.deviceTypes -join ',') -cne 'phone' -or $entry.mainElement -cne 'EntryAbility' -or
            $entry.abilities.Count -ne 1 -or $identity.icon -cne '$media:qiyu_mint' -or
            $entry.abilities[0].icon -cne $identity.icon -or $entry.abilities[0].startWindowIcon -cne $identity.icon -or
            !$hap.GetEntry('resources/base/media/qiyu_mint.png')) {
            throw '权限、设备类型、入口或图标与预期不符。'
        }
        $pages = Read-QiyuEntry $hap 'resources/base/profile/main_pages.json' | ConvertFrom-Json
        $code = Read-QiyuEntry $hap 'ets/modules.abc'
        if (($pages.src -join ',') -cne 'pages/Index' -or $code.Contains('com.qiyu.companion.dev') -or
            !$code.Contains('https://qiyu.qualisense.top/api/email-pilot/')) {
            throw '注册页面或目标站点不符。'
        }
    } finally { $hap.Dispose() }
} finally { $app.Dispose() }

[pscustomobject]@{
    Path = $package.FullName
    BundleName = $identity.bundleName
    VersionName = $identity.versionName
    VersionCode = $identity.versionCode
    Length = $package.Length
    SHA256 = (Get-FileHash -LiteralPath $package.FullName -Algorithm SHA256).Hash
}
