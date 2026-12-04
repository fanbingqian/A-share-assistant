; NSIS include —— A股助手（electron-builder 钩子宏）
; 通过 nsis.include 引入。可用的宏：customInstall / customUnInstall / customInit 等

!macro customInstall
  ; 程序会在 resources\app\data 写配置与日志，安装时先建好，避免权限问题
  CreateDirectory "$INSTDIR\resources\app\data"

  ; 安装时执行环境预检：Windows → WSL → Ubuntu → Hermes Agent → DeepSeek Key
  ; 缺失项自动下载补齐；脚本自身写日志到 resources\app\data\install-log.txt
  ExecWait '"powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\installer\setup.ps1" -InstallDir "$INSTDIR"'
!macroend

!macro customUnInstall
  Delete "$DESKTOP\A股助手.lnk"
  Delete "$DESKTOP\GlobalMarketMonitor.lnk"
!macroend
