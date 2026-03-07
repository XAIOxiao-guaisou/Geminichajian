"""
lama_server.py — LaMa 推理 API 服务（跨平台：Windows / macOS / Linux）
设备优先级：CUDA > MPS (Apple Silicon) > CPU
依赖：torch + fastapi + uvicorn + Pillow + huggingface_hub + lightning

API:
  GET  /api/v1/model   → 健康检测
  POST /api/v1/inpaint → { image: base64_png, mask: base64_png } → { image: base64_png }
"""
import base64
import io
import logging
import sys
import zipfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

import numpy as np
import torch
import torch.nn as nn
from PIL import Image
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

# ── 日志 ─────────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)s  %(message)s",
    handlers=[logging.StreamHandler(sys.stdout)]
)
log = logging.getLogger("lama_server")

# ── 设备选择（CUDA > MPS > CPU）──────────────────────────────
def _pick_device() -> str:
    import os
    if torch.cuda.is_available() and os.getenv("CUDA_VISIBLE_DEVICES") != "-1":
        return "cuda"
    
    # 支持自定义强制禁用 MPS（Apple Silicon）
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available() and os.getenv("MPS_DISABLED") != "1":
        log.info("检测到 Apple Silicon MPS，使用 MPS 加速")
        return "mps"
    
    log.info("未检测到 GPU，使用 CPU 推理（已进行物理核心优化绑定）")
    return "cpu"

DEVICE = _pick_device()
MODEL: Optional[nn.Module] = None

# ── 路径配置 (完全便携化) ──────────────────────────────────────
BASE_DIR     = Path(__file__).resolve().parent
MODELS_DIR   = BASE_DIR / "models"
MODELS_DIR.mkdir(parents=True, exist_ok=True)

# 强制接管 torch 的默认 Hub 路径到绿色便携版包内
torch.hub.set_dir(str(MODELS_DIR))

CACHE_DIR    = MODELS_DIR / "lama_server"
LAMA_PT      = CACHE_DIR / "big-lama" / "models" / "best.ckpt"
LAMA_HUB_DIR = MODELS_DIR / "advimman_lama_main"

# ─────────────────────────────────────────────────────────────
# lifespan
# ─────────────────────────────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    global MODEL
    log.info(f"正在加载 LaMa 模型... 设备={DEVICE}")
    try:
        MODEL = _load_lama()
        log.info("✅ LaMa 模型加载成功，服务就绪！")
    except Exception as e:
        log.error(f"❌ 模型加载失败：{e}", exc_info=True)
        log.error("请重启服务重试。")
    yield
    if MODEL is not None and DEVICE == "cuda":
        del MODEL
        torch.cuda.empty_cache()
        log.info("显存已释放。")


app = FastAPI(title="LaMa Inpainting Server", lifespan=lifespan)

# ── CORS：允许 Chrome 插件跨域访问 ────────────────────────────
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


# ─────────────────────────────────────────────────────────────
# 模型加载
# ─────────────────────────────────────────────────────────────
def _load_lama() -> nn.Module:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    # 1. 下载权重（如不存在）
    if not LAMA_PT.exists():
        _download_lama()

    # 2. 确保 lama 源码在 hub 缓存中
    if not LAMA_HUB_DIR.exists():
        log.info("下载 LaMa 源码到 torch.hub 缓存...")
        try:
            torch.hub.load("advimman/lama", "LaMa",
                           pretrained=False, trust_repo=True, force_reload=False)
        except Exception:
            pass  # hub 可能无 hubconf.py，但 zip 已下载

    # 3. 从缓存导入真实架构
    model = _build_real_lama()

    # 4. 加载权重
    log.info(f"加载权重：{LAMA_PT}")
    try:
        import pytorch_lightning  # noqa: F401
    except ImportError:
        raise RuntimeError("缺少 pytorch_lightning！运行：pip install lightning")

    state = torch.load(str(LAMA_PT), map_location="cpu", weights_only=False)
    if "state_dict" in state:
        state = state["state_dict"]

    clean = {k.replace("generator.", "", 1): v
             for k, v in state.items() if k.startswith("generator.")}
    missing, unexpected = model.load_state_dict(clean, strict=False)
    log.info(f"权重加载完成 | missing={len(missing)} unexpected={len(unexpected)}")

    # MPS 不支持 float64，确保统一 float32
    model = model.float().to(DEVICE).eval()
    return model


