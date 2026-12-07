"""从工作区直接启动 IMU，供板端验证和工作台读取。"""

from pathlib import Path

from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node


def generate_launch_description():
    default_params_file = Path(__file__).resolve().parents[1] / 'config' / 'imu_params.yaml'
    # YAML 为设备协议与坐标系。启动参数单独覆盖串口，便于板端换口排查时复用同一套配置。
    imu_params = LaunchConfiguration('params_file')
    serial_port = LaunchConfiguration('port')
    return LaunchDescription([
        DeclareLaunchArgument('port', default_value='auto', description='自动识别，或指定 IMU 设备路径'),
        DeclareLaunchArgument('params_file', default_value=str(default_params_file)),
        DeclareLaunchArgument('namespace', default_value='imu'),
        Node(
            package='yahboom_imu',
            executable='yahboom_imu_node',
            name='yahboom_imu',
            namespace=LaunchConfiguration('namespace'),
            parameters=[imu_params, {'port': serial_port}],
            output='screen',
        ),
    ])
