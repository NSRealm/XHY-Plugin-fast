param(
    [string]$SkillsDirectory,
    [switch]$SkipDependencies
)
$ErrorActionPreference = 'Stop'
$sourceRoot = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content -LiteralPath (Join-Path $sourceRoot 'package-manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.name -ne 'xiehuiyi-automatic' -or $manifest.schemaVersion -ne 1) { throw 'Invalid skill package manifest.' }
if (-not $SkillsDirectory) {
    $codexRoot = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
    $SkillsDirectory = Join-Path $codexRoot 'skills'
}
$destination = [IO.Path]::GetFullPath((Join-Path $SkillsDirectory 'xiehuiyi-automatic'))
if (Test-Path -LiteralPath $destination) { throw "Destination already exists. Preserve existing runs and review upgrade manually: $destination" }
if (-not $SkipDependencies) {
    $nodeVersion = & node -p "process.versions.node"
    if ($LASTEXITCODE -ne 0 -or [version]$nodeVersion -lt [version]'22.13.0') { throw 'Node.js 22.13+ is required.' }
    $null = Get-Command npm.cmd -ErrorAction Stop
}
# Verify all files (including every ancestor directory) before creating the destination. Manifest is integrity metadata, not a signature.
$seen = @{}
$checkedDirs = @{}
foreach ($entry in $manifest.files) {
    $relative = [string]$entry.path
    if ($relative -match '(^/|\\|:|(^|/)\.\.(/|$))' -or $seen.ContainsKey($relative)) { throw 'Unsafe or duplicate package path.' }
    $seen[$relative] = $true
    $file = Join-Path $sourceRoot $relative
    $cursor = Split-Path -Parent $file
    while ($cursor -and $cursor.Length -ge $sourceRoot.Length -and -not $checkedDirs.ContainsKey($cursor)) {
        if ((Get-Item -LiteralPath $cursor).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Package directory links are not supported.' }
        $checkedDirs[$cursor] = $true
        if ($cursor -eq $sourceRoot) { break }
        $cursor = Split-Path -Parent $cursor
    }
    if ((Get-Item -LiteralPath $file).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Package links are not supported.' }
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256) { throw "Package hash mismatch: $relative" }
}
$null = New-Item -ItemType Directory -Path $SkillsDirectory -Force
# No -Force: do not merge with or overwrite an existing installation.
$null = New-Item -ItemType Directory -Path $destination
foreach ($entry in $manifest.files) {
    $target = Join-Path $destination $entry.path
    $null = New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force
    Copy-Item -LiteralPath (Join-Path $sourceRoot $entry.path) -Destination $target
}
Copy-Item -LiteralPath (Join-Path $sourceRoot 'package-manifest.json') -Destination $destination
$null = New-Item -ItemType Directory -Path (Join-Path $destination 'outputs')
if (-not $SkipDependencies) {
    Push-Location $destination
    try {
        # Use a writable package-local cache, independent of machine-wide npm cache settings.
        & npm.cmd ci --ignore-scripts --no-audit --no-fund --cache (Join-Path $destination 'outputs/npm-cache')
        if ($LASTEXITCODE -ne 0) { throw "Dependencies incomplete. Files retained at $destination; run npm ci there before use." }
        $frameworkDir = Join-Path $destination 'framework'
        if (Test-Path -LiteralPath (Join-Path $frameworkDir 'package.json')) {
            & npm.cmd --prefix $frameworkDir ci --ignore-scripts --no-audit --no-fund --cache (Join-Path $destination 'outputs/npm-cache')
            if ($LASTEXITCODE -ne 0) { throw "Framework dependencies incomplete at $frameworkDir." }
            & npm.cmd --prefix $frameworkDir run build
            if ($LASTEXITCODE -ne 0) { throw "Framework build failed at $frameworkDir." }
        }
        & node xhy.cjs catalog validate
        if ($LASTEXITCODE -ne 0) { throw 'Installed catalog validation failed.' }
        & node api-discovery.cjs help
        if ($LASTEXITCODE -ne 0) { throw 'Installed discovery entry check failed.' }
    } finally { Pop-Location }
}
Write-Output "Installed skill files: $destination"
if ($SkipDependencies) { Write-Output 'Dependencies skipped: run npm ci --ignore-scripts --no-audit --no-fund in the installed directory before use.' }
Write-Output 'Refresh skills or start a new conversation. Invoke $xiehuiyi-automatic. No login or business requests were sent.'
