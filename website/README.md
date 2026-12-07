# 拼好机公开工作台

前端使用 React、TypeScript 和 Three.js。后端使用 FastAPI 和 SQLite。首页按通用几何生成模块，工程、关节目标、录制和作业均在本机模拟环境中运行。板端 USB 摄像头与 IMU 代码可以独立通过 ROS 2 使用。

## Windows 快速启动

从仓库根目录执行，默认工作台地址为 [127.0.0.1:18000](http://127.0.0.1:18000/)。

```powershell
.\website\start.cmd
```

## 手动构建和运行

需要 Python 3.10+，Node.js 20.19+ 或 22.12+，以及 npm。先创建并激活 Python 虚拟环境，然后从仓库根目录执行。

```sh
python -m pip install -r website/backend/requirements.txt
npm --prefix website/frontend ci
npm --prefix website/frontend run build
cd website/backend
python -m uvicorn app.main:app --host 127.0.0.1 --port 18000
```

本地数据默认写入 `website/runtime/`。使用 `ROBOT_DATA_DIR` 可以指定独立的运行目录。开发时也可从 `website/frontend/` 运行 `npm run dev`，并保持后端监听 18000。

## 验证

健康接口是 `/api/v1/health`，公开版返回 `simulated`。正在运行的 API 契约位于 `/api/openapi.json`。前端的类型文件保留了完整工作台的界面契约，实际开放的接口以运行时契约为准。

后端测试使用 FastAPI TestClient。安装 `httpx2` 后，在 `website/backend/` 运行 `python -m unittest discover -s tests`。

[USB 摄像头](../camara/README.md) · [IMU](../IMU/README.md)
