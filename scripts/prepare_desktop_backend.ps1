param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $root
$dist = Join-Path $root 'dist-desktop-backend\mediaflow-backend'
function Invoke-BuildStep($Command, [string[]]$Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Build step failed ($LASTEXITCODE) $Command $Arguments" }
}

if ($env:GITHUB_ACTIONS -eq 'true' -and $env:MEDIAFLOW_VERIFIED_BACKEND_SHA) {
    $receipt = Get-Content -Raw -LiteralPath (Join-Path $dist 'verified-build.json') | ConvertFrom-Json
    if (-not $env:GITHUB_SHA -or $receipt.revision -ne $env:GITHUB_SHA -or
        $receipt.revision -ne $env:MEDIAFLOW_VERIFIED_BACKEND_SHA -or
        -not (Test-Path -LiteralPath (Join-Path $dist 'mediaflow-backend.exe') -PathType Leaf)) {
        throw 'The verified backend does not match this revision.'
    }
    return
}

$pdm = Get-Command pdm.exe -ErrorAction SilentlyContinue
if (-not $pdm) { $pdm = Get-Command 'D:\Tools\PDM\Scripts\pdm.exe' -ErrorAction SilentlyContinue }
if (-not $pdm) { throw 'Install PDM 2.28.0 for the locked Windows build.' }
$pdm = $pdm.Source
$env:PDM_CHECK_UPDATE = 'false'
if ((& $pdm --version) -notmatch '\b2\.28\.0$') { throw 'PDM 2.28.0 is required.' }
Invoke-BuildStep $pdm @('lock','--check')
if ($CheckOnly) { return }
$env:TEMP = Join-Path $root '.tmp\desktop-build'
$env:TMP = $env:TEMP
$env:PYINSTALLER_CONFIG_DIR = Join-Path $root '.tmp\pyinstaller'
[void](New-Item -ItemType Directory -Force -Path $env:TEMP,$env:PYINSTALLER_CONFIG_DIR)
Invoke-BuildStep $pdm @('sync','-G','dev','-G','build','--no-self','--fail-fast')
Invoke-BuildStep $pdm @('run','python','scripts/generate_frontend_api_types.py','--check')
Invoke-BuildStep $pdm @('run','python','scripts/build_desktop_backend.py')
Invoke-BuildStep $pdm @('run','python','scripts/verify_desktop_backend.py')
