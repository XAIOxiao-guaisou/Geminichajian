# start_lama.ps1 — LaMa AI 修复服务启动器（PowerShell，避开 cmd 中文路径问题）
$Host.UI.RawUI.WindowTitle = "LaMa AI 修复服务"

Write-Host ""
Write-Host " ====================================================" -ForegroundColor Cyan
Write-Host "   LaMa AI 修复服务  |  监听 127.0.0.1:8080" -ForegroundColor Cyan
Write-Host " ====================================================" -ForegroundColor Cyan
Write-Host ""

# 切换到脚本所在目录
Set-Location $PSScriptRoot

# ─── 强制清除端口 8080 ────────────────────────────────────
$listeners = netstat -ano | Select-String ":8080 " | Select-String "LISTENING"
if ($listeners) {
    Write-Host " [清理] 检测到端口 8080 被占用，正在强制释放..." -ForegroundColor Yellow
    $listeners | ForEach-Object {
        $pid_ = ($_ -split "\s+")[-1]
        Write-Host " [清理] 终止 PID=$pid_" -ForegroundColor Yellow
        taskkill /PID $pid_ /F 2>$null | Out-Null
    }
    Start-Sleep 1
    Write-Host " [OK]   端口 8080 已释放" -ForegroundColor Green
}

# ─── 检测 lama_server.py ──────────────────────────────────
if (-not (Test-Path "lama_server.py")) {
    Write-Host " [ERROR] 未找到 lama_server.py！" -ForegroundColor Red
    Write-Host "         请确认文件在同一目录下。"
    Read-Host "按回车键退出"
    exit 1
}

# ─── 检测 Python 依赖 ─────────────────────────────────────
Write-Host " [检测] 验证 Python 依赖..."
$check = python -c "import torch, fastapi, uvicorn, PIL; print('ok')" 2>&1
if ($LASTEXITCODE -ne 0 -or $check -notmatch "ok") {
    Write-Host " [ERROR] 缺少必要依赖！请先运行 install_iopaint.bat 安装。" -ForegroundColor Red
    Write-Host "         错误详情: $check"
    Read-Host "按回车键退出"
    exit 1
}
Write-Host " [OK]   依赖验证通过" -ForegroundColor Green

# ─── 检测 CUDA ─────────────────────────────────────────────
$cuda = python -c "import torch; print('yes' if torch.cuda.is_available() else 'no')" 2>&1
if ($cuda -match "yes") {
    Write-Host " [OK]   CUDA 可用 — GPU 推理模式 (GTX 1660S ~60ms/张)" -ForegroundColor Green
}
else {
    Write-Host " [WARN] CUDA 不可用 — 将使用 CPU 推理（速度较慢）" -ForegroundColor Yellow
}

# ─── 启动服务 ──────────────────────────────────────────────
Write-Host ""
Write-Host " [启动] 正在启动 LaMa 推理服务..." -ForegroundColor Cyan
Write-Host " [INFO] 首次运行将自动下载 LaMa 权重（约 200MB），请保持网络畅通"
Write-Host " [INFO] 模型加载完成后显示：LaMa 模型加载成功，服务就绪！"
Write-Host " [INFO] 按 Ctrl+C 安全停止服务"
Write-Host ""

# 设置无缓冲输出（关键：让下载进度和日志实时显示）
$env:PYTHONUNBUFFERED = "1"
$env:PYTHONIOENCODING = "utf-8"

# ── 防止 Python 在当前目录生成 __pycache__ 导致 Chrome 插件崩溃 ──
$env:PYTHONDONTWRITEBYTECODE = "1"

# ── 针对无显卡系统 (CPU 推理) 进行性能优化 ────────────────
# 将 PyTorch 限制为使用物理核心的线程数（避免超线程引发的上下切换开销）
try {
    $processors = Get-WmiObject Win32_Processor -ErrorAction Stop
    $physical_cores = ($processors | Measure-Object -Property NumberOfCores -Sum).Sum
}
catch {
    $physical_cores = 4
}
if ($physical_cores -le 0) { $physical_cores = 4 }
$env:OMP_NUM_THREADS = $physical_cores
$env:MKL_NUM_THREADS = $physical_cores

python -u lama_server.py

# ─── 服务停止后停留 ────────────────────────────────────────
Write-Host ""
Write-Host " [!] 服务已停止" -ForegroundColor Yellow
Read-Host "按回车键退出"