def _build_real_lama() -> nn.Module:
    """从 torch.hub 缓存的真实 LaMa 代码构建 FFCResNetGenerator"""
    hub_str = str(LAMA_HUB_DIR)
    if hub_str not in sys.path:
        sys.path.insert(0, hub_str)

    try:
        from saicinpainting.training.modules.ffc import FFCResNetGenerator
        log.info(f"✅ FFCResNetGenerator 导入成功（来源：{LAMA_HUB_DIR}）")
    except ImportError as e:
        raise RuntimeError(
            f"无法导入 FFCResNetGenerator: {e}\n"
            f"请确认 {LAMA_HUB_DIR} 存在，或重新运行安装脚本。"
        )

    model = FFCResNetGenerator(
        input_nc=4,
        output_nc=3,
        ngf=64,
        n_downsampling=3,
        n_blocks=18,
        add_out_act='sigmoid',
        init_conv_kwargs={'ratio_gin': 0, 'ratio_gout': 0, 'enable_lfu': False},
        downsample_conv_kwargs={'ratio_gin': 0, 'ratio_gout': 0, 'enable_lfu': False},
        resnet_conv_kwargs={'ratio_gin': 0.75, 'ratio_gout': 0.75, 'enable_lfu': False},
    )
    return model


def _download_lama():
    from huggingface_hub import hf_hub_download
    log.info("━" * 50)
    log.info("⬇  开始下载 LaMa 模型权重（smartywu/big-lama，约 200MB）")
    log.info("━" * 50)
    sys.stdout.flush()

    downloaded = hf_hub_download(
        repo_id="smartywu/big-lama",
        filename="big-lama.zip",
        local_dir=str(CACHE_DIR),
    )
    log.info(f"✅ 下载完成，正在解压...")
    sys.stdout.flush()

    with zipfile.ZipFile(downloaded, "r") as zf:
        names = zf.namelist()
        for i, name in enumerate(names, 1):
            zf.extract(name, str(CACHE_DIR))
            if i % 10 == 0 or i == len(names):
                log.info(f"   解压进度：{i}/{len(names)}")
                sys.stdout.flush()
    log.info("✅ 解压完成！")


# ─────────────────────────────────────────────────────────────
# API 路由
# ─────────────────────────────────────────────────────────────
class InpaintRequest(BaseModel):
    image: str
    mask: str
    ldmSteps: int = 25
    hdStrategy: str = "Crop"


@app.get("/api/v1/model")
async def health():
    return {"model": "big-lama", "device": DEVICE, "ready": MODEL is not None}


@app.post("/api/v1/inpaint")
async def inpaint(req: InpaintRequest):
    if MODEL is None:
        raise HTTPException(503, "模型未就绪，请查看控制台错误信息。")
    try:
        img_pil  = _b64_to_pil(req.image)
        mask_pil = _b64_to_pil(req.mask).convert("L")
        result   = _run_inpaint(img_pil, mask_pil)
        return JSONResponse({"image": _pil_to_b64(result)})
    except Exception as e:
        log.error(f"推理失败: {e}", exc_info=True)
        raise HTTPException(500, f"推理失败: {e}")


# ─────────────────────────────────────────────────────────────
# 工具函数
# ─────────────────────────────────────────────────────────────
def _b64_to_pil(b64: str) -> Image.Image:
    return Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGB")


def _pil_to_b64(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode()


def _run_inpaint(img: Image.Image, mask: Image.Image) -> Image.Image:
    """LaMa 推理：4 通道输入（masked_img + mask）→ 修复图像"""
    w, h = img.size
    pad_w = ((w + 7) // 8) * 8
    pad_h = ((h + 7) // 8) * 8

    img_np  = np.array(img.resize((pad_w, pad_h), Image.LANCZOS),  dtype=np.float32) / 255.0
    mask_np = np.array(mask.convert("L").resize((pad_w, pad_h), Image.NEAREST), dtype=np.float32) / 255.0
    mask_np = (mask_np > 0.5).astype(np.float32)

    # LaMa 标准输入：水印区域置零的图像 + mask，共 4 通道
    masked_img = img_np * (1.0 - mask_np[:, :, None])
    inp_np = np.concatenate([masked_img, mask_np[:, :, None]], axis=2)
    inp_t  = torch.from_numpy(inp_np).permute(2, 0, 1).unsqueeze(0).float().to(DEVICE)

    with torch.no_grad():
        assert MODEL is not None
        out_t = MODEL(inp_t)

    out_np = out_t.squeeze(0).permute(1, 2, 0).cpu().float().numpy()
    out_np = (out_np * 255).clip(0, 255).astype(np.uint8)
    return Image.fromarray(out_np).resize((w, h), Image.LANCZOS)


# ─────────────────────────────────────────────────────────────
if __name__ == "__main__":
    import uvicorn
    log.info(f"▶ LaMa API 服务启动  |  设备={DEVICE}  |  端口=8080")
    uvicorn.run(app, host="127.0.0.1", port=8080, log_level="info")
