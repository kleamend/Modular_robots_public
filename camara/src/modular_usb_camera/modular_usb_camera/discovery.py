"""通过 USB 身份查找支持采集图像的 UVC 节点，允许相机换口后重新识别。"""

import fcntl
import os
import struct
from pathlib import Path

VIDEO_CLASS = Path("/sys/class/video4linux")
DEVICE_ROOT = Path("/dev")

# 按 Linux V4L2 接口读取设备能力。这一步不会启动取流。
CAPABILITY = struct.Struct("=16s32s32sIII12x")
QUERYCAP = (2 << 30) | (CAPABILITY.size << 16) | (ord("V") << 8)
DEVICE_CAPS = 0x80000000
VIDEO_CAPTURE = 0x00000001 | 0x00001000


def has_video_capture(path):
    """一台 UVC 相机可能同时提供图像和元数据节点，只接受支持采集图像的节点。"""
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
    try:
        raw = fcntl.ioctl(fd, QUERYCAP, bytes(CAPABILITY.size))
    finally:
        os.close(fd)
    _, _, _, _, capabilities, device_caps = CAPABILITY.unpack(raw)
    node_caps = device_caps if capabilities & DEVICE_CAPS else capabilities
    return bool(node_caps & VIDEO_CAPTURE)


def usb_identity(entry):
    """沿 sysfs 从 V4L2 节点向上查找 USB 设备的 VID 和 PID。"""
    for parent in entry.resolve(strict=True).parents:
        try:
            return (parent.joinpath("idVendor").read_text().strip().lower(),
                    parent.joinpath("idProduct").read_text().strip().lower())
        except FileNotFoundError:
            continue
    return None


def stable_video_path(device):
    """优先返回按设备标识命名的链接，其次按物理 USB 路径命名。"""
    for directory in ("by-id", "by-path"):
        for alias in sorted((DEVICE_ROOT / "v4l" / directory).glob("*")):
            try:
                if alias.resolve(strict=True) == device:
                    return alias
            except (OSError, RuntimeError):
                continue
    return device


def discover_camera(vendor_id, product_id):
    """只接受唯一匹配的采集节点。无法区分同型号相机时，由部署配置指定路径。"""
    requested = (vendor_id, product_id) if vendor_id else None
    candidates = []
    for entry in sorted(VIDEO_CLASS.glob("video*")):
        try:
            if (entry / "device/driver").resolve(strict=True).name != "uvcvideo":
                continue
            identity = usb_identity(entry)
            if identity is None or (requested is not None and identity != requested):
                continue
            device = DEVICE_ROOT / entry.name
            if has_video_capture(device):
                candidates.append(device)
        except (OSError, RuntimeError):
            # USB 枚举和设备能力查询之间允许热拔插，跳过已消失的节点。
            continue

    label = ":".join(requested) if requested is not None else "UVC"
    if not candidates:
        raise OSError(f"Waiting for USB camera {label}")
    if len(candidates) > 1:
        raise OSError(f"Multiple matching {label} camera capture nodes; configure device explicitly")
    return stable_video_path(candidates[0])
