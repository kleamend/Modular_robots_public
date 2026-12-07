"""HTTP、WebSocket 与存储共用的数据契约。使用国际单位制与右手坐标系。"""

from ipaddress import IPv4Address
from typing import Any, Literal
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .s100 import S100Inputs

Origin = Literal["simulated", "device", "cloud"]
PageId = Literal["home", "workbench", "recognition", "configuration", "twin", "tasks", "data", "assets", "settings"]
TaskKind = Literal["marker_follow", "walk_forward"]


class Contract(BaseModel):
    # Pydantic 根据类型定义检查 HTTP 请求和业务数据。比如关节角度允许有限数值，
    # 额外字段、无穷大和 NaN 会被拒绝。FastAPI 还会把这些定义导出成 OpenAPI。
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class JointDefinition(Contract):
    # id 用于程序和遥测，module_id 用于视觉识别，servo_id 是总线地址。
    # 父节点、局部位置和转轴共同决定孪生视图的关节层级。
    id: str
    module_id: str
    servo_id: int
    role: str
    parent_id: str | None = None
    origin_m: tuple[float, float, float]
    origin_rpy_rad: tuple[float, float, float] = (0, 0, 0)
    axis: tuple[float, float, float] = (0, 0, 1)
    length_m: float = 0.12
    lower_rad: float = -1.2
    upper_rad: float = 1.2
    velocity_limit_rad_s: float = 0.8


class RobotDescription(Contract):
    schema_version: Literal["1.0"] = "1.0"
    id: str
    name: str
    profile: Literal["arm", "quadruped", "snake", "dog", "gimbal"]
    assembly_version: int = 1
    calibration_version: int = 1
    length_unit: Literal["m"] = "m"
    angle_unit: Literal["rad"] = "rad"
    origin: Origin = "simulated"
    joints: list[JointDefinition]


class JointFeedback(Contract):
    # 同一个关节的目标角度和反馈角度分开传输。rad 表示弧度，页面展示时再转成度。
    # 缺失读数保持为空，回放曲线可以区分离线空档和实际读到的零位。
    id: str
    position_rad: float | None
    target_rad: float | None
    velocity_rad_s: float | None
    online: bool = True


class IMUObservation(Contract):
    origin: Origin = "simulated"
    quaternion_xyzw: tuple[float, float, float, float] | None
    angular_velocity_rad_s: tuple[float, float, float]
    valid: bool = True


class TargetObservation(Contract):
    origin: Origin = "simulated"
    tag_id: int = 7
    center_normalized: tuple[float, float]
    valid: bool = True


class Telemetry(Contract):
    observed_at: str
    sequence: int
    mode: Literal["simulated", "live", "replay"] = "simulated"
    joints: list[JointFeedback]
    imu: IMUObservation | None
    target: TargetObservation | None
    s100: S100Inputs | None = None
    controller: Literal["idle", "manual", "task", "stopped"]
    task_kind: str | None
    stop_latched: bool
    move_status: Literal["idle", "moving", "reached", "timeout"] = "idle"


class ModuleCounts(Contract):
    servo: int = 0
    imu: int = 0
    camera: int = 0


class ScanModule(Contract):
    # 稳定 ID 由构型会话生成。位置和旋转描述模块相对累计参考帧的位姿。
    id: str
    type: Literal["servo", "connection", "imu", "camera"]
    position_mm: tuple[float, float, float]
    rotation: list[list[int]]
    # 3×4 对齐矩阵的第四列以毫米记录，网页将其换成米后应用到 GLB。
    step_to_module: list[list[float]]


class ScanConnection(Contract):
    module_a: str
    face_a: str
    module_b: str
    face_b: str


class ScanAssembly(Contract):
    modules: list[ScanModule]
    connections: list[ScanConnection]


class ProjectConfiguration(Contract):
    """工程唯一的构型与舵机绑定。编辑器、孪生、任务和导出都以它为准。"""

    assembly: ScanAssembly
    project: dict[str, Any] | None = None
    bindings: dict[str, int] = Field(default_factory=dict)
    assembly_version: int = 0
    binding_revision: int = 0
    confirmed: bool = False
    urdf: str | None = None
    urdf_hash: str | None = None
    robot: RobotDescription | None = None
    source_capture_id: str | None = None
    updated_at: str | None = None


class ConfigurationRequest(Contract):
    project: dict[str, Any]
    bindings: dict[str, int] = Field(default_factory=dict)
    confirmed: bool = False
    source_capture_id: str | None = None


