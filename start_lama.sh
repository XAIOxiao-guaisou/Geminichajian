#!/bin/bash
# start_lama.sh — LaMa AI 修复服务启动器（macOS / Linux）
# 用法：bash start_lama.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo ""
echo "====================================================="
echo "  LaMa AI 修复服务  |  监听 127.0.0.1:8080"
echo "====================================================="
echo ""

# ─── 强制清除端口 8080 ───────────────────────────────────────
PID=$(lsof -ti:8080 2>/dev/null || true)
if [ -n "$PID" ]; then
    echo " [清理] 端口 8080 被占用（PID=$PID），强制释放..."
    kill -9 $PID 2>/dev/null || true
    sleep 1
    echo " [OK]   端口 8080 已释放"
fi

# ─── 检测 lama_server.py ────────────────────────────────────
if [ ! -f "lama_server.py" ]; then
    echo " [ERROR] 未找到 lama_server.py！请确认文件在同一目录下。"
    exit 1
fi

# ─── 检测 Python 依赖 ────────────────────────────────────────
echo " [检测] 验证 Python 依赖..."
if ! python3 -c "import torch, fastapi, uvicorn, PIL" 2>/dev/null; then
    echo " [ERROR] 缺少依赖！请先运行：bash install_iopaint.sh"
    exit 1
fi
echo " [OK]   依赖验证通过"

# ─── 检测设备 ────────────────────────────────────────────────
DEVICE=$(python3 -c "
import torch
if torch.cuda.is_available(): print('CUDA (GPU)')
elif hasattr(torch.backends,'mps') and torch.backends.mps.is_available(): print('MPS (Apple Silicon)')
else: print('CPU')
" 2>/dev/null)
echo " [OK]   推理设备：$DEVICE"

# ─── 启动服务 ────────────────────────────────────────────────
echo ""
echo " [启动] 正在启动 LaMa 推理服务..."
echo " [INFO] 首次运行将自动下载 LaMa 权重（约 200MB）"
echo " [INFO] 模型加载完成后显示：✅ LaMa 模型加载成功，服务就绪！"
echo " [INFO] 按 Ctrl+C 停止服务"
echo ""

export PYTHONUNBUFFERED=1
export PYTHONIOENCODING=utf-8
export PYTHONDONTWRITEBYTECODE=1

# 针对 CPU 模式优化 PyTorch 线程数（使用物理核心数）
if [ "$DEVICE" = "CPU" ]; then
    CORES=$(getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.logicalcpu 2>/dev/null || echo 4)
    PHYSICAL_CORES=$(( CORES > 2 ? CORES / 2 : CORES ))
    export OMP_NUM_THREADS=$PHYSICAL_CORES
    export MKL_NUM_THREADS=$PHYSICAL_CORES
fi

python3 -u lama_server.py

echo ""
echo " [!] 服务已停止"
