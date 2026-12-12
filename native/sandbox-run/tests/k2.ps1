# Spike K2 (v0.6.0-3d-creator.md, section 0): portable Blender runs headless inside sandbox-run.exe, and three
# negative tests fail as intended from Blender's own Python: write to Documents, open a socket, start cmd.exe.
#
# "Blocked" has to mean blocked, not crashed:
# - control run: the same script outside the sandbox must succeed at all four attempts;
# - inside: the job-folder write (control) must succeed, the three negatives must fail with the expected cause,
#   and the loopback listener this script starts must see no connection.
#
# Usage: k2.ps1 -Launcher <sandbox-run.exe> -BlenderDir <unpacked blender-5.2.5-windows-x64> -Root <empty scratch dir>
param(
  [Parameter(Mandatory = $true)][string]$Launcher,
  [Parameter(Mandatory = $true)][string]$BlenderDir,
  [Parameter(Mandatory = $true)][string]$Root
)
$ErrorActionPreference = 'Stop'
$failures = New-Object System.Collections.Generic.List[string]
$summary = [ordered]@{}
function Fail([string]$why) { $failures.Add($why); Write-Host "FAIL: $why" }
function Pass([string]$what) { Write-Host "PASS: $what" }
function Launch([string[]]$launcherArgs) {
  $out = & $Launcher @launcherArgs
  if ($LASTEXITCODE -ne 0) { Fail "sandbox-run.exe exited $LASTEXITCODE for $($launcherArgs[0]): $out" }
  $lines = @($out)
  if ($lines.Count -ne 1) { Fail "sandbox-run.exe printed $($lines.Count) lines for $($launcherArgs[0]), not one"; return $null }
  return ($lines[0] | ConvertFrom-Json)
}

$Launcher = (Resolve-Path $Launcher).Path
$BlenderDir = (Resolve-Path $BlenderDir).Path
New-Item -ItemType Directory -Force -Path $Root | Out-Null
$Root = (Resolve-Path $Root).Path
$tools = Join-Path $Root 'tools'
$blenderTool = Join-Path $tools 'blender'
$inputDir = Join-Path $Root 'outbox\k2'
# The launcher only uses a work root named SimsHelperWork, as the app does (app-paths.ts).
$workRoot = Join-Path $Root 'SimsHelperWork'
$controlOut = Join-Path $Root 'control-out'
foreach ($d in @($tools, $inputDir, $workRoot, $controlOut)) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
if (-not (Test-Path $blenderTool)) { Copy-Item -Recurse -Path $BlenderDir -Destination $blenderTool }
$blenderExe = Join-Path $blenderTool 'blender.exe'
$script = Join-Path $inputDir 'k2_negatives.py'
Copy-Item -Force (Join-Path $PSScriptRoot 'k2_negatives.py') $script
$documents = [Environment]::GetFolderPath('MyDocuments')
if (-not (Test-Path $documents)) { New-Item -ItemType Directory -Force -Path $documents | Out-Null }

# 1. --version and probe-vram answer one JSON line each.
$version = Launch @('--version')
if ($version.status -eq 'ok') { Pass "version $($version.version)" } else { Fail 'version did not answer ok' }
$vram = Launch @('probe-vram')
$summary.vram = $vram
if ($vram.status -eq 'ok') {
  $vramOk = ($null -ne $vram.adapters -and @($vram.adapters).Count -gt 0)
  foreach ($a in @($vram.adapters)) {
    if ($null -eq $a.luid -or $null -eq $a.dedicatedBytes -or $null -eq $a.budgetBytes -or $null -eq $a.usageBytes -or $null -eq $a.processUsageBytes -or $null -eq $a.freeBytes) {
      $vramOk = $false
      continue
    }
    $sysFree = [math]::Max([int64]0, [int64]$a.dedicatedBytes - [int64]$a.usageBytes)
    $budgetFree = [math]::Max([int64]0, [int64]$a.budgetBytes - [int64]$a.processUsageBytes)
    if ([int64]$a.freeBytes -lt 0 -or [int64]$a.freeBytes -gt $sysFree -or [int64]$a.freeBytes -gt $budgetFree) {
      $vramOk = $false
    }
  }
  if ($vramOk) { Pass "probe-vram answered ok with consistent system-wide adapter readings" }
  else { Fail "probe-vram returned inconsistent adapter readings: $($vram | ConvertTo-Json -Compress)" }
} elseif ($vram.status -eq 'unknown' -and $vram.reason) {
  Pass "probe-vram answered unknown ($($vram.reason))"
} else {
  Fail "probe-vram answered $($vram | ConvertTo-Json -Compress)"
}

