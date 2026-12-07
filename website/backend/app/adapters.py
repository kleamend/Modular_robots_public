"""设备、视觉、IMU、云端、模型运行时的接口和本地模拟实现。

Protocol 描述业务层依赖的方法。接入真实设备时提供同样的方法，
把硬件单位换算到米和弧度，并通过观测的 valid 字段报告有效性。
这些方法在工作空间锁内执行，真实设备的阻塞 IO 应在适配器后台处理。
"""

import math
import json
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from .contracts import CameraStatus, IMUObservation, Job, JointFeedback, RobotDescription, TargetObservation


MOCK_STAGE_DURATION_S = 2.5
MOCK_RUNTIME_TARGET = "mock-runtime"
MOCK_OBSERVATION_SCHEMA = "robot-observation/v1"
MOCK_ACTION_SCHEMA = "joint-targets-rad/v1"


@dataclass
class CloudArtifact:
    payload: bytes
    target: str
    observation_schema: str
    action_schema: str


@dataclass
class CloudJobUpdate:
    status: str
    stage: int
    artifact: CloudArtifact | None = None
    error: str | None = None


class DeviceAdapter(Protocol):
    # Protocol 类似接口清单，列出业务层需要的方法。现在由 MockDevice 实现，
    # 接入真实设备时由另一份实现提供相同的输入和输出。
    def configure(self, robot: RobotDescription) -> None: ...
    def command(self, positions_rad: dict[str, float]) -> None: ...
    def stop(self) -> None: ...
    def step(self, dt: float) -> list[JointFeedback]: ...


class VisionAdapter(Protocol):
    def camera_status(self) -> CameraStatus: ...
    def observe_target(self, elapsed_s: float) -> TargetObservation: ...


class IMUAdapter(Protocol):
    def observe(self, elapsed_s: float, moving: bool) -> IMUObservation: ...


class CloudAdapter(Protocol):
    def stages(self, kind: str) -> list[str]: ...
    def submit(self, job: Job) -> None: ...
    def poll(self, job: Job) -> CloudJobUpdate: ...
    def cancel(self, job: Job) -> None: ...


class ModelRuntimeAdapter(Protocol):
    def can_load(self, target: str, observation_schema: str, action_schema: str) -> bool: ...
    def activate(self, payload_path: Path) -> None: ...


class MockDevice:
    def configure(self, robot: RobotDescription) -> None:
        self.robot = robot
        initial = {"shoulder_pitch": -0.45, "elbow_pitch": 0.75, "wrist_pitch": 0.45}
        self.positions = {joint.id: initial.get(joint.role, 0.0) for joint in robot.joints}
        self.targets = dict(self.positions)

    def command(self, positions_rad: dict[str, float]) -> None:
        self.targets.update(positions_rad)

    def stop(self) -> None:
        self.targets = dict(self.positions)

    def step(self, dt: float) -> list[JointFeedback]:
        # dt 是两次更新之间的秒数，速度上限乘以 dt 得到这一步能走的最大弧度。
        # 模拟位置按限制向目标推进。比如还差 0.5 弧度，这一步最多走 0.1，就只更新 0.1。
        feedback = []
        for joint in self.robot.joints:
            before = self.positions[joint.id]
            target = self.targets[joint.id]
            max_step = joint.velocity_limit_rad_s * dt
            step = max(-max_step, min(max_step, target - before))
            position = before + step
            self.positions[joint.id] = position
            feedback.append(JointFeedback(
                id=joint.id, position_rad=position, target_rad=target,
                velocity_rad_s=step / max(dt, 0.001),
            ))
        return feedback


class MockVision:
    def camera_status(self) -> CameraStatus:
        return CameraStatus()

    def observe_target(self, elapsed_s: float) -> TargetObservation:
        return TargetObservation(center_normalized=(0.5 + 0.24 * math.sin(elapsed_s * 0.6), 0.48 + 0.12 * math.cos(elapsed_s * 0.4)))

class MockIMU:
    def observe(self, elapsed_s: float, moving: bool) -> IMUObservation:
        # 模拟运动时绕 X 轴小幅摆动。角速度使用同一相位的导数，静止时输出单位四元数。
        angle = 0.035 * math.sin(elapsed_s * 2) if moving else 0
        return IMUObservation(
            quaternion_xyzw=(math.sin(angle / 2), 0, 0, math.cos(angle / 2)),
            angular_velocity_rad_s=(0.07 * math.cos(elapsed_s * 2) if moving else 0, 0, 0),
        )


class MockCloud:
    def __init__(self):
        self.clocks: dict[str, float] = {}

    def stages(self, kind: str) -> list[str]:
        return ["数据检查", "模拟训练" if kind == "training" else "模拟程序生成", "导出", "模拟转换", "生成版本"]

    def submit(self, job: Job) -> None:
        self.clocks[job.id] = time.monotonic()

    def cancel(self, job: Job) -> None:
        self.clocks.pop(job.id, None)

    def poll(self, job: Job) -> CloudJobUpdate:
        # 本地按经过时间计算阶段，轮询直接返回当前进度，不在方法里等待。
        elapsed = time.monotonic() - self.clocks[job.id]
        # 第一段保留为排队，随后各阶段都按同一时长推进。
        stage = int(elapsed / MOCK_STAGE_DURATION_S) - 1
        if stage < 0:
            return CloudJobUpdate("queued", 0)
        if stage < len(job.stages):
            return CloudJobUpdate("running", stage)
        payload = json.dumps({"origin": "simulated", "job_id": job.id, "kind": job.kind,
                              "description": "Contract integration fixture"}).encode()
        return CloudJobUpdate("completed", len(job.stages) - 1, CloudArtifact(
            payload=payload, target=MOCK_RUNTIME_TARGET, observation_schema=MOCK_OBSERVATION_SCHEMA,
            action_schema=MOCK_ACTION_SCHEMA,
        ))


class MockModelRuntime:
    def can_load(self, target: str, observation_schema: str, action_schema: str) -> bool:
        return (target, observation_schema, action_schema) == (
            MOCK_RUNTIME_TARGET, MOCK_OBSERVATION_SCHEMA, MOCK_ACTION_SCHEMA,
        )

    def activate(self, payload_path: Path) -> None:
        # 解析 JSON 模拟运行时加载。产物兼容性和 SHA-256 已由业务层检查。
        json.loads(payload_path.read_bytes())
