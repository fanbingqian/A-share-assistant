# GlobalMarketMonitor health watchdog (Windows PowerShell 5.1, ASCII only)
# Default: resident loop, checks /api/health every 30s and restarts the service if down.
# -Once  : single check for scheduled-task fallback (no resident loop).
# No third-party modules; all paths point to the D: project folder.

param(
  [switch]$Once,
  [int]$IntervalSec = 30,
  [int]$TimeoutSec = 6
)

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'   # suppress Invoke-WebRequest progress bar

$Root    = 'D:\WorkBuddy\projects\GlobalMarketMonitor'
$Node    = Join-Path $env:USERPROFILE '.workbuddy\binaries\node\versions\22.22.2-6\node.exe'
$Entry   = Join-Path $Root 'server\server.js'
$LogDir  = Join-Path $Root 'data'
$Log     = Join-Path $LogDir 'watchdog.log'
$SvcOut  = Join-Path $LogDir 'service-stdout.log'
$SvcErr  = Join-Path $LogDir 'service-stderr.log'
$Health  = 'http://127.0.0.1:8777/api/health'
$Port    = 8777

# Hermes official channel: Windows-side bridge on 8765 (auto-wakes WSL on demand).
# When WSL2 Ubuntu is reclaimed (Stopped), the WSL systemd bridge disappears and
# Node's fetch to 127.0.0.1:8765 returns ECONNREFUSED -> "fetch failed" in the UI.
$BridgeHealth = 'http://127.0.0.1:8765/health'
$BridgePort   = 8765
$BridgeEntry  = Join-Path $Root 'hermes-bridge\hermes-bridge-win.js'
$BridgeOut    = Join-Path $LogDir 'hermes-bridge-win-stdout.log'
$BridgeErr    = Join-Path $LogDir 'hermes-bridge-win-stderr.log'

# WSL keep-alive: hold a long-lived wsl.exe client (sleep 86400) so Ubuntu stays
# Running and each Hermes call does NOT cold-boot WSL2 (cold boot + Hermes load +
# long DeepSeek generation can hit the 120s timeout).
$WslDistro       = 'Ubuntu'
$WslKeepAliveLog = Join-Path $LogDir 'wsl-keepalive.txt'
$WslKeepAliveSec = 60   # throttle: skip re-check within 60s (cold boot takes ~4s)

# News freshness watch: /api/health exposes newsStale=true when news has not updated
# for >10 min. The server.js busy-lock now self-heals on a 90s timeout, so this is a
# last-resort detector for other causes (network outage, source-wide failure).
# Only logs a warning; it does NOT restart the service (restarting would drop live
# quote/event state and does not fix a network-level outage).

if (-not (Test-Path $Node)) {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { $Node = $cmd.Source } else { $Node = $null }
}

function Write-Log([string]$msg) {
  $line = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' ' + $msg
  Add-Content -Path $Log -Value $line -Encoding UTF8
  try {
    $lines = @(Get-Content -Path $Log -Encoding UTF8)
    if ($lines.Count -gt 3000) {
      $lines | Select-Object -Last 2000 | Set-Content -Path $Log -Encoding UTF8
    }
  } catch {}
}

