# Compiles and runs native C# unit tests for Vram.cs using .NET Framework 4.8's csc.exe (same flags as build.ps1).
$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "csc.exe not found at $csc" }
$testsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$sandboxDir = Split-Path -Parent $testsDir
$srcDir = Join-Path $sandboxDir 'src'
$outDir = Join-Path ([System.IO.Path]::GetTempPath()) ('sandbox-run-vram-tests-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$exe = Join-Path $outDir 'vram-tests.exe'
try {
  $sources = @((Get-ChildItem $srcDir -Filter *.cs | ForEach-Object { $_.FullName }) + (Join-Path $testsDir 'VramTests.cs'))
  & $csc /nologo /optimize+ /platform:x64 /target:exe /warnaserror+ /main:SandboxRun.VramTests "/out:$exe" $sources
  if ($LASTEXITCODE -ne 0) { throw "csc failed with exit code $LASTEXITCODE" }
  & $exe
  if ($LASTEXITCODE -ne 0) { throw "vram-tests.exe failed with exit code $LASTEXITCODE" }
} finally {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $outDir
}
