"""维护公开工作台的工程、模拟设备、录制和作业状态。"""

import asyncio
import json
import math
import time
from uuid import uuid4

from pydantic import BaseModel

from .adapters import CloudAdapter, DeviceAdapter, IMUAdapter, ModelRuntimeAdapter, VisionAdapter
from .contracts import (
    AdapterStatus, CreateProjectRequest, Dataset, Diagnostic, Job, JobRequest, NavigationRequest,
    Project, Replay, RobotDescription, Settings, Telemetry, ValidationResult, Workspace,
)
from .displays import DisplayMonitor
from .domain import DomainError, now, require_record
from .jobs import JobService
from .projects import LEGACY_PROJECT, ProjectCatalog
from .recordings import Recordings
from .robots import make_robot
from .storage import Store


class ConsoleService:
    def __init__(self, store: Store, device: DeviceAdapter, vision: VisionAdapter,
                 imu: IMUAdapter, cloud: CloudAdapter, model_runtime: ModelRuntimeAdapter):
        self.root_store = store
        self.device = device
        self.vision = vision
        self.imu = imu
        self.displays = DisplayMonitor()
        self.cloud = cloud
        self.model_runtime = model_runtime
        self.job_services: dict[str, JobService] = {}
        self.instance_id = uuid4().hex
        self.lock = asyncio.Lock()
        self.context_id = uuid4().hex
        self.settings: Settings = store.one("state", "settings", Settings) or Settings()
        self.live_telemetry = False
        self.catalog = ProjectCatalog(store)
        self.project_ready = False
        self.controller = "idle"
        self.task_kind: str | None = None
        self.stop_latched = False
        self.revision = 1
        self.sequence = 0
        self.started = time.monotonic()
        self.last_command = self.started
        self.position_goal: tuple[dict[str, float], float] | None = None
        self.move_status = "idle"
        self.last_sample = self.started
        self.active_task_session: str | None = None
        self._load_project(self.catalog.current)
        self.project_ready = self.catalog.current is not None

    def _load_project(self, project: Project | None) -> None:
        # 工程记录与模拟机器人状态共用同一个本地工作区。
        project_id = project.id if project else LEGACY_PROJECT
        store = self.catalog.project_store(project)
        self.store = store
        self.robot = store.one("state", "robot", RobotDescription) or make_robot("arm")
        if project and project_id != LEGACY_PROJECT and not project.profile:
            # 工程的孪生预览和实拍识别构型分别保存。
            self.robot = self.robot.model_copy(update={"id": project_id, "name": project.name})
        if project_id not in self.job_services:
            self.job_services[project_id] = JobService(store, self.cloud, self.model_runtime)
        self.job_service = self.job_services[project_id]
        self.recordings = Recordings(store)
        # 先恢复已保存的工程构型；部署兼容性、设备反馈和任务页都以它为准。
        self._configure_device()
        deployment = self.job_service.compatible_deployment(self.robot)
        if deployment != self.job_service.deployment:
            store.put("state", "deployment", deployment)
            self.job_service.deployment = deployment


    def _configure_device(self) -> None:
        # 设备已切换到当前构型，立即读取一帧，避免页面显示上一个工程的舵机反馈。
        self.device.configure(self.robot)
        self.feedback = self.device.step(0.01)

    @property
    def project(self) -> Project | None:
        return self.catalog.current

    def navigate(self, request: NavigationRequest) -> None:
        if request.page not in ("home", "workbench", "configuration") and self.project is None:
            raise DomainError("project_required", "请先创建或打开工程。")
        if request.close_project:
            self._close_project()
        if self.catalog.navigate(request):
            self.touch()

    def _close_project(self) -> None:
        # 只关闭当前选择，不删除工程文件或历史记录。
        if self.project is None:
            return
        self.require_idle()
        self._load_project(None)
        self.project_ready = False
        self.controller = "idle"
        self.task_kind = None
        self.position_goal = None
        self.active_task_session = None
        self.move_status = "idle"
        self.context_id = uuid4().hex
        self.catalog.close_project()

    def create_project(self, request: CreateProjectRequest) -> None:
        self._enter_project(self.catalog.draft(request))

    def open_project(self, project_id: str) -> None:
        project = self.catalog.find(project_id)
        self._enter_project(project.model_copy(update={"last_opened_at": now()}))

    def delete_project(self, project_id: str) -> None:
        project = self.catalog.find(project_id)
        current = self.project
        active_project_id = current.id if current else LEGACY_PROJECT
        self._require_project_delete_idle(project, active_project_id == project_id)

        was_active = active_project_id == project_id
        self.catalog.delete(project_id, return_home=was_active)
        self.job_services.pop(project_id, None)
        if was_active:
            # 删除当前工程后返回首页，重置与旧构型绑定的运行时状态并使迟到请求失效。
            self._load_project(None)
            self.project_ready = False
            self.controller = "idle"
            self.task_kind = None
            self.position_goal = None
            self.active_task_session = None
            self.move_status = "idle"
            self.context_id = uuid4().hex
        self.touch()

    def _require_project_delete_idle(self, project: Project, is_active: bool) -> None:
        if is_active:
            self.require_idle()
            if self.recordings.is_recording:
                raise DomainError("project_recording", "请先结束当前工程的录制，再删除工程。")
            if self.position_goal is not None:
                raise DomainError("project_motion_active", "请先停止当前运动，再删除工程。")

        project_store = self.catalog.project_store(project)
        if any(job.status in ("queued", "running") for job in project_store.all("job", Job)):
            raise DomainError("project_job_active", "该工程仍有训练或部署作业运行，请等待作业结束后再删除。")

        vision_root = self.root_store.root / "projects" / project.id / "vision" / "captures"
        if not vision_root.exists():
            return
        for job_path in vision_root.rglob("job.json"):
            try:
                record = json.loads(job_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as error:
                raise DomainError("project_job_unreadable", "无法确认该工程的导出任务状态，请检查任务记录后重试删除。") from error
            if isinstance(record, dict) and record.get("state", record.get("status")) in ("queued", "running"):
                raise DomainError("project_export_active", "该工程仍有识别或模型导出任务运行，请等待任务结束后再删除。")

    def _enter_project(self, project: Project) -> None:
        # 切换工程后更换上下文，拒绝由旧页面迟到的请求。
        self.require_idle()
        self._load_project(project)
        self.move_status = "idle"
        self.context_id = uuid4().hex
        self.project_ready = True
        self.catalog.enter(project, "workbench")
        self.touch()

    def require_project_ready(self) -> None:
        # 打开工程只加载已保存构型。确认本次装配的绑定之后，才能运行关节控制或任务。
        if self.project and not self.project_ready:
            raise DomainError("project_unverified", "请先完成本次构型和舵机绑定核对。")

    def touch(self) -> None:
        # 元数据变更提升 revision，普通遥测帧只提升 sequence。
        self.revision += 1

    def require_version(self, assembly_version: int) -> None:
        # 例如浏览器按 v2 发出了关节命令，期间另一端把构型更新到了 v3。
        # 后端收到 v2 命令时返回错误，让前端读取当前构型后再操作。
        if assembly_version != self.robot.assembly_version:
            raise DomainError("stale_assembly", "构型版本已变化，请刷新后重试。")

    def require_idle(self) -> None:
        if self.controller in ("manual", "task"):
            raise DomainError("controller_busy", "请先停止当前控制任务。")

    def require_enabled(self) -> None:
        if self.stop_latched:
            raise DomainError("stop_latched", "软件停止已锁定，请先在孪生页面解除。")


    def telemetry(self) -> Telemetry:
        elapsed = time.monotonic() - self.started
        return Telemetry(
            observed_at=now(), sequence=self.sequence, joints=self.feedback,
            imu=self.imu.observe(elapsed, self.controller == "task"),
            target=self.vision.observe_target(elapsed), controller=self.controller,
            task_kind=self.task_kind, stop_latched=self.stop_latched, move_status=self.move_status,
        )

    def snapshot(self) -> Workspace:
        # 快照把工程、设备和后台作业汇总给两个浏览器。回放的大量采样通过专门接口按需读取。
        return Workspace(
            instance_id=self.instance_id,
            revision=self.revision,
            context_id=self.context_id,
            view=self.catalog.view,
            project_ready=self.project_ready,
            twin_ready=self.project_ready,
            projects=self.catalog.ordered(),
            robot=self.robot,
            scan=None,
            telemetry=self.telemetry(),
            simulated_task=self.task_kind,
            display=self.displays.snapshot(),
            camera=self.vision.camera_status(),
            sessions=sorted(self.recordings.sessions.values(), key=lambda item: item.created_at, reverse=True),
            datasets=sorted(self.recordings.datasets.values(), key=lambda item: item.created_at, reverse=True),
            jobs=sorted(self.job_service.jobs.values(), key=lambda item: item.created_at, reverse=True),
            artifacts=sorted(self.job_service.artifacts.values(), key=lambda item: item.created_at, reverse=True),
            deployment=self.job_service.deployment, settings=self.settings,
            adapters=[
                *self.device_status(),
                AdapterStatus(name="云端训练", state="simulated", detail="本地模拟异步任务 · 云服务待接入"),
                AdapterStatus(name="模型运行时", state="simulated", detail="mock-runtime · 兼容性与文件校验"),
                AdapterStatus(name="Agent", state="offline", detail="公开版使用本地模拟流程。"),
            ],
        )


    def switch_profile(self, profile: str) -> None:
        if self.project:
            raise DomainError("project_assembly_fixed", "每个工程对应一个构型。请为新构型创建工程。")
        self.require_idle()
        self.robot = make_robot(profile, self.robot.assembly_version + 1)
        self._configure_device()
        self._save_assembly()
        self.touch()

    def _save_assembly(self) -> None:
        # 根据新构型检查激活和回滚指针。过时的指针会清空，产物仍能在资产库中查到。
        # 构型和部署指针在同一笔数据库事务内提交。
        deployment = self.job_service.compatible_deployment(self.robot)
        records: list[tuple[str, str, BaseModel]] = [("state", "robot", self.robot)]
        if deployment != self.job_service.deployment:
            records.append(("state", "deployment", deployment))
        self.store.put_many(records)
        self.job_service.deployment = deployment

    def command(self, version: int, positions: dict[str, float], complete_move: bool = False) -> None:
        self.require_project_ready()
        self.require_version(version)
        self.require_enabled()
        if self.position_goal is not None:
            raise DomainError("positioning", "正在到达目标。停止后可发送新的指令。")
        if self.controller == "task":
            raise DomainError("controller_busy", "请先结束当前任务，再进行手动控制。")
        # 一条命令可以更新多个关节。完整校验后才交给适配器，以免只执行其中一部分。
        definitions = {joint.id: joint for joint in self.robot.joints}
        if not positions or any(key not in definitions for key in positions):
            raise DomainError("unknown_joint", "请提供当前构型的有效关节。", 422)
        for key, value in positions.items():
            joint = definitions[key]
            if not joint.lower_rad <= value <= joint.upper_rad:
                raise DomainError("joint_limit", f"{key} 超出允许关节范围。", 422)
        # 确认后的目标由服务端继续执行。实时跟随仍使用手动指令的有效期。
        if complete_move:
            feedback = {joint.id: joint for joint in self.feedback if joint.online}
            if not positions.keys() <= feedback.keys():
                raise DomainError("joint_offline", "目标包含离线关节，请检查设备反馈。")
            duration = max(
                abs(angle - feedback[key].position_rad) / max(definitions[key].velocity_limit_rad_s, 0.01)
                for key, angle in positions.items()
            )
            timeout = min(30.0, max(3.0, duration * 2 + 1))
        self.device.command(positions)
        self.controller, self.last_command = "manual", time.monotonic()
        if complete_move:
            self.position_goal = (dict(positions), self.last_command + timeout)
            self.move_status = "moving"
        else:
            self.move_status = "idle"
        self.touch()

    def stop(self, latch: bool = True) -> None:
        # 手动点软件停止时，latch 默认为 True，必须显式解除才允许新的控制命令。
        # 手动命令过期也会停止设备，此时后台传入 False，控制器直接回到待机。
        self.device.stop()
        if self.active_task_session:
            self.recordings.finish(self.active_task_session)
            self.active_task_session = None
        self.controller = "stopped" if latch else "idle"
        self.task_kind = None
        self.stop_latched = latch
        self.position_goal = None
        self.move_status = "idle"
        self.touch()

    def release_stop(self) -> None:
        # 重复解除停止是空操作。正在运行的控制任务不能通过这个接口释放控制权。
        if not self.stop_latched:
            return
        self.stop_latched, self.controller = False, "idle"
        self.touch()

    def run_task(self, kind: str, version: int) -> None:
        self.require_project_ready()
        self.require_version(version)
        self.require_enabled()
        self.require_idle()
        required = "arm" if kind == "marker_follow" else "quadruped"
        if self.robot.profile != required:
            raise DomainError("incompatible_task", "任务与当前虚拟构型不匹配。")
        name = "标识码跟随" if kind == "marker_follow" else "四足前进"
        session = self.recordings.begin("task", name, self.robot)
        self.active_task_session = session.id
        self.controller, self.task_kind = "task", kind
        self.touch()

    def stop_task(self) -> None:
        # 模拟任务只占用本地控制器。结束模拟时不向板端发送软件停止指令。
        if self.controller == "task":
            self.stop(latch=False)


    def create_dataset(self, ids: list[str]) -> Dataset:
        dataset = self.recordings.create_dataset(ids)
        self.touch()
        return dataset

    def create_job(self, request: JobRequest) -> None:
        self.require_project_ready()
        if self.job_service.create(request, self.robot, self.recordings.datasets, self.recordings.sessions):
            self.touch()

    def cancel_job(self, job_id: str) -> None:
        if self.job_service.cancel(job_id):
            self.touch()

    def replay(self, session_id: str) -> Replay:
        return self.recordings.replay(session_id)


    def start_recording(self) -> None:
        if not self.project:
            raise DomainError("project_required", "请先选择工程。")
        if self.recordings.is_recording:
            raise DomainError("recording_active", "请先结束当前录制。")
        self.recordings.begin("device", f"{self.project.name} · 模拟录制", self.robot, origin="simulated")
        self.touch()

    def stop_recording(self, session_id: str) -> None:
        session = require_record(self.recordings.sessions, session_id)
        if session.kind != "device":
            raise DomainError("wrong_recording_kind", "请选择手动录制会话。", 422)
        if session.status == "recording":
            self.recordings.finish(session_id)
            self.touch()

    def mark_recording_occlusion(self, session_id: str, index: int, occluded: bool) -> None:
        self.recordings.mark_occlusion(session_id, index, occluded)
        self.touch()

    def validate_artifact(self, artifact_id: str) -> ValidationResult:
        return self.job_service.validate(artifact_id, self.robot)

    def activate(self, artifact_id: str) -> None:
        self.require_project_ready()
        self.require_idle()
        if self.job_service.activate(artifact_id, self.robot):
            self.touch()

    def rollback(self) -> None:
        previous = self.job_service.deployment.previous_artifact_id
        if previous is None:
            raise DomainError("no_previous_version", "还没有可回滚的上一版本。")
        self.activate(previous)

    def update_settings(self, settings: Settings) -> None:
        settings = settings.model_copy(update={"s100_host": self.settings.s100_host})
        self.root_store.put("state", "settings", settings)
        self.settings = settings
        self.touch()


    def device_status(self) -> list[AdapterStatus]:
        return [
            AdapterStatus(name="舵机总线", state="simulated", detail="工作台运行于模拟模式。"),
            AdapterStatus(name="IMU", state="simulated", detail="工作台运行于模拟模式。"),
        ]

    def diagnostics(self) -> list[Diagnostic]:
        # 兼容性检查会读取产物文件，凭同一次结果生成文案和通过标记。
        compatible = self.job_service.active_is_compatible(self.robot)
        return [
            *(Diagnostic(title=item.name, detail=item.detail, passed=item.state == "connected")
              for item in self.device_status()),
            Diagnostic(
                title="部署兼容性",
                detail="已校验当前激活版本。" if compatible else "尚无与当前构型匹配的激活版本。",
                passed=compatible,
            ),
        ]

    def _command_task(self, elapsed: float) -> None:
        if self.task_kind == "marker_follow":
            # 图像中心为 (0.5, 0.5)，偏移量转换成两个关节的模拟目标。
            x, y = self.vision.observe_target(elapsed).center_normalized
            role_targets = {"base_yaw": (x - 0.5) * 2, "shoulder_pitch": (y - 0.5) * 2}
            positions = {joint.id: role_targets.get(joint.role, 0.0) for joint in self.robot.joints}
        else:
            # 对角腿使用同一相位，另外一对相差半个周期。
            positions = {}
            for joint in self.robot.joints:
                diagonal = joint.role.startswith(("front_left", "rear_right"))
                phase = elapsed * 2.5 + (0 if diagonal else math.pi)
                positions[joint.id] = (
                    0.32 * math.sin(phase) if joint.role.endswith("hip") else 0.25 + 0.22 * math.cos(phase)
                )
        self.device.command(positions)

    def tick(self, dt: float) -> None:
        """更新控制反馈、录制和作业。识别由实际图像任务推进。"""
        clock = time.monotonic()
        if (self.controller == "manual" and self.position_goal is None
                and clock - self.last_command > self.settings.manual_command_ttl_ms / 1000):
            self.stop(latch=False)
        if self.controller == "task":
            self._command_task(clock - self.started)
        self.feedback = self.device.step(dt)
        self.sequence += 1

        if self.position_goal is not None:
            positions, deadline = self.position_goal
            # 从设备反馈判断是否到位。离线关节不计入已到位，超过期限则停止。
            reached = {
                joint.id for joint in self.feedback
                if joint.id in positions and joint.online and abs(joint.position_rad - positions[joint.id]) <= 0.005
            }
            if reached == positions.keys() or clock >= deadline:
                self.stop(latch=False)
                self.move_status = "reached" if reached == positions.keys() else "timeout"

        if clock - self.last_sample >= self.settings.record_interval_ms / 1000:
            self.last_sample = clock
            if simulated := self.recordings.active_ids("simulated"):
                self.recordings.record(clock, self.telemetry(), simulated)

        auto_deploy = self.settings.auto_deploy and self.controller == "idle" and (
            self.project is None or self.project_ready
        )
        if self.job_service.poll(self.robot, auto_deploy):
            self.touch()
        for service in self.job_services.values():
            if service is not self.job_service:
                service.poll(self.robot, False)

    async def run(self) -> None:
        # 服务启动后，这个循环大约每 0.1 秒推进一次。await sleep 期间 FastAPI 可以处理其他请求。
        # dt 使用两轮之间实际经过的时间，tick 用它更新关节反馈、采样和异步作业状态。
        previous = time.monotonic()
        while True:
            await asyncio.sleep(0.1)
            clock = time.monotonic()
            # 限制单步积分时间，避免服务卡顿后模拟关节一次跳过太大角度。
            async with self.lock:
                self.tick(min(clock - previous, 0.3))
            previous = clock


    def shutdown(self) -> None:
        self.device.stop()
        self.recordings.interrupt()
        self.active_task_session = None
        self.root_store.close()
