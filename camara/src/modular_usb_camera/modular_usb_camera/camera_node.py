"""从 UVC 相机取流，将同一帧送给 ROS 2 订阅者和板端工作台。"""

import json
import math
import os
import re
import subprocess
import tempfile
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

import cv2
import rclpy
import yaml
from rcl_interfaces.msg import ParameterDescriptor
from rclpy.executors import ExternalShutdownException
from rclpy.node import Node
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import CameraInfo, CompressedImage, Image
from std_msgs.msg import Header

from .discovery import discover_camera

REOPEN_INTERVAL_S = 1.0
CAPTURE_FPS_TOLERANCE = 0.25


def camera_info(width, height, calibration_file):
    """加载与请求分辨率一致的 ROS 相机标定。空路径表示未标定。"""
    info = CameraInfo(width=width, height=height)
    if not calibration_file:
        return info
    with Path(calibration_file).open(encoding="utf-8") as stream:
        calibration = yaml.safe_load(stream)
    if (calibration["image_width"], calibration["image_height"]) != (width, height):
        raise ValueError("Camera calibration dimensions do not match the requested capture mode")
    info.distortion_model = calibration["distortion_model"]
    for field, key, length in (
        ("k", "camera_matrix", 9), ("r", "rectification_matrix", 9),
        ("p", "projection_matrix", 12), ("d", "distortion_coefficients", None),
    ):
        data = [float(v) for v in calibration[key]["data"]]
        if (length is not None and len(data) != length) or not all(map(math.isfinite, data)):
            raise ValueError(f"Invalid {key} in camera calibration")
        setattr(info, field, data)
    return info


