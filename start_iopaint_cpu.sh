#!/bin/bash
# start_iopaint_cpu.sh — 强制使用 CPU 运行 LaMa AI 修复服务
# 适用于需要排查 GPU/MPS 问题，或故意降级测试纯 CPU 性能的 Mac/Linux 用户

# 强行剥夺显卡可见性，在后续启动中会自动回退到 CPU 模式
export CUDA_VISIBLE_DEVICES="-1"
export MPS_DISABLED="1"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "====================================================="
echo "  [强制 CPU 模式] LaMa AI 修复服务"
echo "====================================================="

# 复用原本的核心启动脚本
bash start_lama.sh
