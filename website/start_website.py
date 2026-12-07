"""为 Windows 启动入口准备依赖并启动本地工作台。"""

import argparse
from http.client import HTTPException
import json
from pathlib import Path
import shutil
import socket
import subprocess
import sys
from time import monotonic, sleep
from urllib.request import ProxyHandler, build_opener
import webbrowser


ROOT = Path(__file__).resolve().parent
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend"
PYTHON = ROOT / ".venv" / "Scripts" / "python.exe"
HOST = "127.0.0.1"
DEFAULT_PORT = 18000
EXISTING_SERVER_WAIT_SECONDS = 5
NEW_SERVER_WAIT_SECONDS = 15
SHUTDOWN_WAIT_SECONDS = 5
TITLE = "<title>ROBOCRAFT · 拼好机工作台</title>"
# 本机健康检查应直接访问回环地址，避免继承系统代理后被转发。
OPENER = build_opener(ProxyHandler({}))


def website_ready(url):
    """同时确认后端健康和首页标记，避免把占用端口的其他服务误当成工作台。"""
    try:
        with OPENER.open(f"{url}api/v1/health", timeout=1) as response:
            health = json.load(response)
            if not isinstance(health, dict) or health.get("status") != "ok":
                return False
        with OPENER.open(url, timeout=1) as response:
            return TITLE in response.read(65536).decode("utf-8")
    except (OSError, ValueError, HTTPException):
        return False


def wait_for_website(url, seconds, server=None):
    deadline = monotonic() + seconds
    while monotonic() < deadline:
        if server is not None and server.poll() is not None:
            return False
        if website_ready(url):
            return True
        sleep(0.25)
    return False


def port_in_use(port):
    try:
        with socket.create_connection((HOST, port), timeout=0.5):
            return True
    except OSError:
        return False


def prepare_backend():
    """检查实际用于启动 Uvicorn 的 Python 环境，首次执行时按需补齐依赖。"""
    if not PYTHON.is_file():
        print("正在创建网站的 Python 环境……", flush=True)
        subprocess.run([sys.executable, "-m", "venv", str(ROOT / ".venv")], check=True)
    dependencies = subprocess.run(
        [str(PYTHON), "-c", "import fastapi, numpy, uvicorn, websockets"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    if dependencies.returncode:
        print("正在安装网站后端依赖……", flush=True)
        subprocess.run(
            [str(PYTHON), "-m", "pip", "install", "-r", "requirements.txt"],
            cwd=BACKEND, check=True,
        )


def prepare_frontend():
    """复用当前工作台的静态产物，首次启动或站名更新时构建。"""
    dist = FRONTEND / "dist"
    index = dist / "index.html"
    if index.is_file() and (dist / "assets").is_dir() and TITLE in index.read_text(encoding="utf-8"):
        return
    npm = shutil.which("npm.cmd")
    if npm is None:
        raise RuntimeError("首次构建需要安装 Node.js 和 npm。")
    print("正在构建网站前端……", flush=True)
    if not (FRONTEND / "node_modules" / ".bin" / "vite.cmd").is_file():
        subprocess.run([npm, "ci"], cwd=FRONTEND, check=True)
    subprocess.run([npm, "run", "build"], cwd=FRONTEND, check=True)


def show_website(url, open_browser):
    print(f"ROBOCRAFT · 拼好机工作台 {url}", flush=True)
    if open_browser:
        webbrowser.open(url)


def stop_started_server(server):
    # 只清理本次启动的子进程。复用已有服务时不会走到这里。
    if server.poll() is not None:
        return
    server.terminate()
    try:
        server.wait(timeout=SHUTDOWN_WAIT_SECONDS)
    except subprocess.TimeoutExpired:
        server.kill()
        server.wait(timeout=SHUTDOWN_WAIT_SECONDS)


def run_server(port, url, open_browser):
    prepare_backend()
    prepare_frontend()
    server = subprocess.Popen(
        [str(PYTHON), "-m", "uvicorn", "app.main:app", "--host", HOST,
         "--port", str(port), "--no-access-log"],
        cwd=BACKEND,
    )
    try:
        if not wait_for_website(url, seconds=NEW_SERVER_WAIT_SECONDS, server=server):
            raise RuntimeError("工作台未能启动，请查看上方的服务日志。")
        show_website(url, open_browser)
        print("保持此窗口打开。按 Ctrl+C 停止网站。", flush=True)
        return server.wait()
    except KeyboardInterrupt:
        # 后端与启动器在同一终端，Ctrl+C 也会通知 Uvicorn 正常退出。
        try:
            return server.wait(timeout=SHUTDOWN_WAIT_SECONDS)
        except subprocess.TimeoutExpired:
            return 0
    finally:
        stop_started_server(server)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="local website port")
    parser.add_argument("--no-browser", action="store_true", help="start without opening a browser")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    url = f"http://{HOST}:{args.port}/"
    open_browser = not args.no_browser
    if not port_in_use(args.port):
        return run_server(args.port, url, open_browser)

    # 端口可能刚由工作台占用，先等它完成初始化。确认健康接口和首页后才打开浏览器。
    if not wait_for_website(url, seconds=EXISTING_SERVER_WAIT_SECONDS):
        raise RuntimeError(f"端口 {args.port} 已占用，未检测到可用的拼好机工作台。")
    print("网站已经启动，正在复用现有服务。", flush=True)
    show_website(url, open_browser)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"启动失败 · {error}", file=sys.stderr)
        raise SystemExit(1)