class UsbCamera(Node):
    def __init__(self):
        super().__init__("usb_camera")
        descriptor = ParameterDescriptor(read_only=True)
        params = {
            name: self.declare_parameter(name, default, descriptor).value
            for name, default in {
                "device": "auto", "usb_vendor_id": "038f", "usb_product_id": "6001",
                "frame_id": "camera_optical_frame", "width": 640, "height": 480,
                "fps": 30.0, "pixel_format": "MJPG", "preview_fps": 10.0, "jpeg_quality": 80,
                "calibration_file": "", "controls": "", "role": "module",
            }.items()
        }
        self.device = params["device"]
        self.vendor_id = params["usb_vendor_id"].lower()
        self.product_id = params["usb_product_id"].lower()
        self.frame_id = params["frame_id"]
        self.width, self.height = params["width"], params["height"]
        self.fps, self.preview_fps = params["fps"], params["preview_fps"]
        self.pixel_format = params["pixel_format"].upper()
        self.jpeg_quality = params["jpeg_quality"]
        self.controls = params["controls"]
        role = params["role"]
        if role not in ("module", "configuration"):
            raise ValueError("Camera role must be module or configuration")
        if (self.device != "auto" and not self.device.startswith("/dev/")) or not self.frame_id:
            raise ValueError("Set device to auto or a V4L2 path under /dev and supply a camera frame ID")
        if (self.vendor_id or self.product_id) and not all(
                re.fullmatch("[0-9a-f]{4}", value) for value in (self.vendor_id, self.product_id)):
            raise ValueError("USB vendor and product IDs must both be four hex digits or both be empty")
        if self.width < 1 or self.height < 1 or not 0 < self.preview_fps <= self.fps <= 120:
            raise ValueError("Set positive frame dimensions and 0 < preview_fps <= fps <= 120")
        if self.pixel_format not in ("MJPG", "YUYV") or not 1 <= self.jpeg_quality <= 100:
            raise ValueError("Choose MJPG or YUYV and jpeg_quality from 1 to 100")
        if self.controls and not re.fullmatch(r"[a-z0-9_]+=-?\d+(,[a-z0-9_]+=-?\d+)*", self.controls):
            raise ValueError("Provide controls as comma-separated V4L2 name=integer pairs")
        self.info = camera_info(self.width, self.height, params["calibration_file"])
        self.raw_pub = self.create_publisher(Image, "image_raw", qos_profile_sensor_data)
        self.jpeg_pub = self.create_publisher(CompressedImage, "image_raw/compressed", qos_profile_sensor_data)
        self.info_pub = self.create_publisher(CameraInfo, "camera_info", qos_profile_sensor_data)
        preview_name = "camera" if role == "module" else "configuration-camera"
        self.snapshot = Path(f"/dev/shm/modular-robots-{preview_name}-{os.getuid()}.frame")
        self.jpeg_format = "jpeg" if role == "configuration" else "bgr8; jpeg compressed bgr8"
        self.capture = None
        self.frame_times = deque(maxlen=31)
        self.next_open = 0.0
        self.next_preview = 0.0
        self.capture_error = None
        self.preview_error = None
        self.create_timer(1 / self.fps, self.capture_frame)

    def configure_capture(self, capture, device):
        """向 V4L2 请求采集参数，并读回实际协商结果。"""
        if not capture.isOpened():
            raise OSError(f"Cannot open camera {device}")

        # 先选像素格式再设置尺寸和帧率。驱动可能为不同格式提供不同的模式。
        for key, value in (
            (cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*self.pixel_format)),
            (cv2.CAP_PROP_FRAME_WIDTH, self.width),
            (cv2.CAP_PROP_FRAME_HEIGHT, self.height),
            (cv2.CAP_PROP_FPS, self.fps),
            (cv2.CAP_PROP_BUFFERSIZE, 1),
        ):
            capture.set(key, value)

        width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
        fps = capture.get(cv2.CAP_PROP_FPS)
        fourcc = int(capture.get(cv2.CAP_PROP_FOURCC)).to_bytes(4, "little").decode("ascii", errors="replace")
        if ((width, height, fourcc) != (self.width, self.height, self.pixel_format)
                or not math.isclose(fps, self.fps, abs_tol=CAPTURE_FPS_TOLERANCE)):
            raise OSError(f"Requested mode was not negotiated; device selected {(width, height, fps, fourcc)}")

        if self.controls:
            result = subprocess.run(
                ["v4l2-ctl", "--device", str(device), "--set-ctrl", self.controls],
                capture_output=True, text=True, timeout=2,
            )
            if result.returncode:
                raise OSError(result.stderr.strip() or "V4L2 rejected the requested camera controls")

    def open_camera(self):
        """完成模式校验后才交给采集循环；任一步失败都释放本次句柄。"""
        device = discover_camera(self.vendor_id, self.product_id) if self.device == "auto" else Path(self.device)
        resolved_device = device.resolve(strict=True)
        if not resolved_device.is_char_device():
            raise OSError(f"Camera device is unavailable: {device}")
        capture = cv2.VideoCapture(str(device), cv2.CAP_V4L2)
        try:
            self.configure_capture(capture, device)
            # 取流模式协商期间也可能换口。稳定链接必须仍指向本次打开的设备节点。
            if device.resolve(strict=True) != resolved_device:
                raise OSError(f"Camera device changed during setup: {device}")
        except Exception:
            capture.release()
            raise
        self.capture = capture
        self.capture_device = device
        self.resolved_device = str(resolved_device)
        self.frame_times.clear()
        self.next_preview = 0.0

    def close_camera(self):
        if self.capture is not None:
            self.capture.release()
            self.capture = None
            try:
                self.snapshot.unlink(missing_ok=True)
            except OSError as exc:
                self.get_logger().warning(f"Cannot clear the camera preview: {exc}")

    def capture_frame(self):
        now = time.monotonic()
        try:
            if self.capture is None:
                if now < self.next_open:
                    return
                self.next_open = now + REOPEN_INTERVAL_S
                self.open_camera()
            if (not self.capture_device.is_char_device()
                    or str(self.capture_device.resolve(strict=True)) != self.resolved_device):
                raise OSError(f"Camera disconnected: {self.capture_device}")
            ok, frame = self.capture.read()
            if not ok or frame is None or frame.shape != (self.height, self.width, 3):
                raise OSError(f"Camera {self.capture_device} did not return a BGR frame of the configured size")
        except (OSError, cv2.error, subprocess.TimeoutExpired) as exc:
            self.close_camera()
            if str(exc) != self.capture_error:
                self.capture_error = str(exc)
                self.get_logger().warning(self.capture_error)
            return

        now = time.monotonic()
        if not self.frame_times:
            self.get_logger().info(
                f"Capturing {self.capture_device} ({self.resolved_device}) at {self.width}x{self.height} {self.pixel_format}"
            )
        self.capture_error = None
        self.frame_times.append(now)
        header = Header(stamp=self.get_clock().now().to_msg(), frame_id=self.frame_id)
        if self.raw_pub.get_subscription_count():
            raw = Image(header=header, height=self.height, width=self.width, encoding="bgr8", step=self.width * 3)
            raw.data.frombytes(frame.tobytes())
            self.raw_pub.publish(raw)
        if self.info_pub.get_subscription_count():
            self.info.header = header
            self.info_pub.publish(self.info)
        # 仅在有压缩图订阅者或网页预览到达更新时刻时编码，避免为未消费的帧耗费 CPU。
        preview_due = now >= self.next_preview
        jpeg_subscribed = self.jpeg_pub.get_subscription_count() > 0
        if not preview_due and not jpeg_subscribed:
            return
        ok, jpeg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, self.jpeg_quality])
        if not ok:
            return
        payload = jpeg.tobytes()
        if jpeg_subscribed:
            compressed = CompressedImage(header=header, format=self.jpeg_format)
            compressed.data.frombytes(payload)
            self.jpeg_pub.publish(compressed)
        if preview_due:
            self.next_preview = max(self.next_preview + 1 / self.preview_fps, now)
            if self.next_preview <= now:
                self.next_preview = now + 1 / self.preview_fps
            self.write_snapshot(now, payload)

    def write_snapshot(self, now, jpeg):
        """把帧元数据和 JPEG 一起原子替换，供预览与构型推理读取同源画面。"""
        elapsed = self.frame_times[-1] - self.frame_times[0]
        metadata = {
            "path": self.resolved_device,
            "device": str(self.capture_device),
            "width": self.width,
            "height": self.height,
            "pixel_format": self.pixel_format,
            "fps": round((len(self.frame_times) - 1) / elapsed, 1) if elapsed >= 0.4 else None,
            "sample_monotonic": now,
            "sampled_at": datetime.now(timezone.utc).isoformat(),
            "calibrated": bool(self.info.k[0] > 0),
        }
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(dir=self.snapshot.parent, delete=False) as stream:
                temporary = Path(stream.name)
                stream.write(json.dumps(metadata, allow_nan=False).encode() + b"\n")
                stream.write(jpeg)
            temporary.replace(self.snapshot)
            self.preview_error = None
        except OSError as exc:
            if str(exc) != self.preview_error:
                self.preview_error = str(exc)
                self.get_logger().warning(f"Cannot publish the workbench preview: {exc}")
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)


def main():
    rclpy.init()
    camera = None
    try:
        camera = UsbCamera()
        rclpy.spin(camera)
    except (ExternalShutdownException, KeyboardInterrupt):
        pass
    finally:
        if camera is not None:
            camera.close_camera()
            camera.destroy_node()
        rclpy.try_shutdown()
