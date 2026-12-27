# Use the same pinned binaries and verification as the desktop build.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
foreach ($script in @('prepare-bundled-tools.mjs', 'verify-bundled-tools.mjs')) {
    & node (Join-Path $root "frontend\scripts\$script")
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
