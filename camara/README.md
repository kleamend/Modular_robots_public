# USB 摄像头 ROS 2 节点

适用于 Linux 上的 UVC 摄像头。节点发布彩色图像、压缩图像与相机信息。公开工作台的预览使用模拟设备，摄像头节点独立运行。

在已安装 ROS 2 Humble、`colcon`、`python3-opencv` 和 `python3-yaml` 的系统上，从本目录运行以下命令。`v4l2-utils` 可用于选定设备和配置 V4L2 控件。

```bash
source /opt/ros/humble/setup.bash
colcon build --symlink-install --base-paths src
source install/setup.bash
ros2 launch ./manual_test/manual_test.launch.py
```

默认自动选择唯一的图像采集设备。多路设备可传 `device:=/dev/videoN` 或配置实际设备的 USB VID/PID。默认命名空间发布 `/camera/image_raw`、`/camera/image_raw/compressed` 和 `/camera/camera_info`。

[用户服务示例](deploy/modular-robots-module-camera.service) 使用当前用户的主目录。部署时按实际仓库位置和工作区环境配置。
