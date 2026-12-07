"""S100 遥测数据契约，用于工作台界面和历史回放。"""

from datetime import datetime
from ipaddress import IPv4Address
from typing import Annotated, Literal

from pydantic import BaseModel, Field, FiniteFloat, PositiveInt


class S100Network(BaseModel):
    interface: str | None
    link_type: Literal["ethernet", "wifi", "unknown"]
    address: str | None
    prefix: int | None
    computer_address: str
    gateway: str | None
    internet_interface: str | None
    via_computer: bool
    internet_reachable: bool


class S100SerialCandidate(BaseModel):
    path: str
    stable_path: str | None


class S100SerialDevice(BaseModel):
    path: str | None
    state: Literal["detected", "not_detected", "unassigned"]


Vector3 = tuple[FiniteFloat, FiniteFloat, FiniteFloat]


class S100ImuBarometer(BaseModel):
    relative_altitude_m: FiniteFloat
    temperature_c: FiniteFloat
    pressure_pa: FiniteFloat
    reference_pressure_pa: FiniteFloat


class S100ImuReading(BaseModel):
    sampled_at: datetime
    frame_id: str
    firmware_version: str | None
    sample_rate_hz: FiniteFloat | None
    linear_acceleration_m_s2: Vector3
    angular_velocity_rad_s: Vector3
    orientation_xyzw: tuple[FiniteFloat, FiniteFloat, FiniteFloat, FiniteFloat] | None
    euler_rad: Vector3 | None
    magnetic_field_t: Vector3 | None
    barometer: S100ImuBarometer | None


class S100ImuDevice(S100SerialDevice):
    reading: S100ImuReading | None = None


class S100ServoReading(BaseModel):
    id: int
    online: bool
    angle_deg: FiniteFloat | None
    physical_angle_deg: FiniteFloat | None
    target_angle_deg: FiniteFloat | None = None
    speed_deg_s: FiniteFloat | None
    error_code: int | None
    moving: bool
    homing: bool = False


class S100ServoDevice(S100SerialDevice):
    bus_connected: bool | None = None
    count: int = 0
    servos: list[S100ServoReading] = Field(default_factory=list)
    control_available: bool = False
    stop_latched: bool | None = None


class S100VisionHealth(BaseModel):
    ready: bool
    camera: bool


class S100Inputs(BaseModel):
    host: IPv4Address
    observed_at: str | None = None
    servo: S100ServoDevice | None = None
    imu: S100ImuDevice | None = None
    vision: S100VisionHealth | None = None


class S100ServoTarget(BaseModel):
    host: IPv4Address
    assembly_version: int
    servo_id: int = Field(ge=0, le=253, strict=True)
    angle_deg: FiniteFloat = Field(ge=0, le=180)
    speed_deg_s: FiniteFloat = Field(default=15.0, ge=1.0, le=90.0, strict=True)


class S100JointTargets(BaseModel):
    host: IPv4Address
    angles_deg: dict[str, Annotated[FiniteFloat, Field(ge=0, le=180)]] = Field(min_length=1)
    speed_deg_s: FiniteFloat = Field(default=15.0, ge=1.0, le=90.0, strict=True)


class S100CameraCapture(BaseModel):
    device: str
    width: PositiveInt
    height: PositiveInt
    fps: FiniteFloat | None
    pixel_format: Literal["MJPG", "YUYV"]
    sampled_at: datetime
    calibrated: bool


class S100Camera(BaseModel):
    path: str
    name: str
    role: Literal["module", "configuration"] | None = None
    capture: S100CameraCapture | None = None


class S100Snapshot(BaseModel):
    protocol: Literal["s100-status-v1"]
    sampled_at: datetime
    model: str
    os_version: str
    network: S100Network
    vnc_listening: bool | None
    serial_candidates: list[S100SerialCandidate]
    imu: S100ImuDevice
    servo: S100ServoDevice
    cameras: list[S100Camera]


class S100Status(BaseModel):
    state: Literal["online", "offline", "unavailable"]
    snapshot: S100Snapshot | None = None
