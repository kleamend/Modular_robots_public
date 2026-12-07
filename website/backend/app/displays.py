"""分别读取 HDMI 接入状态和控制台浏览器会话。"""

import time
from ipaddress import ip_address
from pathlib import Path

from .contracts import DisplayStatus


HDMI_POLL_INTERVAL_S = 2


def is_local_display(client_host: str, server_host: str | None) -> bool:
    """浏览器与服务同机时，可能使用回环地址或该机自身的局域网地址。"""
    try:
        return ip_address(client_host).is_loopback or client_host == server_host
    except ValueError:
        return False


class DisplayMonitor:
    def __init__(self, connector_root: Path = Path("/sys/class/drm")):
        self.connector_root = connector_root
        self.local_sessions = 0
        self.remote_sessions = 0
        self.checked_at = float("-inf")
        self.hdmi = "unknown"

    def connected(self, local: bool) -> None:
        if local:
            self.local_sessions += 1
        else:
            self.remote_sessions += 1

    def disconnected(self, local: bool) -> None:
        if local:
            self.local_sessions -= 1
        else:
            self.remote_sessions -= 1

    def snapshot(self) -> DisplayStatus:
        clock = time.monotonic()
        # WebSocket 快照发送得更频繁。复用最近一次 DRM 检查，减少对系统文件的读取。
        if clock - self.checked_at >= HDMI_POLL_INTERVAL_S:
            self.checked_at = clock
            self.hdmi = self._read_hdmi()
        return DisplayStatus(
            hdmi=self.hdmi,
            local_browser_sessions=self.local_sessions,
            remote_browser_sessions=self.remote_sessions,
        )

    def _read_hdmi(self):
        # Linux 的 DRM 驱动会暴露接口接入情况。缺少接口或读不到状态时，显示“未检测”。
        states = set()
        for status in self.connector_root.glob("card*-HDMI-*/status"):
            try:
                states.add(status.read_text(encoding="ascii").strip())
            except (OSError, UnicodeError):
                states.add("unknown")
        if "connected" in states:
            return "connected"
        return "disconnected" if states == {"disconnected"} else "unknown"
