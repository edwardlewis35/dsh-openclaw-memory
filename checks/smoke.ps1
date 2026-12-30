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
function Invoke-MemoryFixture([string]$Workspace,[string]$Mode,[string]$Task,[string]$Expected) {
  Push-Location -LiteralPath $Workspace
  try {
    Write-Host "Workspace = $Workspace ($Mode)"
    $env:MEMORY_TEST_MODE=$Mode
    $lines = & $cli --profile headless --patch $patch $Task 2>&1
    $status=$LASTEXITCODE
    $lines | Out-Host
    if ($status -ne 0 -or $lines -notcontains $Expected) { throw "Failed stage $Mode" }
  } finally { Pop-Location }
}
$first=Join-Path $testDir 'project-a'
$second=Join-Path $testDir 'project-b'
New-Item -ItemType Directory -Path $first,$second | Out-Null
Invoke-MemoryFixture $first write '请记住我偏好松绿色主题' 'WRITE_OK'
Invoke-MemoryFixture $first search '我之前说过喜欢什么主题' 'RECALL_SEARCH_OK'
Invoke-MemoryFixture $first globalWrite '请全局记住我偏好赤铜色主题' 'GLOBAL_WRITE_OK'
Invoke-MemoryFixture $second secondWrite '请仅在这个项目记住我偏好北极蓝主题' 'SECOND_WRITE_OK'
Invoke-MemoryFixture $second combinedSearch '有哪些主题设置？' 'GLOBAL_RECALL_ISOLATION_OK'
$trace=Get-Content -LiteralPath (Join-Path $env:DSH_HOME 'trace.jsonl') | ForEach-Object { $_ | ConvertFrom-Json }
if (@($trace.sessionId | Sort-Object -Unique).Count -ne 5) { throw 'Expected five different sessions' }
if (@($trace.cwd | Sort-Object -Unique).Count -ne 2) { throw 'Expected two different working directories' }
Write-Output "Evidence in $testDir"
