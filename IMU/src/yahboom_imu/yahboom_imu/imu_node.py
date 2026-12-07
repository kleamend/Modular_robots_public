"""从同一个 USB 串口发布 ROS 2 观测，并供板端工作台读取最近一次采样。"""

import json
import os
import tempfile
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

import rclpy
import serial
from serial.tools import list_ports
from geometry_msgs.msg import Vector3Stamped
from rclpy.executors import ExternalShutdownException
from rclpy.node import Node
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import FluidPressure, Imu, MagneticField, Temperature
from std_msgs.msg import Float64

from .protocol import (
    BAROMETER, EULER, QUATERNION, RAW, VERSION, VERSION_REQUEST,
    FrameDecoder, motion_in_si, normalized_xyzw,
)

STREAM_TIMEOUT = 2.0
PROBE_TIMEOUT = 0.5
ATTITUDE_TIMEOUT = 0.25
SNAPSHOT_INTERVAL = 0.05
REOPEN_INTERVAL = 1.0


class YahboomImu(Node):
    def __init__(self):
        super().__init__('yahboom_imu')
        port = self.declare_parameter('port', 'auto').value
        self.configured_port = None if port in ('', 'auto') else port
        self.port = self.configured_port
        self.baudrate = self.declare_parameter('baudrate', 115200).value
        self.frame_id = self.declare_parameter('frame_id', 'imu_link').value

        self.imu_pub = self.create_publisher(Imu, 'data', qos_profile_sensor_data)
        self.euler_pub = self.create_publisher(Vector3Stamped, 'euler', qos_profile_sensor_data)
        self.mag_pub = self.create_publisher(MagneticField, 'mag', qos_profile_sensor_data)
        self.pressure_pub = self.create_publisher(FluidPressure, 'pressure', qos_profile_sensor_data)
        self.temperature_pub = self.create_publisher(Temperature, 'temperature', qos_profile_sensor_data)
        self.altitude_pub = self.create_publisher(Float64, 'relative_altitude', qos_profile_sensor_data)

        self.device = None
        self.candidates = deque()
        self.next_open = 0.0
        self.next_snapshot = 0.0
        self.snapshot_path = Path(f'/dev/shm/modular-robots-imu-{os.getuid()}.json')
        self.serial_error = None
        self.snapshot_error = None
        self.snapshot_written = False
        self.reset_stream()
        self.create_timer(0.01, self.poll)

    def reset_stream(self):
        """USB 重连后丢弃旧设备的半帧、姿态和频率统计。"""
        self.decoder = FrameDecoder()
        self.probe_reports = deque(maxlen=64)
        self.confirmed = self.configured_port is not None
        self.readings = {}
        self.raw_times = deque(maxlen=101)
        self.last_raw = 0.0
        self.version_requested = False
        self.has_magnetometer = False

    def close_serial(self):
        """释放串口并撤下本节点写出的快照，让网页及时显示设备离线。"""
        if self.device is not None:
            try:
                self.device.close()
            except OSError as error:
                self.warn_serial(error)
            self.device = None
        if self.snapshot_written:
            self.snapshot_written = False
            try:
                self.snapshot_path.unlink(missing_ok=True)
            except OSError as error:
                self.get_logger().warning(f'Cannot remove the IMU status snapshot: {error}')

    def open_serial(self, now):
        """先按枚举顺序尝试 USB 串口，再由有效帧判断哪一个是 IMU。"""
        if now < self.next_open:
            return False
        self.next_open = now + REOPEN_INTERVAL
        if self.configured_port is None:
            if not self.candidates:
                try:
                    self.candidates.extend(sorted({
                        port.device for port in list_ports.comports()
                        if port.vid is not None and port.device.startswith(('/dev/ttyUSB', '/dev/ttyACM'))
                    }))
                except OSError as error:
                    self.get_logger().debug(f'Cannot enumerate USB serial ports: {error}')
            if not self.candidates:
                return False
            self.port = self.candidates.popleft()

        try:
            # 关掉 DTR/RTS 后再打开串口，避免串口探测改变外设的控制线状态。
            device = serial.Serial(
                port=None, baudrate=self.baudrate, timeout=0, write_timeout=0.2, exclusive=True,
            )
            device.dtr = False
            device.rts = False
            device.port = self.port
            device.open()
        except OSError as error:
            self.warn_serial(error)
            return False
        self.device = device
        self.reset_stream()
        self.last_raw = now
        self.probe_deadline = now + PROBE_TIMEOUT
        return True

    def confirm_probe(self, reports, now):
        """至少收到两帧运动数据和一帧姿态，才允许向自动发现的串口写入。"""
        self.probe_reports.extend(reports)
        motion_frames = sum(report == RAW for report, _, _ in self.probe_reports)
        has_attitude = any(
            report == EULER or (report == QUATERNION and normalized_xyzw(values) is not None)
            for report, values, _ in self.probe_reports
        )
        if motion_frames < 2 or not has_attitude:
            if now >= self.probe_deadline:
                self.close_serial()
            return None

        self.confirmed = True
        self.candidates.clear()
        confirmed_reports = tuple(self.probe_reports)
        self.probe_reports.clear()
        return confirmed_reports

    def retry_serial(self, error, now):
        self.warn_serial(error)
        self.close_serial()
        self.next_open = now + REOPEN_INTERVAL

    def poll(self):
        now = time.monotonic()
        if self.device is None and not self.open_serial(now):
            return

        try:
            reports = [(report, values, now) for report, values in self.decoder.feed(self.device.read(4096))]
            if not self.confirmed:
                reports = self.confirm_probe(reports, now)
                if reports is None:
                    return

            for report, values, received in reports:
                self.handle_report(report, values, received)
            if self.raw_times and (QUATERNION in self.readings or EULER in self.readings):
                # 每次连接只查询一次固件版本。探测阶段保留的有效帧也参与首次采样。
                if not self.version_requested:
                    self.device.write(VERSION_REQUEST)
                    self.version_requested = True
                    self.serial_error = None
                    self.get_logger().info(f'Receiving Yahboom IMU reports on {self.port}')
                if now >= self.next_snapshot:
                    self.next_snapshot = now + SNAPSHOT_INTERVAL
                    if now - self.last_raw < ATTITUDE_TIMEOUT:
                        self.write_snapshot(now)
            if ((not self.version_requested and now >= self.probe_deadline)
                    or now - self.last_raw > STREAM_TIMEOUT):
                self.retry_serial('No valid IMU motion reports', now)
        except OSError as error:
            self.retry_serial(error, now)

    def warn_serial(self, error):
        message = f'{self.port}: {error}'
        if message != self.serial_error:
            self.get_logger().warning(f'{message}; retrying')
            self.serial_error = message

    def publish_stamped(self, publisher, message, stamp):
        message.header.stamp = stamp
        message.header.frame_id = self.frame_id
        publisher.publish(message)

    def handle_report(self, report, values, now):
        stamp = self.get_clock().now().to_msg()
        if report == RAW:
            self.handle_motion(values, stamp, now)
        elif report == QUATERNION:
            quaternion = normalized_xyzw(values)
            if quaternion is not None:
                self.readings[QUATERNION] = (now, quaternion)
        elif report == EULER:
            self.readings[EULER] = (now, values)
            message = Vector3Stamped()
            message.vector.x, message.vector.y, message.vector.z = values
            self.publish_stamped(self.euler_pub, message, stamp)
        elif report == BAROMETER:
            height, temperature, pressure, reference = values
            if pressure > 0:
                self.readings[BAROMETER] = (now, (height, temperature, pressure, reference))
                self.publish_stamped(self.pressure_pub, FluidPressure(fluid_pressure=pressure), stamp)
                self.publish_stamped(self.temperature_pub, Temperature(temperature=temperature), stamp)
                self.altitude_pub.publish(Float64(data=height))
        elif report == VERSION:
            self.readings[VERSION] = (now, '.'.join(map(str, values)))

    def fresh(self, report, now, age=ATTITUDE_TIMEOUT):
        """各类帧独立到达。过期的姿态或气压不应随着新运动帧继续显示。"""
        timestamp, values = self.readings.get(report, (float('-inf'), None))
        return values if now - timestamp <= age else None

    def handle_motion(self, values, stamp, now):
        self.last_raw = now
        self.raw_times.append(now)
        acceleration, angular_velocity, magnetic_field = motion_in_si(values)
        self.has_magnetometer = self.has_magnetometer or any(values[6:])
        self.readings[RAW] = (now, (acceleration, angular_velocity, magnetic_field))

        message = Imu()
        message.linear_acceleration.x, message.linear_acceleration.y, message.linear_acceleration.z = acceleration
        message.angular_velocity.x, message.angular_velocity.y, message.angular_velocity.z = angular_velocity
        quaternion = self.fresh(QUATERNION, now)
        if quaternion is None:
            # sensor_msgs/Imu 用协方差首项 -1 表示这一项观测缺失。
            message.orientation_covariance[0] = -1.0
        else:
            message.orientation.x, message.orientation.y, message.orientation.z, message.orientation.w = quaternion
        self.publish_stamped(self.imu_pub, message, stamp)

        if self.has_magnetometer:
            magnetic = MagneticField()
            magnetic.magnetic_field.x, magnetic.magnetic_field.y, magnetic.magnetic_field.z = magnetic_field
            self.publish_stamped(self.mag_pub, magnetic, stamp)

    def write_snapshot(self, now):
        """原子替换共享文件，避免网页在写入中途读到不完整的 JSON。"""
        acceleration, angular_velocity, magnetic_field = self.readings[RAW][1]
        elapsed = self.raw_times[-1] - self.raw_times[0]
        barometer = self.fresh(BAROMETER, now, STREAM_TIMEOUT)
        data = {
            'port': self.port,
            'sample_monotonic': self.last_raw,
            'sampled_at': datetime.now(timezone.utc).isoformat(),
            'frame_id': self.frame_id,
            'firmware_version': self.fresh(VERSION, now, float('inf')),
            'sample_rate_hz': round((len(self.raw_times) - 1) / elapsed, 1) if elapsed >= 0.5 else None,
            'linear_acceleration_m_s2': acceleration,
            'angular_velocity_rad_s': angular_velocity,
            'orientation_xyzw': self.fresh(QUATERNION, now),
            'euler_rad': self.fresh(EULER, now),
            'magnetic_field_t': magnetic_field if self.has_magnetometer else None,
            'barometer': dict(zip(
                ('relative_altitude_m', 'temperature_c', 'pressure_pa', 'reference_pressure_pa'), barometer,
            )) if barometer is not None else None,
        }
        temp_path = None
        try:
            with tempfile.NamedTemporaryFile(
                mode='w', encoding='utf-8', dir=self.snapshot_path.parent, delete=False,
            ) as stream:
                temp_path = Path(stream.name)
                json.dump(data, stream, allow_nan=False)
            temp_path.replace(self.snapshot_path)
            self.snapshot_written = True
            self.snapshot_error = None
        except OSError as error:
            if str(error) != self.snapshot_error:
                self.get_logger().warning(f'Cannot write the IMU status snapshot: {error}')
                self.snapshot_error = str(error)
        finally:
            if temp_path is not None:
                temp_path.unlink(missing_ok=True)


def main():
    rclpy.init()
    node = None
    try:
        node = YahboomImu()
        rclpy.spin(node)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass
    finally:
        if node is not None:
            node.close_serial()
            node.destroy_node()
        rclpy.try_shutdown()
