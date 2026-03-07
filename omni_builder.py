import os
import sys
import platform
import urllib.request
import tarfile
import zipfile
import subprocess
import shutil
import re

PYTHON_VERSION = "3.10.13"
PBS_RELEASE = "20240224"

WIN_URL = f"https://github.com/indygreg/python-build-standalone/releases/download/{PBS_RELEASE}/cpython-{PYTHON_VERSION}+{PBS_RELEASE}-x86_64-pc-windows-msvc-shared-install_only.tar.gz"
MAC_ARM_URL = f"https://github.com/indygreg/python-build-standalone/releases/download/{PBS_RELEASE}/cpython-{PYTHON_VERSION}+{PBS_RELEASE}-aarch64-apple-darwin-install_only.tar.gz"
MAC_X86_URL = f"https://github.com/indygreg/python-build-standalone/releases/download/{PBS_RELEASE}/cpython-{PYTHON_VERSION}+{PBS_RELEASE}-x86_64-apple-darwin-install_only.tar.gz"

TORCH_REQUIREMENTS = ["torch==2.2.2 torchvision==0.17.2"]
GENERAL_REQUIREMENTS = [
    "iopaint",
    "fastapi",
    "uvicorn",
    "pillow",
    "numpy",
    "pytorch-lightning",
    "opencv-python-headless",
    "python-multipart",
    "huggingface_hub",
    "kornia",
    "omegaconf",
    "timm"
]

def remove_python_comments(code):
    code = re.sub(r'^\s*#.*$', '', code, flags=re.MULTILINE)
    code = re.sub(r'"""[\s\S]*?"""', '""', code)
    return "\n".join([line for line in code.split('\n') if line.strip()])

def remove_js_comments(code):
    code = re.sub(r'/\*[\s\S]*?\*/', '', code)
    code = re.sub(r'^\s*//.*$', '', code, flags=re.MULTILINE)
    return "\n".join([line for line in code.split('\n') if line.strip()])

def sanitize_content(code):
    code = code.replace("XAIOxiao-guaisou", "PrivateDev")
    code = code.replace("github.com/XAIOxiao-guaisou/Geminichajian", "")
    return code

def download_file(url, target_path):
    print(f"[-] 下载: {url} -> {target_path}")
    urllib.request.urlretrieve(url, target_path)

def extract_tar(archive_path, extract_dir):
    print(f"[-] 解压: {archive_path} -> {extract_dir}")
    with tarfile.open(archive_path, "r:gz") as tar:
        tar.extractall(path=extract_dir)

def create_zip(source_dir, output_filename):
    print(f"[-] 封包: {output_filename} ...")
    with zipfile.ZipFile(output_filename, 'w', zipfile.ZIP_DEFLATED) as zipf:
        for root, dirs, files in os.walk(source_dir):
            for file in files:
                file_path = os.path.join(root, file)
                arcname = os.path.relpath(file_path, source_dir)
                zipf.write(file_path, arcname)