class ActuatorCandidate(Contract):
    id: str
    # 实拍图中的归一化外框，网页叠加在同一张原图上供操作者选择。
    box: tuple[float, float, float, float]


class ScanState(Contract):
    # visible 表示当前一帧，confirmed 表示多个视角累计看到的模块。
    # bindings 由用户确认，将视觉模块 ID 映射到总线舵机 ID。
    id: str
    session_id: str
    status: Literal["scanning", "completed", "failed", "ready", "mismatch", "confirmed", "cancelled"]
    expected_servo_ids: list[int]
    visible_module_ids: list[str]
    confirmed_module_ids: list[str]
    bindings: dict[str, int]
    guidance: str
    frame_count: int = 0
    view_index: int = 0
    recording: Literal["simulated-observations", "video-and-observations", "device-observations"] = "device-observations"
    capture_id: str | None = None
    pending_capture_id: str | None = None
    single_actuator_candidate: bool = False
    actuator_candidates: list[ActuatorCandidate] = Field(default_factory=list)
    confirmed_candidate_id: str | None = None
    frame_targets: dict[str, list[ActuatorCandidate]] = Field(default_factory=dict)
    module_aliases: dict[str, str] = Field(default_factory=dict)
    visible: ModuleCounts = Field(default_factory=ModuleCounts)
    confirmed: ModuleCounts = Field(default_factory=ModuleCounts)
    assembly: ScanAssembly = Field(default_factory=lambda: ScanAssembly(modules=[], connections=[]))
    reference: ScanAssembly | None = None


class CameraCalibration(Contract):
    # 预览画面先由相机适配器去畸变，内参以该画面的像素为单位。
    robot_id: str
    assembly_version: int
    calibration_version: int
    width_px: int = Field(gt=0)
    height_px: int = Field(gt=0)
    fx_px: float = Field(gt=0)
    fy_px: float = Field(gt=0)
    cx_px: float
    cy_px: float
    # 相机在机器人基座坐标系中的位置和旋转。相机局部 +X 向右、+Y 向上、-Z 朝画面。
    camera_position_m: tuple[float, float, float]
    camera_orientation_xyzw: tuple[float, float, float, float]

    @field_validator("camera_orientation_xyzw")
    @classmethod
    def valid_camera_orientation(cls, value: tuple[float, float, float, float]):
        if not any(value):
            raise ValueError("Camera orientation must be a nonzero quaternion")
        return value


class CameraStatus(Contract):
    origin: Origin = "simulated"
    preview_url: str | None = None
    video_recording_available: bool = False
    calibration: CameraCalibration | None = None


class Session(Contract):
    # 实机录制会保存当时确认的构型和绑定，重新打开工程或改绑后仍可按录制时的状态回放。
    id: str
    name: str
    kind: Literal["scan", "task", "device"]
    status: Literal["recording", "completed", "interrupted", "cancelled"]
    created_at: str
    ended_at: str | None = None
    robot: RobotDescription
    sample_count: int = 0
    origin: Origin = "simulated"
    assembly: ScanAssembly | None = None
    bindings: dict[str, int] = Field(default_factory=dict)
    occluded_samples: list[int] = Field(default_factory=list)


class ReplaySample(Contract):
    # 相对会话开始的秒数，用于回放定位和计算相邻帧的间隔。
    time_s: float
    telemetry: Telemetry
    # 只在该采样成功写入 JPEG 时记录索引。旧会话或相机离线时仍能回放其他遥测。
    camera_frame: int | None = None


class RecordingAnnotation(Contract):
    index: int = Field(ge=0)
    occluded: bool


class Replay(Contract):
    session: Session
    samples: list[ReplaySample]
    truncated: bool = False


class Dataset(Contract):
    id: str
    name: str
    created_at: str
    session_ids: list[str]
    sample_count: int
    origin: Origin = "simulated"


class Job(Contract):
    id: str
    request_id: str
    kind: Literal["training", "program"]
    name: str
    status: Literal["queued", "running", "completed", "cancelled", "interrupted", "failed"]
    stage: int = 0
    stages: list[str]
    created_at: str
    robot: RobotDescription
    dataset_id: str | None = None
    artifact_id: str | None = None
    error: str | None = None
    origin: Origin = "simulated"


