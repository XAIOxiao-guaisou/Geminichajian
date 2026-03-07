import os
import sys
import platform
import urllib.request
import tarfile
import zipfile
import subprocess
import shutil

PYTHON_VERSION = "3.10.13"
PBS_RELEASE = "20240224"

WIN_URL = f"https://github.com/indygreg/python-build-standalone/releases/download/{PBS_RELEASE}/cpython-{PYTHON_VERSION}+{PBS_RELEASE}-x86_64-pc-windows-msvc-shared-install_only.tar.gz"
MAC_ARM_URL = f"https://github.com/indygreg/python-build-standalone/releases/download/{PBS_RELEASE}/cpython-{PYTHON_VERSION}+{PBS_RELEASE}-aarch64-apple-darwin-install_only.tar.gz"
MAC_X86_URL = f"https://github.com/indygreg/python-build-standalone/releases/download/{PBS_RELEASE}/cpython-{PYTHON_VERSION}+{PBS_RELEASE}-x86_64-apple-darwin-install_only.tar.gz"

REQUIREMENTS = [
    "torch==2.2.2 torchvision==0.17.2",  # Will use specific extra-index-url for CPU
    "iopaint",
    "fastapi",
    "uvicorn",
    "pillow",
    "numpy",
    "pytorch_lightning",
    "opencv-python-headless",
    "python-multipart",
    "huggingface_hub"
]

def download_file(url, target_path):
    print(f"[ 下载 ] {url} -> {target_path}")
    urllib.request.urlretrieve(url, target_path)

def extract_tar(archive_path, extract_dir):
    print(f"[ 解压 ] {archive_path} -> {extract_dir}")
    with tarfile.open(archive_path, "r:gz") as tar:
        tar.extractall(path=extract_dir)

def create_zip(source_dir, output_filename):
    print(f"[ 封包 ] 正在创建压缩包 {output_filename} ...")
    with zipfile.ZipFile(output_filename, 'w', zipfile.ZIP_DEFLATED) as zipf:
        for root, dirs, files in os.walk(source_dir):
            for file in files:
                file_path = os.path.join(root, file)
                arcname = os.path.relpath(file_path, source_dir)
                zipf.write(file_path, arcname)

