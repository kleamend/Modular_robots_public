"""按亚博通信协议解析 USB/UART 数据，并将传感器原始计数转换为 SI 单位。"""

import math
import struct

HEADER = b'~#'
# 头标记之后是整帧长度和报文类型，帧末尾用一个字节保存累加校验值。
PAYLOAD_OFFSET = 4
FRAME_OVERHEAD = PAYLOAD_OFFSET + 1
VERSION_REQUEST = bytes.fromhex('7e 23 07 80 01 00 29')
VERSION, RAW, QUATERNION, EULER, BAROMETER = 0x01, 0x04, 0x16, 0x26, 0x32
REPORTS = {
    VERSION: struct.Struct('<3B'),
    RAW: struct.Struct('<9h'),
    QUATERNION: struct.Struct('<4f'),
    EULER: struct.Struct('<3f'),
    BAROMETER: struct.Struct('<4f'),
}
RAW_FULL_SCALE = 32767
STANDARD_GRAVITY_M_S2 = 9.80665
ACCELERATION_RANGE_G = 16
ANGULAR_VELOCITY_RANGE_DEG_S = 2000
MAGNETIC_FIELD_RANGE_T = 800e-6


class FrameDecoder:
    """从不定长串口读块中恢复完整帧。遇到坏帧时逐字节寻找下一帧头。"""
    def __init__(self):
        self.buffer = bytearray()

    def feed(self, data):
        self.buffer.extend(data)
        while True:
            start = self.buffer.find(HEADER)
            if start < 0:
                # 两次读取可能刚好切在帧头中间，保留可能配对的首字节。
                self.buffer[:] = self.buffer[-1:] if self.buffer.endswith(HEADER[:1]) else b''
                return
            del self.buffer[:start]
            if len(self.buffer) < PAYLOAD_OFFSET:
                return
            length, report = self.buffer[len(HEADER):PAYLOAD_OFFSET]
            layout = REPORTS.get(report)
            if layout is None or length != layout.size + FRAME_OVERHEAD:
                del self.buffer[0]
                continue
            if len(self.buffer) < length:
                return
            checksum = sum(self.buffer[:length - 1]) & 0xFF
            if checksum != self.buffer[length - 1]:
                del self.buffer[0]
                continue
            values = layout.unpack_from(self.buffer, PAYLOAD_OFFSET)
            del self.buffer[:length]
            if all(math.isfinite(value) for value in values):
                yield report, values


def motion_in_si(values):
    """运动帧按 XYZ 顺序保存加速度、角速度和磁场，每组各三个有符号计数。"""
    return (
        tuple(value * ACCELERATION_RANGE_G * STANDARD_GRAVITY_M_S2 / RAW_FULL_SCALE for value in values[:3]),
        tuple(math.radians(value * ANGULAR_VELOCITY_RANGE_DEG_S / RAW_FULL_SCALE) for value in values[3:6]),
        tuple(value * MAGNETIC_FIELD_RANGE_T / RAW_FULL_SCALE for value in values[6:]),
    )


def normalized_xyzw(values):
    """拒绝模长异常的姿态，将设备的 WXYZ 顺序转成 ROS 和工作台使用的 XYZW。"""
    norm = math.hypot(*values)
    if not 0.5 <= norm <= 1.5:
        return None
    w, x, y, z = values
    return (x / norm, y / norm, z / norm, w / norm)