class Artifact(Contract):
    # 构型、标定、关节角色和输入输出协议来自作业提交时的快照。
    id: str
    name: str
    kind: Literal["model", "program"]
    created_at: str
    job_id: str
    assembly_id: str
    assembly_version: int
    calibration_version: int
    joint_roles: list[str]
    target: str = "mock-runtime"
    observation_schema: str = "robot-observation/v1"
    action_schema: str = "joint-targets-rad/v1"
    payload_sha256: str
    origin: Origin = "simulated"


class Deployment(Contract):
    # 当前与上一版本是资产库中的指针。回滚前仍需重新核对当前设备构型和文件完整性。
    active_artifact_id: str | None = None
    previous_artifact_id: str | None = None
    updated_at: str | None = None


class Settings(Contract):
    project_name: str = Field(default="拼好机 · 模块机器人", min_length=1, max_length=60)
    record_interval_ms: int = Field(default=500, ge=200, le=5000)
    manual_command_ttl_ms: int = Field(default=1500, ge=300, le=5000)
    auto_deploy: bool = False
    s100_host: IPv4Address = IPv4Address("192.0.2.10")


class S100HostRequest(Contract):
    host: IPv4Address


class AdapterStatus(Contract):
    name: str
    state: Literal["simulated", "unconfigured", "configured", "connected", "offline", "error"]
    detail: str


class Project(Contract):
    id: str
    name: str
    note: str
    created_at: str
    last_opened_at: str
    profile: Literal["arm", "quadruped", "snake", "dog", "gimbal"] | None = None
    binding_revision: int = 0
    vision_configured: bool = False


class LegacyProjectState(Contract):
    # 旧工作区删除后保留标记，避免启动时根据旧数据重新登记工程。
    deleted: bool = False


class CreateProjectRequest(Contract):
    name: str = Field(min_length=1, max_length=60)
    note: str = Field(default="", max_length=500)

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value):
        return value.strip() if isinstance(value, str) else value


class NavigationRequest(Contract):
    page: PageId
    dialog: Literal["create", "open"] | None = None
    selection: str | None = None
    # 从首页进入设备工作台时关闭当前工程，回到无工程的设备视图。
    close_project: bool | None = None

    @field_validator("page")
    @classmethod
    def migrate_page(cls, page: PageId) -> PageId:
        if page == "settings":
            return "workbench"
        return "assets" if page == "tasks" else page


class WorkspaceView(NavigationRequest):
    project_id: str | None = None


class DisplayStatus(Contract):
    hdmi: Literal["connected", "disconnected", "unknown"]
    local_browser_sessions: int
    remote_browser_sessions: int


class Workspace(Contract):
    # 这是首屏 HTTP 响应和 WebSocket 共用的完整快照。
    # instance_id 标记服务进程，revision 在保存构型或作业状态变化等业务更新时递增。
    # telemetry.sequence 随反馈帧推进，前端据此过滤旧消息。
    api_version: Literal["1.0"] = "1.0"
    instance_id: str
    revision: int
    # 命令应携带读到的上下文。工程或绑定变化后，后端可拒绝旧页面发出的命令。
    context_id: str
    view: WorkspaceView
    projects: list[Project]
    project_ready: bool
    twin_ready: bool = False
    display: DisplayStatus
    robot: RobotDescription
    telemetry: Telemetry
    simulated_task: TaskKind | None = None
    camera: CameraStatus
    scan: ScanState | None
    configuration: ProjectConfiguration | None = None
    sessions: list[Session]
    datasets: list[Dataset]
    jobs: list[Job]
    artifacts: list[Artifact]
    deployment: Deployment
    settings: Settings
    adapters: list[AdapterStatus]


class ProfileRequest(Contract):
    profile: Literal["arm", "quadruped", "snake", "dog", "gimbal"]


class GimbalTaskSettings(Contract):
    """运行与验证页的云台映射、模式和高级参数，按工程保存。"""

    mapping: dict[str, int] = Field(default_factory=dict)
    mode: Literal["hold", "track"] = "hold"
    target: str = Field(default="", max_length=200)
    params: dict[str, Any] = Field(default_factory=dict)


class SnakeTaskSettings(Contract):
    """运行与验证页的机械蛇动作时长和高级参数，按工程保存。"""

    duration_s: float = Field(default=4.0, ge=0.1, le=600.0)
    params: dict[str, Any] = Field(default_factory=dict)


class DogTaskSettings(Contract):
    """运行与验证页的机械狗策略时长，按工程保存。"""

    seconds: float = Field(default=30.0, ge=1.0, le=120.0)