function Test-Health {
  try {
    $r = Invoke-WebRequest -Uri $Health -Method Get -TimeoutSec $TimeoutSec -UseBasicParsing
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

function Start-MonitorService {
  if (-not $Node -or -not (Test-Path $Entry)) {
    Write-Log 'ERROR node.exe or server/server.js missing - cannot start'
    return $false
  }
  $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if ($listener) {
    Write-Log ('port ' + $Port + ' already has a listener (pid ' + ($listener.OwningProcess | Select-Object -First 1) + ') - skip start')
    return $true
  }
  # NOTE: Start-Process is avoided here. It builds a .NET environment dictionary and
  # throws "An item with the same key has already been added" when both 'https_proxy'
  # and 'HTTPS_PROXY' (case variants) exist on this machine. cmd.exe / WScript.Shell
  # inherits the raw environment block without that restriction.
  try {
    $cmdLine = 'cmd.exe /c cd /d "' + $Root + '" && "' + $Node + '" server\server.js --no-browser' +
      ' > "' + $SvcOut + '" 2> "' + $SvcErr + '"'
    $ws = New-Object -ComObject WScript.Shell
    $rc = $ws.Run($cmdLine, 0, $false)   # 0 = hidden window, false = do not wait
    Write-Log ('started service via hidden cmd (rc=' + $rc + ', logs: service-stdout.log / service-stderr.log)')
    return ($rc -eq 0)
  } catch {
    Write-Log ('ERROR start failed: ' + $_.Exception.Message)
    return $false
  }
}

function Test-BridgeHealth {
  try {
    $r = Invoke-WebRequest -Uri $BridgeHealth -Method Get -TimeoutSec $TimeoutSec -UseBasicParsing
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

function Test-NewsFresh {
  try {
    $r = Invoke-WebRequest -Uri $Health -Method Get -TimeoutSec $TimeoutSec -UseBasicParsing
    if ($r.StatusCode -ne 200) { return $true }
    $j = $r.Content | ConvertFrom-Json
    if ($null -ne $j.newsStale) { return (-not $j.newsStale) }
    return $true   # field missing (old server code) -> cannot judge, assume fresh
  } catch { return $true }
}

# Hold one long-lived `wsl.exe ... sleep 86400` client so Ubuntu stays Running
# (an active Windows-side client prevents WSL idle shutdown).
# NOTE: do NOT decide from `wsl -l -v` text. Its UTF-16 output contains NUL bytes
# in a non-interactive scheduled-task session, so 'Ubuntu\s+Running' never matches
# there and a new sleep client was spawned every minute (124 stacked processes).
# Checking for an existing keep-alive client is both cheaper and reliable.
function Warm-WSL {
  try {
    $wsl = Get-Command wsl.exe -ErrorAction SilentlyContinue
    if (-not $wsl) { Write-Log 'WSL keep-alive skipped: wsl.exe not found'; return }
    $clients = @(Get-CimInstance Win32_Process -Filter "Name='wsl.exe'" -ErrorAction SilentlyContinue |
                 Where-Object { $_.CommandLine -match 'sleep 86400' })
    if ($clients.Count -ge 1) { return }   # already held Running, nothing to do
    $now = [double][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $last = 0
    if (Test-Path $WslKeepAliveLog) {
      [double]::TryParse((Get-Content $WslKeepAliveLog -Raw -ErrorAction SilentlyContinue), [ref]$last) | Out-Null
    }
    if (($now - $last) -lt $WslKeepAliveSec) { return }   # throttle cold-boot window
    $cmdLine = 'cmd.exe /c wsl.exe -d ' + $WslDistro + ' --exec sleep 86400 >nul 2>&1'
    $ws = New-Object -ComObject WScript.Shell
    $ws.Run($cmdLine, 0, $false) | Out-Null   # async hidden, holds WSL Running
    Set-Content -Path $WslKeepAliveLog -Value ([string]$now) -Encoding ASCII
    Write-Log 'WSL keep-alive client started (sleep 86400)'
  } catch {
    Write-Log ('WSL keep-alive ERROR: ' + $_.Exception.Message)
  }
}

function Start-HermesBridge {
  if (-not $Node -or -not (Test-Path $BridgeEntry)) {
    Write-Log 'ERROR node.exe or hermes-bridge-win.js missing - cannot start bridge'
    return $false
  }
  $listener = Get-NetTCPConnection -LocalPort $BridgePort -State Listen -ErrorAction SilentlyContinue
  if ($listener) {
    Write-Log ('bridge port ' + $BridgePort + ' already has a listener - skip start')
    return $true
  }
  try {
    $cmdLine = 'cmd.exe /c cd /d "' + $Root + '" && "' + $Node + '" hermes-bridge\hermes-bridge-win.js' +
      ' > "' + $BridgeOut + '" 2> "' + $BridgeErr + '"'
    $ws = New-Object -ComObject WScript.Shell
    $rc = $ws.Run($cmdLine, 0, $false)   # hidden, no wait
    Write-Log ('started hermes bridge via hidden cmd (rc=' + $rc + ')')
    return ($rc -eq 0)
  } catch {
    Write-Log ('ERROR bridge start failed: ' + $_.Exception.Message)
    return $false
  }
}

if ($Once) {
  if (Test-Health) {
    Write-Log 'ONCE check: service healthy'
  } else {
    Write-Log 'ONCE check: service unhealthy -> starting service'
    Start-MonitorService | Out-Null
  }
  if (Test-BridgeHealth) {
    Write-Log 'ONCE check: hermes bridge healthy'
  } else {
    Write-Log 'ONCE check: hermes bridge down -> starting bridge'
    Start-HermesBridge | Out-Null
  }
  # news freshness watch (logs only, no restart)
  if (-not (Test-NewsFresh)) {
    Write-Log 'ONCE check: news STALE (feed stopped updating >10min)'
  }
  # keep WSL warm: remove the cold-boot variable so Hermes latency stays ~30-50s
  Warm-WSL
  exit 0
}

Write-Log ('watchdog resident started (interval=' + $IntervalSec + 's, node=' + $Node + ')')
$failStreak = 0
while ($true) {
  if (Test-Health) {
    $failStreak = 0
  } else {
    $failStreak++
    Write-Log ('health DOWN (streak ' + $failStreak + ') -> restart attempt')
    Start-MonitorService | Out-Null
  }
  # Hermes official channel: keep 8765 alive so the UI never shows "fetch failed"
  if (-not (Test-BridgeHealth)) {
    Write-Log 'hermes bridge DOWN -> start attempt'
    Start-HermesBridge | Out-Null
  }
  # news freshness watch (logs only, no restart)
  if (-not (Test-NewsFresh)) {
    Write-Log 'news STALE (feed stopped updating >10min)'
  }
  # keep WSL warm (every 5 min), remove cold-boot variable
  Warm-WSL
  # backoff: 30s -> 60s -> 120s -> ... capped at 300s while unhealthy
  $wait = $IntervalSec
  if ($failStreak -gt 1) { $wait = [Math]::Min(300, $IntervalSec * [Math]::Pow(2, [Math]::Min(4, $failStreak - 1))) }
  Start-Sleep -Seconds $wait
}
