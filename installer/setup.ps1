<#
.SYNOPSIS
  A股助手安装后环境检查与自动补齐（Windows 侧）
.DESCRIPTION
  由 NSIS 安装钩子调用。依次检查：Windows 版本 → WSL → Ubuntu →
  Hermes Agent → DeepSeek Key。缺失项自动安装/下载，全程写日志。
  日志：<安装目录>\resources\app\data\install-log.txt
.PARAMETER InstallDir
  应用安装目录（默认取脚本所在目录的上两级）
.PARAMETER NonInteractive
  不弹 UAC / 不等待用户输入；用于无人值守场景
#>
param(
  [string]$InstallDir = '',
  [switch]$NonInteractive
)

$ErrorActionPreference = 'Continue'
$script:LogLines = [System.Collections.Generic.List[string]]::new()

function Write-Log([string]$msg) {
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  $script:LogLines.Add($line) | Out-Null
  try { Write-Host $line } catch {}
}

function Flush-Log {
  if ([string]::IsNullOrEmpty($InstallDir)) { return }
  $dataDir = Join-Path $InstallDir 'resources\app\data'
  try {
    if (!(Test-Path $dataDir)) { New-Item -ItemType Directory -Force -Path $dataDir | Out-Null }
    [System.IO.File]::WriteAllLines((Join-Path $dataDir 'install-log.txt'), $script:LogLines, [System.Text.Encoding]::UTF8)
  } catch {}
}

function Write-Status([string]$status, [string]$detail) {
  if ([string]::IsNullOrEmpty($InstallDir)) { return }
  $dataDir = Join-Path $InstallDir 'resources\app\data'
  try {
    if (!(Test-Path $dataDir)) { New-Item -ItemType Directory -Force -Path $dataDir | Out-Null }
    $txt = "STATUS=$status`r`nDETAIL=$detail`r`nTIME=$(Get-Date -Format o)`r`n"
    [System.IO.File]::WriteAllText((Join-Path $dataDir 'install-status.txt'), $txt, [System.Text.Encoding]::UTF8)
  } catch {}
}

if ([string]::IsNullOrEmpty($InstallDir)) {
  $InstallDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
}
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
Write-Log "安装目录：$InstallDir"

# ---------- 1. Windows 版本 ----------
Write-Log '检查 Windows 版本…'
$os = Get-CimInstance Win32_OperatingSystem
$ver = [version]$os.Version
if ($ver.Major -lt 10 -or ($ver.Major -eq 10 -and $ver.Build -lt 17763)) {
  Write-Log '✗ 需要 Windows 10 1809 / Windows 11 64 位或更高版本'
  Write-Status 'FAIL' 'Windows version too old'
  Flush-Log; exit 1
}
if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
  Write-Log '✗ 仅支持 x64 系统'
  Write-Status 'FAIL' 'x64 required'
  Flush-Log; exit 1
}
Write-Log '✓ Windows 版本满足要求'

# ---------- 2. WSL ----------
Write-Log '检查 WSL…'
$wslOk = $false
try {
  $null = & wsl.exe --status 2>&1
  $wslOk = ($LASTEXITCODE -eq 0)
} catch {}
if (!$wslOk) {
  Write-Log 'WSL 未启用，尝试自动安装（可能需要管理员权限与重启）…'
  try {
    if (!$NonInteractive) {
      $p = Start-Process -FilePath 'wsl.exe' -ArgumentList @('--install', '-d', 'Ubuntu') -Verb RunAs -Wait -PassThru
      $wslOk = ($p.ExitCode -eq 0 -or $p.ExitCode -eq 1)
    } else {
      & wsl.exe --install -d Ubuntu 2>&1 | ForEach-Object { Write-Log $_ }
      $wslOk = ($LASTEXITCODE -eq 0)
    }
  } catch {
    Write-Log ('✗ WSL 自动安装失败：' + $_.Exception.Message)
  }
}
if ($wslOk) {
  Write-Log '✓ WSL 可用'
} else {
  Write-Log '✗ WSL 不可用。智能体功能将降级，请手动运行：wsl --install -d Ubuntu 后重启电脑。'
  Write-Status 'DEGRADED' 'WSL unavailable'
  Flush-Log; exit 0
}

# ---------- 3. Ubuntu 发行版 ----------
Write-Log '检查 Ubuntu 发行版…'
$ubuntuOk = $false
try {
  $out = & wsl.exe -d Ubuntu --exec sh -c 'echo OK' 2>&1
  $ubuntuOk = ($LASTEXITCODE -eq 0 -and ($out -join '') -match 'OK')
} catch {}
if (!$ubuntuOk) {
  Write-Log 'Ubuntu 未安装，尝试自动安装…'
  try {
    & wsl.exe --install -d Ubuntu 2>&1 | ForEach-Object { Write-Log $_ }
    Start-Sleep -Seconds 3
    $out = & wsl.exe -d Ubuntu --exec sh -c 'echo OK' 2>&1
    $ubuntuOk = ($LASTEXITCODE -eq 0 -and ($out -join '') -match 'OK')
  } catch {}
}
if (!$ubuntuOk) {
  Write-Log '✗ Ubuntu 不可用。可能需要重启电脑后再次运行本脚本。'
  Write-Status 'DEGRADED' 'Ubuntu unavailable (reboot may be required)'
  Flush-Log; exit 0
}
Write-Log '✓ Ubuntu 可用'

