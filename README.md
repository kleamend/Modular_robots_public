# 拼好机 · Modular Robots

拼好机是一套可手动重组的模块化机器人原型。执行模块、连接模块、惯性传感器模块和摄像头模块使用统一接口，可拼成不同构型。项目工作台把浏览器试拼、实物构型核对、数字孪生与实机联调放到同一个流程中。

Modular Robots is a reconfigurable robotics prototype that connects manual assembly, vision-assisted modeling, and hardware control.

![拼好机项目工作台首页](website/reference_pictures/00-home.png)

上图是项目原型的工作台首页。公开工作台沿用同一套界面和拼装交互，以通用几何和模拟遥测展示功能。

## 当前公开内容

| 目录 | 内容 |
| --- | --- |
| [工作台网站](website/README.md) | React / Three.js 前端和 FastAPI 后端。可自由拼装、创建工程、控制模拟关节、录制回放和体验模拟作业。 |
| [USB 摄像头节点](camara/README.md) | ROS 2 取流、自动发现与相机信息发布，附板端启动配置。 |
| [IMU 节点](IMU/README.md) | ROS 2 串口采样与姿态、加速度、角速度发布，附板端启动配置。 |

网站默认在本机运行。USB 摄像头和 IMU 在板端可独立采集。真实 CAD、训练数据、模型权重以及实机运控由项目团队单独维护。公开网页中的构型识别与 STEP／URDF 导出页面提供流程说明。

## 运行网站

在 Windows 上安装 Python、Node.js 和 npm 后，从仓库根目录运行 `.\website\start.cmd`，打开 [本机工作台](http://127.0.0.1:18000/)。 [手动运行、构建与测试](website/README.md)

## 交流

欢迎在 [GitHub Issues](https://github.com/kleamend/Modular_robots_public/issues) 分享构型想法或提出演示改进建议。
