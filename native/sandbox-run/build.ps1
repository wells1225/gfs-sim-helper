# Builds bin\sandbox-run.exe with the C# compiler that ships with .NET Framework 4.8 (no SDK, no Visual Studio).
# The same command runs in CI (studio3d-sandbox.yml) and on a plain Windows 10 PC.
$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "csc.exe not found at $csc" }
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$bin = Join-Path $here 'bin'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
$sources = Get-ChildItem (Join-Path $here 'src') -Filter *.cs | ForEach-Object { $_.FullName }
& $csc /nologo /optimize+ /platform:x64 /target:exe /warnaserror+ "/out:$(Join-Path $bin 'sandbox-run.exe')" $sources
if ($LASTEXITCODE -ne 0) { throw "csc failed with exit code $LASTEXITCODE" }
Write-Host "Built $(Join-Path $bin 'sandbox-run.exe')"
