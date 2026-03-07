@echo off
chcp 65001 >nul
title IOPaint LaMa — 全自动安装器
color 0B

echo.
echo  ╔══════════════════════════════════════════════════════════╗
echo  ║   LaMa 本地 AI 服务  •  全自动安装                     ║
echo  ║   依赖：torch (CUDA) + fastapi + uvicorn + Pillow       ║
echo  ║   兼容：Python 3.10 ~ 3.13  (无需 iopaint 包)          ║
echo  ╚══════════════════════════════════════════════════════════╝
echo.

:: ─── 1. 检测 Python ────────────────────────────────────────────
where python >nul 2>&1
if %errorlevel% neq 0 (
    echo [ERROR] 未找到 Python！请先安装 Python 3.10+ 并加入 PATH。
    pause & exit /b 1
)
for /f "tokens=*" %%v in ('python --version 2^>^&1') do echo [OK]   %%v 已检测到
echo.

:: ─── 2. 升级 pip（不升级 setuptools，避免 3.13 兼容破坏）────────
echo [步骤 1/4] 升级 pip...
python -m pip install --upgrade pip --quiet
echo [OK]   pip 已是最新版

:: ─── 3. 安装核心依赖（全部有 Python 3.13 预编译 wheel）──────────
echo.
echo [步骤 2/4] 安装 FastAPI + Uvicorn + Pillow + Numpy...
python -m pip install ^
    "Pillow>=10.4.0" ^
    "numpy>=1.24" ^
    "fastapi>=0.110" ^
    "uvicorn[standard]" ^
    "python-multipart" ^
    "huggingface_hub" ^
    "lightning" ^
    "omegaconf" ^
    "hydra-core" ^
    "kornia" ^
    --prefer-binary --quiet

if %errorlevel% neq 0 (
    echo [ERROR] 核心依赖安装失败！请检查网络连接。
    pause & exit /b 1
)
echo [OK]   FastAPI / Uvicorn / Pillow / Numpy 安装完成

:: ─── 4. 检测 PyTorch（已装则跳过，节省 2-3 GB） ─────────────────
echo.
echo [步骤 3/4] 检测 PyTorch / CUDA...
python -c "import torch; v=torch.__version__; c=torch.cuda.is_available(); print(f'  torch {v}  CUDA={c}')" 2>nul
if %errorlevel% == 0 (
    echo [OK]   PyTorch 已安装，跳过下载
    goto :verify
)

echo [INFO] 未检测到 PyTorch，安装 CUDA 11.8 版本（约 2-3 GB）...
echo [INFO] 若你的 CUDA 版本 >= 12，请按 Ctrl+C，将脚本里 cu118 改为 cu121
echo.
python -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cu118 --quiet
if %errorlevel% neq 0 (
    echo [ERROR] PyTorch 安装失败！请检查网络或访问 https://pytorch.org 手动安装。
    pause & exit /b 1
)

:verify
:: ─── 5. 验证完整环境 ─────────────────────────────────────────────
echo.
echo [步骤 4/4] 验证安装...
python -c "import torch, fastapi, uvicorn, PIL, numpy; print('  [PASS] 全部依赖验证通过'); print(f'  PyTorch : {torch.__version__}'); print(f'  CUDA    : {torch.cuda.is_available()}'); print(f'  GPU     : {torch.cuda.get_device_name(0) if torch.cuda.is_available() else \"N/A\"}')"
if %errorlevel% neq 0 (
    echo [WARNING] 部分依赖验证失败，请重新运行本脚本。
    pause & exit /b 1
)

echo.
echo  ╔══════════════════════════════════════════════════════════╗
echo  ║   ✅ 安装完成！                                         ║
echo  ║   - 运行 start_iopaint.bat 启动 AI 服务                ║
echo  ║   - 首次启动将从网络下载 LaMa 模型权重（~200MB）       ║
echo  ╚══════════════════════════════════════════════════════════╝
echo.
pause
