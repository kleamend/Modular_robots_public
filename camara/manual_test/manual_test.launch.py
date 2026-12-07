"""从摄像头工作区启动实际 USB 取流节点。"""

from pathlib import Path

from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node


def generate_launch_description():
    default_params_file = Path(__file__).resolve().parents[1] / "config" / "camera_params.yaml"
    # 两种相机共用节点实现。角色、USB 标识和采集规格来自 YAML，手动调试时可另行覆盖设备路径。
    camera_params = LaunchConfiguration("params_file")
    capture_device = LaunchConfiguration("device")
    return LaunchDescription([
        DeclareLaunchArgument(
            "device", default_value="auto",
            description="默认自动识别 USB 摄像头，也可指定实际 V4L2 采集路径",
        ),
        DeclareLaunchArgument("params_file", default_value=str(default_params_file)),
        DeclareLaunchArgument("namespace", default_value="camera"),
        Node(
            package="modular_usb_camera",
            executable="usb_camera_node",
            name="usb_camera",
            namespace=LaunchConfiguration("namespace"),
            parameters=[camera_params, {"device": capture_device}],
            output="screen",
        ),
    ])
