#!/bin/bash
# install_iopaint.sh — LaMa 一键安装器（macOS / Linux）
# 用法：bash install_iopaint.sh

set -e
echo ""
echo "============================================================"
echo "  LaMa AI 修复服务  •  一键安装（macOS / Linux）"
echo "============================================================"
echo ""

# ─── 检测 Python ──────────────────────────────────────────────
if ! command -v python3 &>/dev/null; then
    echo "[ERROR] 未找到 python3，请先安装 Python 3.10+"
    echo "  Mac: brew install python"
    echo "  Ubuntu: sudo apt install python3 python3-pip"
    exit 1
fi
python3 --version

# ─── 升级 pip ─────────────────────────────────────────────────
echo ""
echo "[步骤 1/4] 升级 pip..."
python3 -m pip install --upgrade pip -q

# ─── 安装核心依赖 ─────────────────────────────────────────────
echo "[步骤 2/4] 安装核心依赖..."
python3 -m pip install \
    "Pillow>=10.4.0" \
    "numpy>=1.24" \
    "fastapi>=0.110" \
    "uvicorn[standard]" \
    "python-multipart" \
    "huggingface_hub" \
    "lightning" \
    "omegaconf" \
    "hydra-core" \
    "kornia" \
    --prefer-binary -q
echo "[OK] 核心依赖安装完成"

# ─── 检测并安装 PyTorch ──────────────────────────────────────
echo ""
echo "[步骤 3/4] 检测 PyTorch..."
if python3 -c "import torch; print('torch found')" 2>/dev/null | grep -q "found"; then
    TORCH_VER=$(python3 -c "import torch; print(torch.__version__)")
    echo "[OK] PyTorch $TORCH_VER 已安装，跳过"
else
    IS_MAC=$(uname -s | grep -c Darwin || true)
    IS_ARM=$(uname -m | grep -c arm64 || true)
    echo "[INFO] 未检测到 PyTorch，开始安装..."
    if [ "$IS_MAC" -gt 0 ]; then
        echo "[INFO] macOS 系统：安装 PyTorch（支持 MPS Apple Silicon 加速）"
        python3 -m pip install torch torchvision -q
    else
        echo "[INFO] Linux 系统：安装 PyTorch CPU 版本"
        echo "[INFO] 若有 NVIDIA GPU，可改为：pip install torch torchvision --index-url https://download.pytorch.org/whl/cu118"
        python3 -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu -q
    fi
fi

# ─── 验证 ────────────────────────────────────────────────────
echo ""
echo "[步骤 4/4] 验证安装..."
python3 -c "
import torch, fastapi, uvicorn, PIL, numpy
device = 'cuda' if torch.cuda.is_available() else ('mps' if hasattr(torch.backends,'mps') and torch.backends.mps.is_available() else 'cpu')
print(f'  PyTorch : {torch.__version__}')
print(f'  设备    : {device}')
print('  [PASS] 全部依赖验证通过')
"

echo ""
echo "============================================================"
echo "  ✅ 安装完成！运行 bash start_lama.sh 启动 AI 服务"
echo "  首次启动将自动下载 LaMa 模型权重（约 200MB）"
echo "============================================================"
echo ""
