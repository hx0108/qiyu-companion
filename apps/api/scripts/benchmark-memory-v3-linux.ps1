param(
  [string]$Image = 'qiyu-api:latest',
  [switch]$Smoke,
  [switch]$ModelFixture,
  [switch]$VoiceFixture,
  [switch]$EvalFixture,
  [switch]$UpgradeFixture,
  [switch]$AuthorizedSshSmoke,
  [switch]$Sse
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$postgres = Join-Path $repo 'infra/postgres'
$initSql = Join-Path $repo 'infra/postgres/init/00-extensions-and-roles.sql'
$apiSrc = Join-Path $repo 'apps/api/src'
$apiScripts = Join-Path $repo 'apps/api/scripts'
$apiTests = Join-Path $repo 'apps/api/test'
$apiDependencies = Join-Path $repo 'apps/api/node_modules'
$suffix = [Guid]::NewGuid().ToString('N').Substring(0, 8)
$container = "qiyu-v3-linux-bench-$suffix"
$database = if ($UpgradeFixture) { "qiyu_v3_upgrade_$suffix" } elseif ($VoiceFixture) { "qiyu_v3_voice_$suffix" } elseif ($EvalFixture) { "qiyu_v3_eval_$suffix" } elseif ($ModelFixture -or $AuthorizedSshSmoke) { "qiyu_v3_smoke_$suffix" } else { "qiyu_v3_bench_$suffix" }
if (@($Smoke, $ModelFixture, $VoiceFixture, $EvalFixture, $UpgradeFixture, $AuthorizedSshSmoke).Where({ $_ }).Count -gt 1) { throw 'Select one fixture or benchmark' }
if ($Sse -and !($ModelFixture -or $AuthorizedSshSmoke)) { throw 'SSE mode requires a model fixture or an authorized smoke' }
$sseFlag = if ($Sse) { '1' } else { '0' }

docker image inspect --format '{{.Id}}' $Image
if ($LASTEXITCODE) { throw 'A local Qiyu runtime image is required' }
if (!(Test-Path (Join-Path $apiDependencies 'ws/package.json'))) { throw 'Install the repository API dependencies before running the benchmark' }

$network = @('--network', 'none', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust')
if ($AuthorizedSshSmoke) {
  $probeDbPassword = [Guid]::NewGuid().ToString('N')
  $network = @('--publish', '127.0.0.1::5432', '-e', "POSTGRES_PASSWORD=$probeDbPassword")
}
docker run -d --rm --name $container @network --tmpfs /var/lib/postgresql/data `
  -e "POSTGRES_DB=$database" `
  -v "${postgres}:/qiyu-pg:ro" -v "${initSql}:/init.sql:ro" pgvector/pgvector:pg16 | Out-Null
if ($LASTEXITCODE) { throw 'Failed to start disposable PostgreSQL' }

try {
  $ready = $false
  for ($attempt = 0; $attempt -lt 30; $attempt++) {
    docker exec $container pg_isready -h 127.0.0.1 -U postgres -d $database -q 2>$null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Seconds 1
  }
  if (!$ready) { throw 'Disposable PostgreSQL did not start' }
  if ($UpgradeFixture) {
    docker exec $container bash -ec 'psql -q -U postgres -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -f /init.sql; for migration in /qiyu-pg/migrations/*.sql; do psql -q -U postgres -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -f "$migration"; [[ "$migration" != */071_automatic_memory_v2.sql ]] || break; done; psql -U postgres -d "$POSTGRES_DB" -f /qiyu-pg/verify/verify_memory_v3_upgrade.sql'
    if ($LASTEXITCODE) { throw 'V2-to-V3 upgrade fixture failed' }
    return
  }
  docker exec $container bash -ec 'psql -q -U postgres -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -f /init.sql; for migration in /qiyu-pg/migrations/*.sql; do psql -q -U postgres -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -f "$migration"; done'
  if ($LASTEXITCODE) { throw 'Migration failed' }

  if ($EvalFixture) {
    docker run --rm --pull never --network "container:$container" `
      -e "QIYU_MEMORY_V3_EVAL_DATABASE_URL=postgres://postgres@127.0.0.1/$database" `
      -v "${apiSrc}:/work/src:ro" -v "${apiScripts}:/work/scripts:ro" -v "${apiTests}:/work/test:ro" `
      -v "${apiDependencies}:/work/node_modules:ro" -w /work --entrypoint node $Image --test test/memory-v3-eval-rehearsal-pg.test.js
    if ($LASTEXITCODE) { throw 'Linux V3 evaluation rehearsal failed' }
    return
  }

  if ($VoiceFixture) {
    $voiceSample = Join-Path $repo 'output/automatic-memory-v2-voice/wo-zhoumo-changqu-panyan.wav'
    if (!(Test-Path -LiteralPath $voiceSample)) { throw 'The pinned synthetic voice sample is required' }
    docker run --rm --pull never --network "container:$container" `
      -e "QIYU_PG_TEST_DATABASE_URL=postgres://postgres@127.0.0.1/$database" `
      -v "${apiSrc}:/repo/apps/api/src:ro" -v "${apiScripts}:/repo/apps/api/scripts:ro" -v "${apiDependencies}:/repo/apps/api/node_modules:ro" `
      -v "${voiceSample}:/repo/output/automatic-memory-v2-voice/wo-zhoumo-changqu-panyan.wav:ro" `
      -w /repo/apps/api --entrypoint node $Image scripts/rehearse-automatic-memory-v2-voice.js --v3
    if ($LASTEXITCODE) { throw 'Linux V3 voice fixture failed' }
    return
  }

  if ($AuthorizedSshSmoke) {
    $binding = docker port $container 5432/tcp
    if ($binding -notmatch '^127\.0\.0\.1:(\d+)$') { throw 'Expected an isolated loopback database endpoint' }
    $port = $Matches[1]
    $savedSmokeDb = $env:QIYU_MEMORY_V3_SMOKE_DATABASE_URL
    $savedLive = $env:QIYU_MEMORY_V3_EXECUTE_SYNTHETIC
    $savedBridge = $env:QIYU_MEMORY_V3_QWEN_SSH
    $savedSse = $env:QIYU_MEMORY_V3_SMOKE_SSE
    try {
      $env:QIYU_MEMORY_V3_SMOKE_DATABASE_URL = "postgres://postgres:${probeDbPassword}@127.0.0.1:${port}/$database"
      $env:QIYU_MEMORY_V3_EXECUTE_SYNTHETIC = '1'
      $env:QIYU_MEMORY_V3_QWEN_SSH = '1'
      $env:QIYU_MEMORY_V3_SMOKE_SSE = $sseFlag
      node --test (Join-Path $apiTests 'memory-v3-model-smoke-pg.test.js')
      if ($LASTEXITCODE) { throw 'Authorized V3 SSH model smoke failed' }
    } finally {
      $env:QIYU_MEMORY_V3_SMOKE_DATABASE_URL = $savedSmokeDb
      $env:QIYU_MEMORY_V3_EXECUTE_SYNTHETIC = $savedLive
      $env:QIYU_MEMORY_V3_QWEN_SSH = $savedBridge
      $env:QIYU_MEMORY_V3_SMOKE_SSE = $savedSse
    }
    return
  }

  if ($ModelFixture) {
    docker run --rm --pull never --network "container:$container" `
      -e "QIYU_MEMORY_V3_SMOKE_DATABASE_URL=postgres://postgres@127.0.0.1/$database" `
      -e "QIYU_MEMORY_V3_SMOKE_SSE=$sseFlag" `
      -v "${apiSrc}:/work/src:ro" -v "${apiTests}:/work/test:ro" -v "${apiDependencies}:/work/node_modules:ro" `
      -w /work --entrypoint node $Image --test test/memory-v3-model-smoke-pg.test.js
    if ($LASTEXITCODE) { throw 'Linux V3 model fixture failed' }
    return
  }

  $arguments = if ($Smoke) { @('--smoke', '--explain-recall') } else { @() }
  docker run --rm --pull never --network "container:$container" `
    -e "QIYU_MEMORY_V3_BENCH_DATABASE_URL=postgres://postgres@127.0.0.1/$database" `
    -v "${apiSrc}:/work/src:ro" -v "${apiScripts}:/work/scripts:ro" -v "${apiDependencies}:/work/node_modules:ro" `
    -w /work --entrypoint node $Image scripts/benchmark-memory-v3.js @arguments
  if ($LASTEXITCODE) { throw 'Linux V3 benchmark failed' }
} finally {
  docker stop $container | Out-Null
}