class VersionRequest(Contract):
    # 命令附带发起时看到的构型版本。后端据此拒绝按旧构型发来的操作，再校验具体命令参数。
    assembly_version: int


class TargetRequest(VersionRequest):
    positions_rad: dict[str, float]
    complete_move: bool = False


class TaskRequest(VersionRequest):
    kind: TaskKind


class BindingRequest(Contract):
    bindings: dict[str, int]


class JobRequest(Contract):
    request_id: str = Field(min_length=1, max_length=100)
    kind: Literal["training", "program"]
    dataset_id: str | None = None


class AgentChatMessage(Contract):
    role: Literal["assistant", "user"]
    content: str = Field(min_length=1, max_length=4000)

    @field_validator("content", mode="before")
    @classmethod
    def trim_content(cls, content: object) -> object:
        return content.strip() if isinstance(content, str) else content


class AgentChatRequest(Contract):
    message: str = Field(min_length=1, max_length=4000)
    history: list[AgentChatMessage] = Field(default_factory=list, max_length=20)

    @field_validator("message", mode="before")
    @classmethod
    def trim_message(cls, message: object) -> object:
        return message.strip() if isinstance(message, str) else message


class StoredAgentProvider(Contract):
    id: str = Field(min_length=1, max_length=80)
    name: str = Field(min_length=1, max_length=80)
    base_url: str = Field(min_length=8, max_length=500)
    model: str = Field(min_length=1, max_length=160)
    api_key: str = Field(min_length=1, max_length=4096)


class AgentProviderSettings(Contract):
    providers: list[StoredAgentProvider] = Field(default_factory=list, max_length=20)
    active_provider_id: str | None = None


class AgentProviderSummary(Contract):
    id: str
    name: str
    base_url: str
    model: str
    api_key_configured: bool


class AgentProviderCatalog(Contract):
    providers: list[AgentProviderSummary]
    active_provider_id: str | None = None


class AgentProviderUpsertRequest(Contract):
    id: str | None = Field(default=None, min_length=1, max_length=80)
    name: str = Field(min_length=1, max_length=80)
    base_url: str = Field(min_length=8, max_length=500)
    model: str = Field(min_length=1, max_length=160)
    api_key: str = Field(default="", max_length=4096)

    @field_validator("name", "base_url", "model", mode="before")
    @classmethod
    def trim_provider_fields(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("api_key", mode="before")
    @classmethod
    def trim_provider_key(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("base_url")
    @classmethod
    def validate_provider_base_url(cls, value: str) -> str:
        parsed = urlparse(value)
        if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.username or parsed.password:
            raise ValueError("请输入有效的 HTTP 或 HTTPS API 基础地址")
        if parsed.query or parsed.fragment:
            raise ValueError("API 基础地址不能包含查询参数或片段")
        return value.rstrip("/")


class AgentProviderSelectionRequest(Contract):
    provider_id: str = Field(min_length=1, max_length=80)


class AgentProviderTestRequest(Contract):
    provider_id: str | None = Field(default=None, min_length=1, max_length=80)
    base_url: str = Field(min_length=8, max_length=500)
    api_key: str = Field(default="", max_length=4096)

    @field_validator("base_url", mode="before")
    @classmethod
    def trim_test_base_url(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("api_key", mode="before")
    @classmethod
    def trim_test_key(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("base_url")
    @classmethod
    def validate_test_base_url(cls, value: str) -> str:
        parsed = urlparse(value)
        if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.username or parsed.password:
            raise ValueError("请输入有效的 HTTP 或 HTTPS API 基础地址")
        if parsed.query or parsed.fragment:
            raise ValueError("API 基础地址不能包含查询参数或片段")
        return value.rstrip("/")


class AgentModelsResponse(Contract):
    models: list[str]
    detail: str


class DatasetRequest(Contract):
    session_ids: list[str] = Field(min_length=1, max_length=100)


class ValidationResult(Contract):
    compatible: bool
    checks: dict[str, bool]
    runtime: Literal["mock-runtime"] = "mock-runtime"


class Diagnostic(Contract):
    title: str
    detail: str
    passed: bool


class Health(Contract):
    status: Literal["ok"] = "ok"
    api_version: Literal["1.0"] = "1.0"
    mode: Literal["simulated", "live"] = "simulated"


class ErrorDetail(Contract):
    code: str
    message: str
