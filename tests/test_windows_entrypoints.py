import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

import pytest


ROOT = Path(__file__).resolve().parents[1]
POWERSHELL = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"


@pytest.mark.parametrize("exit_code", [0, 17])
def test_start_launcher_resolves_own_root_and_preserves_exit(exit_code):
    parent = ROOT / ".tmp/project-steward-repair-20261126"
    parent.mkdir(parents=True, exist_ok=True)
    fixture = Path(tempfile.mkdtemp(prefix="启动 空格-", dir=parent))
    launcher = fixture / "start.bat"
    shutil.copyfile(ROOT / "start.bat", launcher)
    preload = fixture / "probe.cjs"
    preload.write_text(f"console.log(JSON.stringify({{cwd:process.cwd(), entry:process.argv[1]}}));process.exit({exit_code});", encoding="utf-8")
    env = {**os.environ, "NODE_OPTIONS": f'--require "{preload.as_posix()}"'}
    run = subprocess.run([os.environ["ComSpec"], "/d", "/c", str(launcher)],
                         cwd=parent, env=env, input="\n", capture_output=True, text=True,
                         encoding="utf-8", errors="replace", timeout=15)
    assert run.returncode == exit_code, run.stdout + run.stderr
    observed = json.loads(next(line for line in run.stdout.splitlines() if line.startswith('{"cwd":')))
    assert Path(observed["cwd"]) == fixture
    assert Path(observed["entry"]) == fixture / "scripts/dev.mjs"
    assert "System Started!" not in run.stdout


@pytest.mark.parametrize("stage", ["Installing Python dependencies", "Installing frontend dependencies"])
def test_setup_native_failure_stops_before_later_commands(stage):
    script = ROOT / "scripts/setup/setup_windows.ps1"
    # Load the real function definitions without executing installation steps.
    harness = r'''
$ErrorActionPreference = 'Stop'
$tree = [System.Management.Automation.Language.Parser]::ParseFile($env:MEDIAFLOW_SETUP_SCRIPT, [ref]$null, [ref]$null)
$tree.FindAll({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst]}, $false) | ForEach-Object { . ([scriptblock]::Create($_.Extent.Text)) }
$checked = (Get-Command Invoke-NativeCommand).ScriptBlock
function Invoke-NativeCommand($Command, [object[]]$Arguments) {
    Write-Host 'ATTEMPT'
    & $checked $env:ComSpec @('/d', '/c', 'exit 17')
}
$root = Split-Path (Split-Path (Split-Path $env:MEDIAFLOW_SETUP_SCRIPT))
$frontendDir = Join-Path $root 'frontend'
$venvPython = 'controlled-python'
$step = $tree.FindAll({param($node) $node -is [System.Management.Automation.Language.CommandAst] -and $node.GetCommandName() -eq 'Invoke-Step' -and $node.CommandElements[1].SafeGetValue() -eq $env:MEDIAFLOW_FAIL_STAGE}, $true)
if ($step.Count -ne 1) { throw 'setup action identity is not unique' }
$action = $step[0].CommandElements[-1].ScriptBlock
$unchecked = $action.FindAll({param($node) $node -is [System.Management.Automation.Language.CommandAst] -and ($node.GetCommandName() -in @('npm','node') -or $node.InvocationOperator -eq 'Ampersand')}, $true)
if ($unchecked.Count) { throw 'unchecked native setup action' }
Invoke-Step $env:MEDIAFLOW_FAIL_STAGE ($action.GetScriptBlock())
Write-Host 'Setup complete.'
'''
    run = subprocess.run([str(POWERSHELL), "-NoProfile", "-NonInteractive", "-Command", harness],
                         env={**os.environ, "MEDIAFLOW_SETUP_SCRIPT": str(script), "MEDIAFLOW_FAIL_STAGE": stage},
                         capture_output=True, text=True, errors="replace", timeout=15)
    assert run.returncode != 0
    assert "Native command failed (17)" in run.stderr
    assert "Setup complete." not in run.stdout
    assert run.stdout.count("ATTEMPT") == 1


def test_setup_routes_every_native_install_command_through_checked_runner():
    script = (ROOT / "scripts/setup/setup_windows.ps1").read_text(encoding="utf-8")
    harness = r'''
$tree = [System.Management.Automation.Language.Parser]::ParseInput($env:MEDIAFLOW_SETUP_SOURCE, [ref]$null, [ref]$null)
$violations = $tree.FindAll({param($node)
    if ($node -isnot [System.Management.Automation.Language.CommandAst]) { return $false }
    $name = $node.GetCommandName()
    ($name -in @('node','npm')) -or ($node.InvocationOperator -eq 'Ampersand' -and $node.CommandElements[0].Extent.Text -in @('$python','$venvPython','$PythonCommand','(Get-PythonCommand)'))
}, $true)
if ($violations.Count) { throw ($violations.Extent.Text -join '; ') }
'''
    run = subprocess.run([str(POWERSHELL), "-NoProfile", "-NonInteractive", "-Command", harness],
                         env={**os.environ, "MEDIAFLOW_SETUP_SOURCE": script},
                         capture_output=True, text=True, errors="replace", timeout=15)
    assert run.returncode == 0, run.stderr