def build_unified_package():
    system = platform.system().lower()
    machine = platform.machine().lower()

    if system == "windows":
        py_url = WIN_URL
        archive_name = "python_win.tar.gz"
        python_exe = os.path.join("python", "python.exe")
    elif system == "darwin":
        if machine in ["arm64", "aarch64"]:
            py_url = MAC_ARM_URL
        else:
            py_url = MAC_X86_URL
        archive_name = "python_mac.tar.gz"
        python_exe = os.path.join("python", "bin", "python3")
    else:
        print("不支持的操作系统！仅支持 Windows 和 macOS。")
        sys.exit(1)

    build_dir = "build_offline"
    if os.path.exists(build_dir):
        shutil.rmtree(build_dir)
    os.makedirs(build_dir, exist_ok=True)
    
    # 构建总目录
    release_dir = os.path.join(build_dir, "Gemini_Extension_v2.0_Offline")
    frontend_dir = os.path.join(release_dir, "1_Chrome_Extension_Plugin")
    backend_dir = os.path.join(release_dir, "2_Python_AI_Backend")
    
    os.makedirs(frontend_dir, exist_ok=True)
    os.makedirs(backend_dir, exist_ok=True)

    print("\n>>> 开始第一步：前端插件脱敏加密 <<<")
    js_files = ["content.js", "background.js", "inject.js", "options.js"]
    html_files = ["options.html"]
    other_files = ["manifest.json"]
    for f in js_files:
        if os.path.exists(f):
            with open(f, 'r', encoding='utf-8') as file:
                code = file.read()
            clean_code = sanitize_content(remove_js_comments(code))
            with open(os.path.join(frontend_dir, f), 'w', encoding='utf-8') as file:
                file.write(clean_code)
    for f in html_files + other_files:
        if os.path.exists(f):
            with open(f, 'r', encoding='utf-8') as file:
                code = file.read()
            with open(os.path.join(frontend_dir, f), 'w', encoding='utf-8') as file:
                file.write(sanitize_content(code))
    if os.path.exists("icons"):
        shutil.copytree("icons", os.path.join(frontend_dir, "icons"))

    print("\n>>> 开始第二步：后端服务脱敏与编译 <<<")
    # 后端脚本脱敏并移入
    with open("lama_server.py", 'r', encoding='utf-8') as f:
        clean_server = sanitize_content(remove_python_comments(f.read()))
    with open(os.path.join(backend_dir, "lama_server.py"), 'w', encoding='utf-8') as f:
        f.write(clean_server)
        
    if system == "windows":
        with open(os.path.join(backend_dir, "启动AI服务.bat"), "w", encoding="utf-8") as f:
            f.write("@echo off\n")
            f.write("chcp 65001 >nul\n")
            f.write("title Gemini AI Server - Portable CPU Version\n")
            f.write("echo 正在启动完全离线的 Gemini AI 服务...\n")
            f.write(".\\python\\python.exe lama_server.py\n")
            f.write("pause\n")
                
    # macOS/Linux 追加 shell script
    if system != "windows":
        run_sh = os.path.join(backend_dir, "run_ai_macos_linux.sh")
        with open(run_sh, "w", encoding="utf-8") as f:
            f.write("#!/bin/bash\ncd \"$(dirname \"$0\")\"\necho '正在启动离线 Gemini AI 服务...'\n./python/bin/python3 lama_server.py\n")
        os.chmod(run_sh, 0o755)

    print("\n>>> 开始第三步：下载纯净隔离运行期 (Portable Python) <<<")
    archive_path = os.path.join(build_dir, archive_name)
    download_file(py_url, archive_path)
    extract_tar(archive_path, backend_dir)
    
    abs_python_exe = os.path.abspath(os.path.join(backend_dir, python_exe))

    print("\n>>> 开始第四步：修正环境安全挂载点 <<<")
    try:
        subprocess.check_call([abs_python_exe, "-m", "ensurepip", "--upgrade", "--default-pip"])
    except subprocess.CalledProcessError:
        pass

    if system == "windows":
        pth_file = os.path.join(backend_dir, "python", "python310._pth")
        if os.path.exists(pth_file):
            with open(pth_file, 'r') as f:
                lines = f.readlines()
            with open(pth_file, 'w') as f:
                for line in lines:
                    f.write("import site\n" if line.strip() == "#import site" else line)

    print("\n>>> 开始第五步：静态加载所有离线依赖库 <<<")
    subprocess.check_call([
        abs_python_exe, "-m", "pip", "install", "--no-cache-dir", "--no-warn-script-location",
        "--index-url", "https://download.pytorch.org/whl/cpu"
    ] + TORCH_REQUIREMENTS[0].split())
    
    subprocess.check_call([abs_python_exe, "-m", "pip", "install", "--no-cache-dir", "--no-warn-script-location"] + GENERAL_REQUIREMENTS)

    print("[-] 清理 PIP 缓存以极限缩减体积...")
    if system == "windows":
        pip_cache = os.path.join(backend_dir, "python", "Lib", "site-packages", "pip", "_internal", "cache")
        if os.path.exists(pip_cache): shutil.rmtree(pip_cache, ignore_errors=True)

    print("\n>>> 开始第六步：触发运行，强制获取大模型及架构至独立包内 <<<")
    download_script = os.path.join(backend_dir, "pre_download_models.py")
    with open(download_script, "w", encoding="utf-8") as f:
        f.write("import lama_server\n")
        f.write("import traceback\n")
        f.write("try:\n")
        f.write("    print('>>> [脱网模拟] 安装大模型到独立环境...')\n")
        f.write("    lama_server.DEVICE = 'cpu'\n")
        f.write("    lama_server._load_lama()\n")
        f.write("    print('✅ 大模型拉取完成并落库。')\n")
        f.write("except Exception as e:\n")
        f.write("    traceback.print_exc()\n")
        
    subprocess.check_call([abs_python_exe, "pre_download_models.py"], cwd=backend_dir)
    os.remove(download_script)
    
    print("\n>>> 开始最后一步：压缩终极交付版本 <<<")
    zip_path = "Gemini_Extension_v2.0.zip"
    if os.path.exists(zip_path):
        os.remove(zip_path)
    # 不打包根目录自己进去，而是打包它的内部，所以压缩源是 build_dir 的儿子目录
    create_zip(release_dir, zip_path)
    
    print(f"\n🎉 [成功] 一键极客防抄袭脱机全量总包构建完毕: {zip_path}")
    print("您可以直接发送此 zip。小白解压后可找到前端 Chrome 拓展目录和直跑的后端隔离控制台！")

if __name__ == "__main__":
    if not os.path.exists("lama_server.py"):
        print("错误：只能在包含 lama_server.py 的项目根目录下运行此构建工具！")
        sys.exit(1)
    build_unified_package()
