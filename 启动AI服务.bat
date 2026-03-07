@echo off
chcp 65001 >nul
title Gemini Image Downloader - AI 引擎启动中心
color 0B

echo.
echo  ======================================================================
echo     Gemini Image Downloader Pro (Antigravity 引擎控制中心) 
echo  ======================================================================
echo.
echo     1. 一键安装 / 更新 AI 环境依赖
echo     2. 启动 AI 服务 (自动检测显卡加速，推荐)
echo     3. 启动 AI 服务 (强制兼容纯 CPU 模式，适用于无显卡电脑)
echo     4. 退出
echo.
echo  ======================================================================
set /p choice="请选择操作编号 (1-4): "

if "%choice%"=="1" goto install
if "%choice%"=="2" goto start_auto
if "%choice%"=="3" goto start_cpu
if "%choice%"=="4" goto exit

:install
cls
echo 正在进入安装引导...
call install_iopaint.bat
pause
goto end

:start_auto
cls
echo 正在启动 AI 引擎 (智能调度模式)...
powershell -ExecutionPolicy Bypass -File "%~dp0start_lama.ps1"
goto end

:start_cpu
cls
echo 正在启动 AI 引擎 (强制 CPU 兼容模式)...
:: 设置明确的环境变量控制
set CUDA_VISIBLE_DEVICES=-1
powershell -ExecutionPolicy Bypass -File "%~dp0start_lama.ps1"
goto end

:exit
exit

:end
echo.
echo 按任意键返回主菜单...
pause >nul
cls
%0
