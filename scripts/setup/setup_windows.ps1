param(
    [switch]$UseChinaMirror
)

$ErrorActionPreference = "Stop"

$root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$venvPython = Join-Path $root ".venv\Scripts\python.exe"
$frontendDir = Join-Path $root "frontend"

function Invoke-Step($Name, [scriptblock]$Action) {
    Write-Host ""
    Write-Host "==> $Name"
    & $Action
}

function Invoke-NativeCommand($Command, [object[]]$Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Native command failed ($LASTEXITCODE): $Command $($Arguments -join ' ')"
    }
}

function Get-PythonCommand {
    if ($env:MEDIAFLOW_PYTHON) {
        Assert-PythonVersion $env:MEDIAFLOW_PYTHON
        return $env:MEDIAFLOW_PYTHON
    }

    # PATH may still point to Python 3.10 after a newer Python is installed.
    $candidates = @()
    if (Test-Path 'D:\Tools') {
        $candidates += Get-ChildItem 'D:\Tools' -Directory -Filter 'Python3*' |
            Sort-Object Name -Descending |
            ForEach-Object { Join-Path $_.FullName 'python.exe' }
    }
    $python = Get-Command python -ErrorAction SilentlyContinue
    if ($python) {
        $candidates += $python.Source
    }
    $py = Get-Command py -ErrorAction SilentlyContinue
    if ($py) {
        $candidates += $py.Source
    }
    foreach ($candidate in ($candidates | Select-Object -Unique)) {
        try {
            Assert-PythonVersion $candidate
            return $candidate
        } catch {
            continue
        }
    }

    throw "Python 3.11+ was not found. Install Python 3.12+ or set MEDIAFLOW_PYTHON, then rerun setup.bat."
}

function Assert-PythonVersion($PythonCommand) {
    Invoke-NativeCommand $PythonCommand @('-c', 'import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)')
}

function Enable-ChinaMirrors {
    $env:NPM_CONFIG_REGISTRY = "https://registry.npmmirror.com"
    $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
    $env:ELECTRON_CUSTOM_DIR = "v{{ version }}"

    $packageLock = Join-Path $frontendDir "package-lock.json"
    if (Test-Path $packageLock) {
        $lock = Get-Content $packageLock -Raw | ConvertFrom-Json
        $electronVersion = $lock.packages."node_modules/electron".version
        if ($electronVersion) {
            $arch = if ([Environment]::Is64BitOperatingSystem) { "x64" } else { "ia32" }
            $env:ELECTRON_CUSTOM_FILENAME = "electron-v$electronVersion-win32-$arch.zip"
        }
    }
}

Set-Location $root

Invoke-Step "Checking Python" {
    $python = Get-PythonCommand
    Assert-PythonVersion $python
    Invoke-NativeCommand $python @('--version')
}

Invoke-Step "Creating Python virtual environment" {
    if (-not (Test-Path $venvPython)) {
        Invoke-NativeCommand (Get-PythonCommand) @('-m', 'venv', (Join-Path $root '.venv'))
    }
    Assert-PythonVersion $venvPython
    Invoke-NativeCommand $venvPython @('--version')
}

Invoke-Step "Installing Python dependencies" {
    Invoke-NativeCommand $venvPython @('-m', 'pip', 'install', '--upgrade', 'pip', 'setuptools', 'wheel')
    Invoke-NativeCommand $venvPython @('-m', 'pip', 'install', '-e', '.[dev]')
}

Invoke-Step "Installing Chromium for media analysis" {
    Invoke-NativeCommand $venvPython @((Join-Path $root 'run.py'), '--install-browser')
}

Invoke-Step "Checking Node.js and npm" {
    $node = Get-Command node -ErrorAction SilentlyContinue
    $npm = Get-Command npm -ErrorAction SilentlyContinue
    if (-not $node -or -not $npm) {
        throw "Node.js/npm was not found. Install Node.js 22+ first, then rerun setup.bat."
    }
    Invoke-NativeCommand $node.Source @('--version')
    Invoke-NativeCommand $npm.Source @('--version')
}

Invoke-Step "Installing YouTube playback components" {
    Invoke-NativeCommand $venvPython @('scripts/setup/setup_youtube.py')
}

Invoke-Step "Installing frontend dependencies" {
    $npmCommand = (Get-Command npm -ErrorAction Stop).Source
    if ($UseChinaMirror) {
        Enable-ChinaMirrors
    }

    if (Test-Path (Join-Path $frontendDir "package-lock.json")) {
        Invoke-NativeCommand $npmCommand @('ci', '--prefix', 'frontend')
    } else {
        Invoke-NativeCommand $npmCommand @('install', '--prefix', 'frontend')
    }
}

Write-Host ""
Write-Host "Setup complete."
Write-Host "Run dev app: node scripts/dev.mjs"
