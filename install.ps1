# Windows Desktop installer. Reuses the signed application's own CLI and local pnpm.
[CmdletBinding()]
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$app = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness'
$cli = Join-Path $app 'resources\runtime\cli\bin\dsh.cmd'
if (-not (Test-Path -LiteralPath $cli)) { throw 'Cannot locate the Desktop dsh.cmd.' }
$dshHome = if ($env:DSH_HOME) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($env:DSH_HOME) } else { Join-Path $HOME '.dsh' }
$desktop = Join-Path $dshHome 'profiles\desktop'
$manifest = Join-Path $desktop 'package.json'
if (-not (Test-Path -LiteralPath $manifest)) { throw 'Initialize DeepSeek Harness Desktop first.' }
$package = 'dsh-openclaw-memory'
$version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$before = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json
$backup = Join-Path $dshHome ('plugin-backups\' + $package + '\' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $backup -Force | Out-Null
foreach ($file in 'package.json','pnpm-lock.yaml','pnpm-workspace.yaml') {
  $path = Join-Path $desktop $file
  if (Test-Path -LiteralPath $path) { Copy-Item -LiteralPath $path -Destination $backup }
}
Write-Output "Backup $backup"
if ($Uninstall) {
  & $cli plugin --profile desktop remove $package
} else {
  $deps = Join-Path $app 'resources\runtime\primary-runtime\dependencies'
  $node = Join-Path $deps 'node\bin\node.exe'
  $pnpm = Join-Path $deps 'pnpm\bin\pnpm.cjs'
  $name = "$package-$version.tgz"
  $dir = Join-Path $dshHome 'plugin-sources'
  New-Item -ItemType Directory -Path $dir -Force | Out-Null
  $archive = Join-Path (Split-Path $PSScriptRoot -Parent) $name
  if (-not (Test-Path -LiteralPath $archive)) {
    & $node $pnpm --dir $PSScriptRoot pack --pack-destination $backup
    if ($LASTEXITCODE -ne 0) { throw 'Cannot build local package.' }
    $archive = Join-Path $backup $name
  }
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash
  $stored = Join-Path $dir ($package + '-' + $version + '-' + $hash.Substring(0,12) + '.tgz')
  if (-not (Test-Path -LiteralPath $stored)) { Copy-Item -LiteralPath $archive -Destination $stored }
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $stored).Hash -ne $hash) { throw 'Package verification failed.' }
  & $cli plugin --profile desktop add "file:$stored" --offline
}
if ($LASTEXITCODE -ne 0) { throw "Desktop CLI failed. Backup is in $backup" }
$after = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json
$other = @($before.dsh.profile.bundles | Where-Object { $_ -ne $package })
$remaining = @($after.dsh.profile.bundles | Where-Object { $_ -ne $package })
if (($other -join ',') -ne ($remaining -join ',')) { throw "Other bundles changed. Review $backup" }
$count = @($after.dsh.profile.bundles | Where-Object { $_ -eq $package }).Count
if (($Uninstall -and $count -ne 0) -or (-not $Uninstall -and $count -ne 1)) { throw 'Unexpected registration count.' }
if (-not $Uninstall) {
  $installed = Join-Path $desktop ('node_modules\' + $package)
  # pnpm pack normalizes the final newline of the manifest.
  $meta = Get-Content -LiteralPath (Join-Path $installed 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($meta.name -ne $package -or $meta.version -ne $version -or $meta.dsh.bundle.patch -ne './cordis.patch.yml') { throw 'Unexpected installed bundle.' }
  foreach ($file in 'cordis.patch.yml','src\index.js','src\store.js','src\recall.js','src\search.js','src\plugin.js','src\manager.js','src\client.js','src\gist.js','src\sync.js','src\dream.js','src\embedding.js','src\retrieval.js','src\releases.js','src\updates.js','locale\zh.json','locale\en.json') {
    $src = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $file)).Hash
    $dst = (Get-FileHash -LiteralPath (Join-Path $installed $file)).Hash
    if ($src -ne $dst) { throw "Unexpected installed content in $file. Check adjacent .tgz and $backup" }
  }
  Write-Output "Verified $package $version"
} else {
  Write-Output 'Uninstalled. Existing memory files were retained.'
}
Write-Output 'Restart Desktop when convenient. No running session was restarted by this script.'