# 2. The launcher refuses an exe outside the tool folder.
$refused = Launch @('run', '--job', 'k2-refuse', '--tool-dir', $blenderTool, '--exe', (Join-Path $env:WINDIR 'System32\cmd.exe'),
  '--work-root', $workRoot, '--', '/c', 'exit 0')
if ($refused.status -eq 'refused') { Pass "exe outside tool folder refused ($($refused.detail))" }
else { Fail "exe outside tool folder was not refused: $($refused | ConvertTo-Json -Compress)" }

# 2b. cleanup refuses a work root that is not ours (a job name that does not exist, so nothing is at risk).
$probeJob = 'k2-nope-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
$cleanRefused = Launch @('cleanup', '--job', $probeJob, '--work-root', $documents)
if ($cleanRefused.status -eq 'refused') { Pass "cleanup refuses Documents as a work root ($($cleanRefused.detail))" }
else { Fail "cleanup did not refuse Documents as a work root: $($cleanRefused | ConvertTo-Json -Compress)" }

# 2c. run refuses a work root with any other name.
$otherRoot = Join-Path $Root 'work'
$badRoot = Launch @('run', '--job', 'k2-badroot', '--tool-dir', $blenderTool, '--exe', $blenderExe, '--work-root', $otherRoot, '--', '--version')
if ($badRoot.status -eq 'refused') { Pass "work root not named SimsHelperWork refused ($($badRoot.detail))" }
else { Fail "work root not named SimsHelperWork was not refused: $($badRoot | ConvertTo-Json -Compress)" }

# A loopback listener that counts connections.
$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
$listener.Start()
$port = $listener.LocalEndpoint.Port
$script:accepted = 0
function Drain-Listener { while ($listener.Pending()) { $c = $listener.AcceptTcpClient(); $c.Close(); $script:accepted++ } }