# ---------- 4. 读取 DeepSeek Key ----------
$key = ''
$cfgPath = Join-Path $InstallDir 'resources\app\data\config.json'
if (Test-Path $cfgPath) {
  try {
    $cfg = Get-Content -Raw -Encoding UTF8 $cfgPath | ConvertFrom-Json
    $key = [string]$cfg.agent.apiKey
  } catch {}
}
if ([string]::IsNullOrWhiteSpace($key) -and !$NonInteractive) {
  Write-Host ''
  Write-Host '请输入 DeepSeek API Key（sk- 开头；直接回车可跳过，稍后在界面填写）：'
  try {
    $secure = Read-Host -AsSecureString
    $ptr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $typed = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    if (![string]::IsNullOrWhiteSpace($typed)) {
      $key = $typed.Trim()
      if ($cfg -and $cfg.agent) {
        $cfg.agent.apiKey = $key
        $json = $cfg | ConvertTo-Json -Depth 30
        [System.IO.File]::WriteAllText($cfgPath, $json, [System.Text.UTF8Encoding]::new($false))
        Write-Log '✓ 已保存输入的 Key 到本机 config.json（不写日志）'
      }
    }
  } catch {}
}
if ([string]::IsNullOrWhiteSpace($key)) {
  Write-Log '! 未配置 DeepSeek API Key，跳过连通性自检。可在界面「设置 → 智能体」填入。'
} else {
  Write-Log '✓ 已读取 DeepSeek Key（内容不写日志）'
}

# ---------- 5. 调用 WSL 侧安装脚本 ----------
$appWsl = & wsl.exe -d Ubuntu --exec wslpath "$InstallDir" 2>&1
$appWsl = ([string]($appWsl -join '')).Trim()
if ([string]::IsNullOrEmpty($appWsl)) {
  Write-Log '✗ 无法转换安装目录的 WSL 路径'
  Write-Status 'DEGRADED' 'wslpath failed'
  Flush-Log; exit 0
}
$shWin = Join-Path $PSScriptRoot 'setup-wsl.sh'
$shWsl = & wsl.exe -d Ubuntu --exec wslpath "$shWin" 2>&1
$shWsl = ([string]($shWsl -join '')).Trim()

$keyFile = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'a-share-key-' + [guid]::NewGuid().ToString('N') + '.txt')
if (![string]::IsNullOrWhiteSpace($key)) {
  [System.IO.File]::WriteAllText($keyFile, $key, [System.Text.UTF8Encoding]::new($false))
}
$keyWsl = ''
if (Test-Path $keyFile) {
  $keyWsl = ([string](& wsl.exe -d Ubuntu --exec wslpath "$keyFile" 2>&1) -join '').Trim()
}

Write-Log '开始 WSL 侧环境检查与 Hermes 安装（可能耗时数分钟）…'
try {
  & wsl.exe -d Ubuntu --exec bash $shWsl $appWsl $keyWsl 2>&1 | ForEach-Object { Write-Log $_ }
  $exitCode = $LASTEXITCODE
} catch {
  Write-Log ('✗ WSL 侧脚本异常：' + $_.Exception.Message)
  $exitCode = 99
}
if (Test-Path $keyFile) { Remove-Item -Force $keyFile -ErrorAction SilentlyContinue }

if ($exitCode -eq 0) {
  Write-Log '✓ 环境检查与 Hermes 安装完成'
  Write-Status 'OK' 'Hermes ready'
} else {
  Write-Log ("! WSL 侧脚本退出码：$exitCode（详见 install-log.txt）")
  Write-Status 'DEGRADED' "setup-wsl exit $exitCode"
}

# ---------- 6. 桌面快捷方式 ----------
try {
  $exe = Join-Path $InstallDir 'A股助手.exe'
  if (!(Test-Path $exe)) { $exe = Join-Path $InstallDir 'GlobalMarketMonitor.exe' }
  if (Test-Path $exe) {
    $ws = New-Object -ComObject WScript.Shell
    $sc = $ws.CreateShortcut([System.IO.Path]::Combine($env:USERPROFILE, 'Desktop', 'A股助手.lnk'))
    $sc.TargetPath = $exe
    $sc.WorkingDirectory = $InstallDir
    $sc.IconLocation = $exe
    $sc.Save()
    Write-Log '✓ 桌面快捷方式已创建'
  }
} catch {}

Flush-Log
Write-Log '安装配置完成。'
