#Requires -Version 7.0
# Run from PowerShell 7. Use -Destination to choose a new, unused build directory.
[CmdletBinding()]
param([string]$Destination = 'E:\QiyuHarmonyBuild\QiyuDev')

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Check each component before descending into it, including junctions above the project.
function Assert-QiyuLocalPath([string]$Path) {
    $current = [IO.Path]::GetPathRoot($Path)
    foreach ($part in $Path.Substring($current.Length).Split('\')) {
        $current = [IO.Path]::Combine($current, $part)
        if (!(Test-Path -LiteralPath $current)) { break }
        $item = Get-Item -LiteralPath $current -Force
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType) {
            throw "不复制链接或重解析点：$current"
        }
    }
}

if (!$IsWindows -or $Destination -notmatch '^[a-z]:[\\/]' -or
    $Destination.Substring(3) -match '[:*?"<>|\[\]\x00-\x1f]|(?:^|[\\/])(?:\.{1,2}|[^\\/]*[. ])(?:[\\/]|$)') {
    throw '请用 -Destination 指定本地磁盘上的绝对路径，不能含 .. 或通配符。'
}
$destinationRoot = [IO.Path]::GetFullPath($Destination).TrimEnd('\')
if ($destinationRoot.Length -le 2) { throw '不能选择磁盘根目录。' }
Assert-QiyuLocalPath $destinationRoot
if (Test-Path -LiteralPath $destinationRoot) {
    throw '目标已存在。请使用 -Destination 指定尚不存在的新目录。'
}
Assert-QiyuLocalPath $PSScriptRoot
if ($destinationRoot.StartsWith($PSScriptRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw '请用 -Destination 指定源工程以外的新目录。'
}

$files = @(
    'build-profile.json5', 'hvigorfile.ts', 'oh-package.json5', 'hvigor\hvigor-config.json5',
    'AppScope\app.json5', 'AppScope\resources\base\element\string.json',
    'entry\build-profile.json5', 'entry\hvigorfile.ts', 'entry\oh-package.json5',
    'entry\src\main\module.json5', 'entry\src\main\resources\base\profile\main_pages.json',
    'entry\src\main\resources\base\element\color.json'
)
# Only direct children of the listed source and media folders. No recursive project copy.
$folders = [ordered]@{
    'AppScope\resources\base\media' = 'svg|png'
    'entry\src\main\resources\base\media' = 'svg|webp|jpeg|png'
    'entry\src\main\ets\pages' = 'ets|ts'
    'entry\src\main\ets\entryability' = 'ets|ts'
    'entry\src\main\ets\data' = 'ets|ts'
}
foreach ($folder in $folders.Keys) {
    $source = [IO.Path]::Combine($PSScriptRoot, $folder)
    Assert-QiyuLocalPath $source
    if (!(Test-Path -LiteralPath $source -PathType Container)) { continue }
    foreach ($file in Get-ChildItem -LiteralPath $source -File) {
        if ($file.Name -match ('^[\p{L}\d_-]+\.(' + $folders[$folder] + ')$') -and
            $file.Name -notmatch '(Test|Spec)\.(ets|ts)$|^(signing|keystore)') {
            $files += [IO.Path]::Combine($folder, $file.Name)
        }
    }
}
foreach ($relative in $files) {
    $source = [IO.Path]::Combine($PSScriptRoot, $relative)
    Assert-QiyuLocalPath $source
    if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw "缺少源文件：$relative" }
    if ($relative.EndsWith('build-profile.json5') -and
        [IO.File]::ReadAllText($source) -match '(?i)signingConfigs?|storePassword|keyPassword') {
        throw '工程包含签名配置。请只在隔离的构建目录中配置签名。'
    }
}

# No -Force, no overwrite and no cleanup of existing directories.
$null = New-Item -Path $destinationRoot -ItemType Directory
foreach ($relative in $files) {
    $target = [IO.Path]::Combine($destinationRoot, $relative)
    Assert-QiyuLocalPath $target
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
    [IO.File]::Copy([IO.Path]::Combine($PSScriptRoot, $relative), $target, $false)
}
Write-Output $destinationRoot