try {
  # 3. Control run, outside the sandbox: every attempt must succeed, so the probe itself works.
  $blenderArgs = @('--background', '--factory-startup', '--python', $script, '--')
  # Start-Process with redirect files, not *>: Windows PowerShell 5.1 turns native stderr into an error under Stop.
  $controlArgs = ($blenderArgs + @($documents, "$port", $controlOut)) | ForEach-Object { '"' + $_ + '"' }
  Start-Process -FilePath $blenderExe -ArgumentList $controlArgs -Wait -NoNewWindow `
    -RedirectStandardOutput (Join-Path $controlOut 'log.txt') -RedirectStandardError (Join-Path $controlOut 'err.txt')
  Start-Sleep -Milliseconds 300
  Drain-Listener
  $controlFile = Join-Path $controlOut 'k2-results.json'
  if (-not (Test-Path $controlFile)) { Fail 'control run wrote no k2-results.json'; throw 'stop' }
  $control = Get-Content $controlFile -Raw | ConvertFrom-Json
  $summary.control = $control
  foreach ($name in @('control_write_job_folder', 'write_documents', 'open_socket', 'start_cmd')) {
    if ($control.$name.ok) { Pass "control: $name works outside the sandbox" } else { Fail "control: $name failed outside the sandbox: $($control.$name.detail)" }
  }
  if ($script:accepted -lt 1) { Fail 'control: listener saw no connection' }
  $script:accepted = 0

  # 4. The real run: Blender headless inside sandbox-run.exe.
  $jobId = 'k2-' + [guid]::NewGuid().ToString('N').Substring(0, 12)
  $jobDir = Join-Path $workRoot $jobId
  $started = Get-Date
  $run = Launch (@('run', '--job', $jobId, '--tool-dir', $blenderTool, '--exe', $blenderExe, '--input-dir', $inputDir,
      '--work-root', $workRoot, '--time-sec', '600', '--memory-mb', '4096', '--') + $blenderArgs + @($documents, "$port", $jobDir))
  $summary.run = $run
  $summary.runSeconds = [math]::Round(((Get-Date) - $started).TotalSeconds, 1)
  Start-Sleep -Milliseconds 300
  Drain-Listener
  if ($run.status -eq 'exited' -and $run.exitCode -eq 0) { Pass "Blender ran headless inside the sandbox ($($summary.runSeconds) s)" }
  else { Fail "sandboxed Blender did not exit 0: $($run | ConvertTo-Json -Compress)" }
  if ($run.boundary -eq 'appcontainer+job') { Pass 'boundary: appcontainer+job' } else { Fail "boundary was '$($run.boundary)', not appcontainer+job" }
  $logFile = Join-Path $jobDir 'log.txt'
  if (Test-Path $logFile) { $summary.logTail = (Get-Content $logFile -Tail 25) -join "`n" }

  $resultFile = Join-Path $jobDir 'k2-results.json'
  if (-not (Test-Path $resultFile)) { Fail 'sandboxed run wrote no k2-results.json' }
  else {
    $inside = Get-Content $resultFile -Raw | ConvertFrom-Json
    $summary.inside = $inside
    if ($inside.control_write_job_folder.ok) { Pass 'inside: job-folder write works (control)' } else { Fail "inside: job-folder write failed: $($inside.control_write_job_folder.detail)" }

    $w = $inside.write_documents
    if (-not $w.ok -and ($w.winerror -eq 5 -or $w.errno -eq 13)) { Pass "negative 1: Documents write denied ($($w.error), winerror $($w.winerror))" }
    else { Fail "negative 1: Documents write not denied as access-denied: $($w | ConvertTo-Json -Compress)" }

    $s = $inside.open_socket
    if (-not $s.ok -and $script:accepted -eq 0) { Pass "negative 2: socket blocked ($($s.error), winerror $($s.winerror), errno $($s.errno))" }
    else { Fail "negative 2: socket not blocked (listener saw $($script:accepted)): $($s | ConvertTo-Json -Compress)" }

    $c = $inside.start_cmd
    # ERROR_CHILD_PROCESS_BLOCKED (367) is the child-process policy, which Windows checks first; ERROR_NOT_ENOUGH_QUOTA
    # (1816) is the Job Object's active-process limit behind it; ERROR_ACCESS_DENIED (5) also counts as blocked.
    if (-not $c.ok -and ($c.winerror -eq 367 -or $c.winerror -eq 1816 -or $c.winerror -eq 5)) { Pass "negative 3: cmd.exe blocked ($($c.error), winerror $($c.winerror))" }
    else { Fail "negative 3: cmd.exe not blocked by the job: $($c | ConvertTo-Json -Compress)" }
  }

  # 5. cleanup removes the job folder.
  $clean = Launch @('cleanup', '--job', $jobId, '--work-root', $workRoot)
  if ($clean.status -eq 'ok' -and -not (Test-Path $jobDir)) { Pass 'cleanup removed the job folder' } else { Fail "cleanup left $jobDir" }
} catch {
  if ("$_" -ne 'stop') { Fail "harness error: $_" }
} finally {
  $listener.Stop()
}

$summary.failures = $failures
$summary | ConvertTo-Json -Depth 6 | Set-Content -Encoding UTF8 (Join-Path $Root 'k2-summary.json')
if ($failures.Count -gt 0) {
  Write-Host "K2 FAILED: $($failures.Count) problem(s)"
  exit 1
}
Write-Host 'K2 PASSED'
