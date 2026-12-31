[CmdletBinding(DefaultParameterSetName='Interactive')]
param(
    [Parameter(Mandatory=$true,ParameterSetName='Status')][switch]$Status,
    [Parameter(Mandatory=$true,ParameterSetName='Test')][switch]$SelfTest
)
# Windows PowerShell 5.1. No executable arguments, application settings or provider connections.
Set-StrictMode -Version 3
$ErrorActionPreference = 'Stop'
$Utf8 = [Text.UTF8Encoding]::new($false,$true)
$Kinds = @('resend-webhook','resend-api','cohort')

function Read-PilotHidden([string]$Prompt) {
    $entry = Read-Host -Prompt $Prompt -AsSecureString
    $ptr = [IntPtr]::Zero
    try {
        $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($entry)
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    } finally {
        if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
        $entry.Dispose()
    }
}

function Test-PilotSecret([string]$Kind,[string]$Value) {
    if ($Kind -ceq 'resend-api') { return [regex]::IsMatch($Value,'\Are_[a-zA-Z0-9_-]{12,200}\z') }
    if ($Kind -cne 'resend-webhook' -or ![regex]::IsMatch($Value,'\Awhsec_[a-zA-Z0-9+/]{32,128}={0,2}\z')) { return $false }
    $bytes = $null
    try {
        $bytes = [Convert]::FromBase64String($Value.Substring(6))
        return [Convert]::ToBase64String($bytes) -ceq $Value.Substring(6)
    } catch { return $false }
    finally { if ($null -ne $bytes) { [Array]::Clear($bytes,0,$bytes.Length) } }
}

function Test-PilotAddress([string]$Address) {
    if ($Address.Length -gt 254 -or ![regex]::IsMatch($Address,'\A[!-~]+\z')) { return $false }
    $parts = $Address.Split('@')
    if ($parts.Length -ne 2 -or $parts[0].Length -gt 64) { return $false }
    $atom = '[a-zA-Z0-9!#$%&''*+/=?^_\x60{|}~-]+'
    if (![regex]::IsMatch($parts[0],'\A'+$atom+'(?:\.'+$atom+')*\z')) { return $false }
    $domain = $parts[1].ToLowerInvariant()
    $labels = $domain.Split('.')
    if ($labels.Length -lt 2 -or $labels[-1] -notmatch '[a-z]' -or
        $labels[-1] -in @('invalid','localhost','local','test','example') -or
        $domain -match '(^|\.)example\.(org|com|net)$') { return $false }
    foreach ($part in $labels) {
        if (![regex]::IsMatch($part,'\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z')) { return $false }
    }
    return $true
}

function Assert-PilotRecord($Record,[string]$Kind) {
    if ($Kind -cnotin $Kinds -or $Record.version -ne 1 -or $Record.kind -cne $Kind) { throw 'RECORD' }
    if ($Kind -ceq 'cohort') {
        if ($Record.voluntaryAdults -isnot [bool] -or !$Record.voluntaryAdults -or
            $Record.emails -isnot [array] -or $Record.emails.Count -notin (1..5)) { throw 'COHORT' }
        $seen = @()
        foreach ($address in $Record.emails) {
            if ($address -isnot [string] -or !(Test-PilotAddress $address) -or
                $address -cne $address.ToLowerInvariant() -or $address -in $seen) { throw 'ADDRESS' }
            $seen += $address
        }
    } elseif ($Record.value -isnot [string] -or !(Test-PilotSecret $Kind $Record.value)) { throw 'SECRET' }
}

function Assert-PilotPath([string]$Path,[bool]$Folder) {
    if (!(Test-Path -LiteralPath $Path)) { return }
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -ne $Folder -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'PATH' }
    if (!$Folder -and ($item.Length -lt 1 -or $item.Length -gt 16384)) { throw 'SIZE' }
}

function Read-PilotRecord([string]$Path,[string]$Kind) {
    Assert-PilotPath $Path $false
    if (![IO.File]::Exists($Path)) { return $null }
    $entropy = $Utf8.GetBytes('Qiyu-SA/Pilot/v1/'+$Kind)
    $raw = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($Path),$entropy,
        [Security.Cryptography.DataProtectionScope]::CurrentUser)
    try {
        $record = ConvertFrom-Json -InputObject ($Utf8.GetString($raw))
        Assert-PilotRecord $record $Kind
        return $record
    } finally { [Array]::Clear($raw,0,$raw.Length) }
}

