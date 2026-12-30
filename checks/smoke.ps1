# Run with pwsh -File. Only this child process gets the test home and dummy model.
param([string]$Archive)
$ErrorActionPreference='Stop'
$app=Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness'
$cli="$app\resources\runtime\cli\bin\dsh.cmd"
$project=Split-Path $PSScriptRoot -Parent
$testDir=Join-Path ([IO.Path]::GetTempPath()) ('memory-smoke-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testDir | Out-Null
$env:DSH_HOME=Join-Path $testDir 'home'
$env:DEEPSEEK_API_KEY=''
$env:DSH_TELEMETRY_OTLP_URL='http://127.0.0.1:1'
$env:DSH_PERMISSION_MODE='workspace-write'
if (-not $Archive) {
  $deps=Join-Path $app 'resources\runtime\primary-runtime\dependencies'
  & "$deps\node\bin\node.exe" "$deps\pnpm\bin\pnpm.cjs" --dir $project pack --pack-destination $testDir
  if ($LASTEXITCODE -ne 0) { throw 'Pack failed' }
  $Archive=(Get-ChildItem -LiteralPath $testDir -Filter '*.tgz' | Select-Object -First 1).FullName
}
$Archive=(Resolve-Path -LiteralPath $Archive).Path
& $cli plugin --profile headless add "file:$Archive" --offline
if ($LASTEXITCODE -ne 0) { throw 'Test installation failed' }
$path=(Join-Path $PSScriptRoot 'fixture.mjs').Replace('\','/').Replace("'","''")
$patch=Join-Path $testDir 'fixture.yml'
@"
- id: agent-default-model
  config:
    provider: fixture
    model: offline
- id: llm-deepseek
  disabled: true
- id: llm-deepseek-account
  disabled: true
- id: llm-pi-ai
  disabled: true
- id: session-telemetry-otel
  disabled: true
- id: session-title-llm
  disabled: true
- insert:
    - id: fixture
      name: '$path'
"@ | Set-Content -LiteralPath $patch -Encoding utf8NoBOM
$workspace=Join-Path $testDir 'project'
New-Item -ItemType Directory -Force -Path $workspace | Out-Null
Push-Location $workspace
try {
  Write-Host "Workspace = $workspace"
  function Invoke-MemoryFixture([string]$Mode,[string]$Task,[string]$Expected) {
    $env:MEMORY_TEST_MODE=$Mode
    $lines = & $cli --profile headless --patch $patch $Task 2>&1
    $status=$LASTEXITCODE
    $lines | Out-Host
    if ($status -ne 0 -or ($lines -join [Environment]::NewLine) -notmatch $Expected) { throw "Failed stage $Mode" }
  }
  Invoke-MemoryFixture write '请记住我偏好松绿色主题' 'WRITE_OK'
  Invoke-MemoryFixture search '我之前说过喜欢什么主题' 'RECALL_SEARCH_OK'
  $trace=Get-Content -LiteralPath (Join-Path $env:DSH_HOME 'trace.jsonl') | ForEach-Object { $_ | ConvertFrom-Json }
  if (@($trace.sessionId | Sort-Object -Unique).Count -ne 2) { throw 'Expected two different sessions' }
  Write-Output "Evidence in $testDir"
} finally { Pop-Location }