def build_for_current_platform():
    system = platform.system().lower()
    machine = platform.machine().lower()

    if system == "windows":
        py_url = WIN_URL
        archive_name = "python_win.tar.gz"
        bundle_name = "GeminiAI-Windows-CPU-Offline"
        python_exe = os.path.join("python", "python.exe")
    elif system == "darwin":
        if machine in ["arm64", "aarch64"]:
            py_url = MAC_ARM_URL
        else:
            py_url = MAC_X86_URL
        archive_name = "python_mac.tar.gz"
        bundle_name = "GeminiAI-macOS-CPU-Offline"
        python_exe = os.path.join("python", "bin", "python3")
    else:
        print("不支持的操作系统！仅支持 Windows 和 macOS。")
        sys.exit(1)

    build_dir = "build_offline"
    if os.path.exists(build_dir):
        shutil.rmtree(build_dir)
    os.makedirs(build_dir, exist_ok=True)

    archive_path = os.path.join(build_dir, archive_name)
    
    # 1. 下载便携式 Python
    download_file(py_url, archive_path)
    
    bundle_path = os.path.join(build_dir, bundle_name)
    os.makedirs(bundle_path, exist_ok=True)
    
    # 2. 解压 Python
    extract_tar(archive_path, bundle_path)
    # python-build-standalone 解压后是 'python' 文件夹，我们将其保留在包裹根目录
    
    abs_python_exe = os.path.abspath(os.path.join(bundle_path, python_exe))

    # 3. 确保 pip 就绪并修正环境设定
    print("[ 环境 ] 激活预置包管理器...")
    try:
        subprocess.check_call([abs_python_exe, "-m", "ensurepip", "--upgrade", "--default-pip"])
    except subprocess.CalledProcessError:
        print("[ 提示 ] ensurepip 触发已忽略...")

    # 如果是 Windows，需要修改 python._pth 来允许 site-packages
    if system == "windows":
        pth_file = os.path.join(bundle_path, "python", "python310._pth")
        if os.path.exists(pth_file):
            with open(pth_file, 'r') as f:
                lines = f.readlines()
            with open(pth_file, 'w') as f:
                for line in lines:
                    if line.strip() == "#import site":
                        f.write("import site\n")
                    else:
                        f.write(line)

    # 4. 安装依赖
    print("[ 依赖 ] 正在注入离线 Python 依赖 (CPU 版本)...")
    # 安装 PyTorch CPU
    subprocess.check_call([
        abs_python_exe, "-m", "pip", "install", "--no-cache-dir",
        "torch==2.2.2", "torchvision==0.17.2", 
        "--index-url", "https://download.pytorch.org/whl/cpu"
    ])
    
    # 安装其他依赖
    other_reqs = [r for r in REQUIREMENTS if "torch" not in r]
    subprocess.check_call([abs_python_exe, "-m", "pip", "install", "--no-cache-dir"] + other_reqs)

    # 清理非必要的临时文件
    print("[ 清理 ] 移除构建期无用文件缩减体积...")
    if system == "windows":
        pip_cache = os.path.join(bundle_path, "python", "Lib", "site-packages", "pip", "_internal", "cache")
        if os.path.exists(pip_cache): shutil.rmtree(pip_cache, ignore_errors=True)


    # 5. 组装项目文件
    print("[ 组装 ] 正在拷贝核心路由和启动器...")
    shutil.copy("lama_server.py", bundle_path)
    
    # 5.1 提前下载并在包内锁定所有大模型和框架源码
    print("[ 模型 ] 触发包内模型缓存构建，正在拉取 big-lama 权重与网络架构库...")
    download_script = os.path.join(bundle_path, "pre_download_models.py")
    with open(download_script, "w", encoding="utf-8") as f:
        f.write("import lama_server\n")
        f.write("import traceback\n")
        f.write("try:\n")
        f.write("    print('>>> 开始在当前独立环境中下载并植入模型...')\n")
        f.write("    lama_server.DEVICE = 'cpu'\n")
        f.write("    lama_server._load_lama()\n")
        f.write("    print('✅ 模型已物理锁定在打包环境内')\n")
        f.write("except Exception as e:\n")
        f.write("    print(f'模型内嵌化遭遇错误: {e}')\n")
        f.write("    traceback.print_exc()\n")
        
    subprocess.check_call([abs_python_exe, "pre_download_models.py"], cwd=bundle_path)
    os.remove(download_script)
    
    # 创建各个平台的一键运行脚本
    if system == "windows":
        with open(os.path.join(bundle_path, "启动AI服务.bat"), "w", encoding="utf-8") as f:
            f.write("@echo off\n")
            f.write("chcp 65001 >nul\n")
            f.write("title Gemini AI Server - Portable CPU Version\n")
            f.write("echo 正在启动完全离线的 Gemini AI 服务...\n")
            f.write(f".\\python\\python.exe lama_server.py\n")
            f.write("pause\n")
    else:
        run_sh = os.path.join(bundle_path, "启动AI服务.command")
        with open(run_sh, "w", encoding="utf-8") as f:
            f.write("#!/bin/bash\n")
            f.write("cd \"$(dirname \"$0\")\"\n")
            f.write("echo '正在启动完全离线的 Gemini AI 服务...'\n")
            f.write("./python/bin/python3 lama_server.py\n")
        os.chmod(run_sh, 0o755)

    # 6. 打包 ZIP
    zip_path = f"{bundle_name}.zip"
    create_zip(bundle_path, zip_path)
    print(f"\n[ 成功 ] 离线构建完成！输出文件: {zip_path}")
    print(f"您可以直接将 {zip_path} 发送给用户，用户解压后双击即可运行，无需网络和预装 Python！")

if __name__ == "__main__":
    if not os.path.exists("lama_server.py"):
        print("错误：只能在包含 lama_server.py 的项目根目录下运行此构建工具！")
        sys.exit(1)
        
    build_for_current_platform()
