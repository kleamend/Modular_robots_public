# 亚博 IMU ROS 2 节点

适用于通过 USB 串口连接的亚博 IMU。节点发布加速度、角速度和姿态；设备支持时也发布磁场、气压和温度。串口需允许运行用户读写。

在已安装 ROS 2 Humble、`colcon` 和 `python3-serial` 的板端，从本目录运行。

```bash
source /opt/ros/humble/setup.bash
colcon build --symlink-install --base-paths src
source install/setup.bash
ros2 launch ./manual_test/manual_test.launch.py
```

查询板端实时数据可运行 `ros2 topic echo /imu/data --once`。使用多路串口时可为启动命令传入实际设备路径，例如 `port:=/dev/ttyUSB0`。

[用户服务示例](systemd/yahboom-imu.service) 使用当前用户的主目录。部署时按实际仓库位置与串口权限配置。
