@echo off
chcp 65001 >nul
title 枫泾麻将 · Windows 桌面房主
cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 22+（推荐 24）：https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo 首次启动，正在安装依赖...
  call npm install
)

if not exist "apps\client\dist\index.html" (
  echo 正在构建枫泾麻将前端与核心引擎...
  call npm run build
)

echo.
echo 正在启动枫泾麻将本地局域网房主（默认端口 3002）...
echo 提示：同 Wi-Fi 下的手机/平板/电脑扫码或访问局域网地址即可同桌联机！
echo.

start "" cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:3002"
node apps\server\dist\index.js
pause