function Save-PilotRecord([string]$Root,$Record,[bool]$Updating) {
    $kind = $Record.kind
    Assert-PilotRecord $Record $kind
    Assert-PilotPath $Root $true
    $dest = Join-Path $Root ($kind+'.dpapi')
    Assert-PilotPath $dest $false
    if ([IO.File]::Exists($dest) -ne $Updating) { throw 'CHANGED' }
    if ($Updating) { $null = Read-PilotRecord $dest $kind }
    $id = [guid]::NewGuid().ToString('N')
    $temp = Join-Path $Root ($kind+'.'+$id+'.tmp')
    $backup = Join-Path $Root ($kind+'.'+$id+'.bak.dpapi')
    $raw = $Utf8.GetBytes((ConvertTo-Json -InputObject $Record -Compress))
    $entropy = $Utf8.GetBytes('Qiyu-SA/Pilot/v1/'+$kind)
    try {
        $sealed = [Security.Cryptography.ProtectedData]::Protect($raw,$entropy,
            [Security.Cryptography.DataProtectionScope]::CurrentUser)
    } finally { [Array]::Clear($raw,0,$raw.Length) }
    $stream = [IO.File]::Open($temp,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try {
        try { $stream.Write($sealed,0,$sealed.Length); $stream.Flush($true) } finally { $stream.Dispose() }
        $null = Read-PilotRecord $temp $kind
        if ($Updating) { [IO.File]::Replace($temp,$dest,$backup) }
        else { [IO.File]::Move($temp,$dest) }
    } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}

function Get-PilotStatus([string]$Root) {
    $webhook = Read-PilotRecord (Join-Path $Root 'resend-webhook.dpapi') 'resend-webhook'
    $api = Read-PilotRecord (Join-Path $Root 'resend-api.dpapi') 'resend-api'
    $list = Read-PilotRecord (Join-Path $Root 'cohort.dpapi') 'cohort'
    $n = if ($null -eq $list) { 0 } else { $list.emails.Count }
    return [pscustomobject]@{resendApi=($null -ne $api);resendWebhook=($null -ne $webhook)
        count=$n;voluntaryAdults=($null -ne $list);fiveListed=($n -eq 5);readable=$true}
}

function Edit-PilotInputs([string]$Root) {
    Write-Host '栖语中东版 · 本机加密录入'
    Write-Host '仅保存在当前 Windows 账户，不上传、不发信、不开通。输入内容以星号代替。'
    Write-Host '请勿把密钥、名单或验证码发给聊天助手。更新时会在本机保留旧版加密副本。'
    while ($true) {
        $state = Get-PilotStatus $Root
        $yes = @('未录入','已录入')
        Write-Host ("回调签名密钥 {0}    可选的 API Key 副本 {1}    名单 {2}/5" -f $yes[[int]$state.resendWebhook],$yes[[int]$state.resendApi],$state.count)
        Write-Host '此处只统计本机加密副本。项目 .env 已配置 Resend_API_KEY 时无需选 2，录入名单请选择 3。'
        if ($state.fiveListed) { Write-Host '名单已满，仍需运营者确认和发布，当前未开通。' }
        else { Write-Host '不足 5 人，仅保存草稿，不能开通。' }
        Write-Host '1 录入或更新 Webhook 签名密钥    2 录入或更新 Resend API Key'
        Write-Host '3 新增或补齐名单    4 重新录入整份名单    0 退出'
        $action = Read-PilotHidden '输入数字并回车'
        if ($action -eq '0' -or !$action) { return }
        if ($action -notin @('1','2','3','4')) { continue }
        $kind = $Kinds[[Math]::Min([int]$action-1,2)]
        $prior = Read-PilotRecord (Join-Path $Root ($kind+'.dpapi')) $kind
        $updating = $null -ne $prior
        if ($updating -and $action -ne '3' -and (Read-PilotHidden '已有记录。输入 UPDATE 确认替换，直接回车取消') -cne 'UPDATE') { continue }
        if ($kind -ne 'cohort') {
            $prefix = if ($action -eq '1') { 'whsec_' } else { 're_' }
            $value = Read-PilotHidden ("粘贴以 {0} 开头的完整内容，直接回车取消" -f $prefix)
            if (!$value) { continue }
            if (!(Test-PilotSecret $kind $value)) { Write-Host '格式不正确，请核对选项和完整内容。'; continue }
            if ($value -cne (Read-PilotHidden '再次粘贴确认')) { Write-Host '两次输入不同，未保存。'; continue }
            $record = [pscustomobject]@{version=1;kind=$kind;value=$value}
        } else {
            $emails = @()
            if ($action -eq '3' -and $updating) { $emails = @($prior.emails) }
            $start = $emails.Count
            if ($start -ge 5) { Write-Host '如需变更，请选 4。'; continue }
            Write-Host '仅录入已满 18 岁、本人自愿参加沙特测试且同意提供邮箱用于邀请和登录验证的参与者。'
            Write-Host '请先核实本人同意并另行保留依据。此处仅记录你的确认，不替代参与者同意或上线许可。'
            if ((Read-PilotHidden '已确认以上每一项请输入 YES，直接回车取消') -cne 'YES') { continue }
            while ($emails.Count -lt 5) {
                $address = Read-PilotHidden ("第 {0} 位英文邮箱。直接回车结束并保存本次新增" -f ($emails.Count+1))
                if (!$address) { break }
                if (!(Test-PilotAddress $address)) { Write-Host '邮箱格式或域名无效。'; continue }
                if ($address -in $emails) { Write-Host '邮箱已在名单中，请换一个。'; continue }
                if ($address -ine (Read-PilotHidden '再次输入同一邮箱确认')) { Write-Host '两次输入不同，请重新录入。'; continue }
                $emails += $address.ToLowerInvariant()
            }
            if ($emails.Count -eq $start) { continue }
            $record = [pscustomobject]@{version=1;kind='cohort';emails=$emails;voluntaryAdults=$true}
        }
        Save-PilotRecord $Root $record $updating
        $prior = $record = $value = $address = $emails = $null
        Write-Host '本次录入已加密保存。'
    }
}

function Assert-PilotLocal([string]$Folder) {
    if ($Folder -notmatch '^[a-zA-Z]:\\' -or
        [IO.DriveInfo]::new([IO.Path]::GetPathRoot($Folder)).DriveType -ne [IO.DriveType]::Fixed) { throw 'LOCAL_ONLY' }
    Assert-PilotPath $Folder $true
}

function Invoke-PilotSelfTest {
    # Never resolve the actual pilot directory in this mode.
    $temp = [IO.Path]::GetTempPath()
    Assert-PilotLocal $temp
    $testDir = Join-Path $temp ('qiyu-sa-test-'+[guid]::NewGuid().ToString('N'))
    if (Test-Path -LiteralPath $testDir) { throw 'TEMP' }
    $null = [IO.Directory]::CreateDirectory($testDir)
    try {
        $initial = Get-PilotStatus $testDir
        if ($initial.count -or $initial.resendApi -or $initial.resendWebhook -or $initial.fiveListed) { throw 'EMPTY' }
        $random = [guid]::NewGuid().ToString('N')
        $api = [pscustomobject]@{version=1;kind='resend-api';value=('re_'+$random)}
        $hook = [pscustomobject]@{version=1;kind='resend-webhook';value=('whsec_'+[Convert]::ToBase64String($Utf8.GetBytes($random)))}
        foreach ($bad in @('whsec_',('whsec_'+('A'*33)),('whsec_'+('A'*32)+'=='),$api.value,($hook.value+' '))) {
            if (Test-PilotSecret 'resend-webhook' $bad) { throw 'BAD_HOOK' }
        }
        foreach ($bad in @($hook.value,'re_short',('re_'+('a'*201)),('re_'+$random+'='))) {
            if (Test-PilotSecret 'resend-api' $bad) { throw 'BAD_API' }
        }
        foreach ($bad in @('bad@localhost','a..b@abc.sa','a@abc.test','x@-invalid.sa','a@b.123',
            'a@example.org','a@b@c.sa','姓名@abc.sa','a@b.sa ','a@b..sa')) {
            if (Test-PilotAddress $bad) { throw 'BAD_MAIL' }
        }
        Save-PilotRecord $testDir $hook $false
        $partial = Get-PilotStatus $testDir
        if (!$partial.resendWebhook -or $partial.resendApi -or $partial.count) { throw 'PARTIAL' }
        Save-PilotRecord $testDir $api $false
        $mails = @(1..5 | ForEach-Object { 'synthetic'+$_+'@'+$random+'.sa' })
        $list = [pscustomobject]@{version=1;kind='cohort';emails=@($mails[0]);voluntaryAdults=$true}
        Save-PilotRecord $testDir $list $false
        $draft = Get-PilotStatus $testDir
        if ($draft.count -ne 1 -or $draft.fiveListed) { throw 'DRAFT' }
        $list.emails = $mails
        Save-PilotRecord $testDir $list $true
        $final = Get-PilotStatus $testDir
        if (!$final.fiveListed -or !$final.voluntaryAdults -or !$final.resendApi -or !$final.resendWebhook -or $final.count -ne 5) { throw 'FIVE' }
        $backup = @([IO.Directory]::GetFiles($testDir,'cohort.*.bak.dpapi'))
        if ($backup.Length -ne 1 -or (Read-PilotRecord $backup[0] 'cohort').emails.Count -ne 1) { throw 'BACKUP' }
        $apiPath = Join-Path $testDir 'resend-api.dpapi'
        $api.value = 're_'+[guid]::NewGuid().ToString('N')
        Save-PilotRecord $testDir $api $true
        if ((Read-PilotRecord $apiPath 'resend-api').value -cne $api.value) { throw 'UPDATE' }
        $failures = 0
        try { Save-PilotRecord $testDir $api $false } catch { $failures++ }
        try { $null = Read-PilotRecord $apiPath 'resend-webhook' } catch { $failures++ }
        $list.voluntaryAdults = $false
        try { Save-PilotRecord $testDir $list $true } catch { $failures++ }
        $list.voluntaryAdults = $true
        $list.emails = @($mails[0],$mails[0])
        try { Save-PilotRecord $testDir $list $true } catch { $failures++ }
        $list.emails = @($mails[0],$mails[0].ToUpperInvariant())
        try { Save-PilotRecord $testDir $list $true } catch { $failures++ }
        if ($failures -ne 5 -or (Get-PilotStatus $testDir).count -ne 5) { throw 'GUARD' }
        # Exercise the actual menu in this test scope without reading the console.
        $answers = [Collections.Generic.Queue[string]]::new()
        function Read-PilotHidden([string]$Prompt) {
            if (!$answers.Count) { throw 'NO_TEST_INPUT' }
            return $answers.Dequeue()
        }
        foreach ($answer in @('1','','2','UPDATE',$api.value,'mismatch','4','UPDATE','NO','0')) {
            $answers.Enqueue($answer)
        }
        Edit-PilotInputs $testDir 6>$null
        if ($answers.Count -or (Get-PilotStatus $testDir).count -ne 5 -or
            (Read-PilotRecord $apiPath 'resend-api').value -cne $api.value) { throw 'CANCEL' }
        foreach ($answer in @('4','UPDATE','YES',$mails[0],$mails[0],'','3','YES',
            $mails[0].ToUpperInvariant(),$mails[1],$mails[1],'','0')) { $answers.Enqueue($answer) }
        Edit-PilotInputs $testDir 6>$null
        $edited = Get-PilotStatus $testDir
        if ($answers.Count -or $edited.count -ne 2 -or $edited.fiveListed) { throw 'APPEND' }
        foreach ($property in $edited.PSObject.Properties) {
            if ($property.Name -ne 'count' -and $property.Value -isnot [bool]) { throw 'STATUS' }
        }
        foreach ($item in [IO.Directory]::GetFiles($testDir)) {
            if ([Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($item)).Contains($random)) { throw 'PLAINTEXT' }
        }
        $corrupt = [IO.File]::ReadAllBytes($apiPath)
        $corrupt[-1] = $corrupt[-1] -bxor 1
        [IO.File]::WriteAllBytes($apiPath,$corrupt)
        try { $null = Get-PilotStatus $testDir } catch { $failures++ }
        if ($failures -ne 6) { throw 'CORRUPTION' }
    } finally {
        Assert-PilotLocal $testDir
        foreach ($item in [IO.Directory]::GetFiles($testDir)) {
            if ([IO.Path]::GetFileName($item) -match '^(resend-api|resend-webhook|cohort)(\.[a-f0-9]{32}\.bak)?\.dpapi$') {
                [IO.File]::Delete($item)
            }
        }
        [IO.Directory]::Delete($testDir)
    }
}

try {
    Add-Type -AssemblyName System.Security
    if ($SelfTest) {
        Invoke-PilotSelfTest
        Write-Output 'PASS synthetic DPAPI roundtrip, validation, isolated records, partial list, encrypted updates, corruption checks and cleanup'
        exit 0
    }
    $local = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
    Assert-PilotLocal $local
    $base = Join-Path $local 'Qiyu-SA'
    $root = Join-Path $base 'Pilot'
    foreach ($dir in @($base,$root)) {
        Assert-PilotPath $dir $true
        if (!$Status) {
            $null = [IO.Directory]::CreateDirectory($dir)
            Assert-PilotPath $dir $true
        }
    }
    if ($Status) {
        Get-PilotStatus $root | ConvertTo-Json -Compress
        exit 0
    }
    $lock = [IO.FileStream]::new((Join-Path $root 'entry.lock'),[IO.FileMode]::CreateNew,
        [IO.FileAccess]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::DeleteOnClose)
    try { Edit-PilotInputs $root } finally { $lock.Dispose() }
} catch {
    if ($Status) { Write-Output '{"resendApi":false,"resendWebhook":false,"count":0,"voluntaryAdults":false,"fiveListed":false,"readable":false}' }
    elseif ($SelfTest) { Write-Output ('FAIL synthetic check at line '+$_.InvocationInfo.ScriptLineNumber) }
    else { Write-Host '无法安全读取或保存。请关闭其他录入窗口，并使用原 Windows 账户检查本机加密文件。请勿将文件发到聊天中。' }
    exit 2
}
