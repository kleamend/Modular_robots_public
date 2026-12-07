"""作业、产物和部署版本由同一个服务管理。

ConsoleService 在工作空间锁内调用这里的方法，因此轮询更新与用户操作
按顺序执行。后台任务使用提交时的构型副本，部署使用设备当前构型。
"""

import logging

from .adapters import CloudAdapter, CloudArtifact, ModelRuntimeAdapter
from .contracts import Artifact, Dataset, Deployment, Job, JobRequest, RobotDescription, Session, ValidationResult
from .domain import DomainError, identifier, now, require_record
from .storage import Store


logger = logging.getLogger(__name__)
PENDING_STATUSES = ("queued", "running")


def _configuration_key(robot: RobotDescription) -> tuple[str, int, int]:
    """同一机器人还需匹配构型与标定版本，录制才能用于当前训练。"""
    return robot.id, robot.assembly_version, robot.calibration_version


class JobService:
    def __init__(self, store: Store, cloud: CloudAdapter, runtime: ModelRuntimeAdapter):
        self.store = store
        self.cloud = cloud
        self.runtime = runtime
        self.jobs = {job.id: job for job in store.all("job", Job)}
        self.artifacts = {artifact.id: artifact for artifact in store.all("artifact", Artifact)}
        self.deployment = store.one("state", "deployment", Deployment) or Deployment()
        self._jobs_by_request_id: dict[str, Job] = {}

        # 模拟适配器的进度只存在内存中。重启后保留记录，界面可用新的请求 ID 重新提交。
        for job in self.jobs.values():
            # 对历史重复 ID 保留第一条，和此前按存储顺序查找的结果一致。
            self._jobs_by_request_id.setdefault(job.request_id, job)
            if job.status in PENDING_STATUSES:
                job.status = "interrupted"
                job.error = "服务重启，可重新提交此任务。"
                store.put("job", job.id, job)

    def create(
        self,
        request: JobRequest,
        robot: RobotDescription,
        datasets: dict[str, Dataset],
        sessions: dict[str, Session],
    ) -> bool:
        """返回本次是否创建了新作业。相同请求重发时复用已有作业。"""
        # request_id 由发起方生成。网络重试携带同一个 ID 时，复用原作业。
        # 如果同一个 ID 携带了不同的作业类型或数据集，则返回冲突。
        previous = self._jobs_by_request_id.get(request.request_id)
        if previous is not None:
            if (previous.kind, previous.dataset_id) != (request.kind, request.dataset_id):
                raise DomainError("idempotency_conflict", "相同请求 ID 已用于其他任务。")
            return False

        if request.kind == "training":
            self._check_training_dataset(request.dataset_id, robot, datasets, sessions)

        # 把提交时的构型复制给作业。即使作业运行期间换了设备，产物仍绑定到提交时的构型。
        job = Job(
            id=identifier("job"),
            request_id=request.request_id,
            kind=request.kind,
            name="构型策略训练" if request.kind == "training" else "构型控制程序生成",
            status="queued",
            stages=self.cloud.stages(request.kind),
            created_at=now(),
            robot=robot.model_copy(deep=True),
            dataset_id=request.dataset_id,
        )
        self.cloud.submit(job)
        self.store.put("job", job.id, job)
        self.jobs[job.id] = job
        self._jobs_by_request_id[job.request_id] = job
        return True

    @staticmethod
    def _check_training_dataset(
        dataset_id: str | None,
        robot: RobotDescription,
        datasets: dict[str, Dataset],
        sessions: dict[str, Session],
    ) -> None:
        dataset = datasets.get(dataset_id) if dataset_id is not None else None
        if dataset is None:
            raise DomainError("dataset_required", "请先从数据回放页创建一个数据集。", 422)
        wanted = _configuration_key(robot)
        for session_id in dataset.session_ids:
            session = sessions.get(session_id)
            if session is None:
                raise DomainError("dataset_incompatible", "数据集引用的录制已不存在，请重新选择记录。", 422)
            if _configuration_key(session.robot) != wanted:
                raise DomainError("dataset_incompatible", "数据集包含其他构型或标定版本，请选用当前版本的记录。", 422)

    def cancel(self, job_id: str) -> bool:
        job = require_record(self.jobs, job_id)
        if job.status not in PENDING_STATUSES:
            return False
        self.cloud.cancel(job)
        job.status = "cancelled"
        self.store.put("job", job.id, job)
        return True

    def poll(self, robot: RobotDescription, auto_deploy: bool) -> bool:
        """推进仍在处理的作业。进度有变化时才写入 SQLite。"""
        changed = False
        for job in self.jobs.values():
            if job.status in PENDING_STATUSES and self._advance(job, robot, auto_deploy):
                changed = True
        return changed

    def _advance(self, job: Job, robot: RobotDescription, auto_deploy: bool) -> bool:
        artifact = None
        try:
            update = self.cloud.poll(job)
            if (update.status, update.stage, update.error) == (job.status, job.stage, job.error):
                return False
            job.status, job.stage, job.error = update.status, update.stage, update.error
            if update.status == "completed":
                if update.artifact is None:
                    job.status = "failed"
                    job.error = "作业已结束，但云端未返回产物。"
                else:
                    artifact = self._save_artifact(job, update.artifact)
            if artifact is None:
                self.store.put("job", job.id, job)
        except OSError as error:
            job.status = "failed"
            job.error = f"作业同步或产物写入失败 ({type(error).__name__})"
            self.store.put("job", job.id, job)

        # 产物先入库，自动部署随后尝试。加载失败时用户仍可查看并手动重试。
        if auto_deploy and artifact is not None:
            try:
                if self._check(artifact, robot).compatible:
                    self._load(artifact.id)
            except (DomainError, OSError):
                logger.exception("自动部署失败，产物已保留：%s", artifact.id)
        return True

    def _save_artifact(self, job: Job, output: CloudArtifact) -> Artifact:
        artifact_id = "artifact-" + job.id.removeprefix("job-")
        artifact = Artifact(
            id=artifact_id,
            name=f"{'策略模型' if job.kind == 'training' else '控制程序'} · {job.robot.name}",
            kind="model" if job.kind == "training" else "program",
            created_at=now(),
            job_id=job.id,
            assembly_id=job.robot.id,
            assembly_version=job.robot.assembly_version,
            calibration_version=job.robot.calibration_version,
            joint_roles=[joint.role for joint in job.robot.joints],
            payload_sha256=self.store.write_payload(artifact_id, output.payload),
            target=output.target,
            observation_schema=output.observation_schema,
            action_schema=output.action_schema,
        )
        manifest = self.store.payload_path(artifact.id).with_name("manifest.json")
        self.store.write_json(manifest, artifact.model_dump(mode="json"))
        # 两条索引一起提交，防止前端读到一个已经完成却找不到产物的作业。
        completed_job = job.model_copy(update={"artifact_id": artifact.id})
        self.store.put_many([("artifact", artifact.id, artifact), ("job", job.id, completed_job)])
        job.artifact_id = artifact.id
        self.artifacts[artifact.id] = artifact
        return artifact

    def _check(self, artifact: Artifact, robot: RobotDescription) -> ValidationResult:
        # 兼容性检查逐项给出结果，资产页可以告诉用户失败的是构型、标定、协议还是文件。
        # 比如同样包含肩和肘，顺序换了，新输出数组也可能发到不同关节，因此角色比较用有顺序的列表。
        checks = {
            "构型标识": artifact.assembly_id == robot.id,
            "构型版本": artifact.assembly_version == robot.assembly_version,
            "标定版本": artifact.calibration_version == robot.calibration_version,
            "关节角色": artifact.joint_roles == [joint.role for joint in robot.joints],
            "运行时与数据协议": self.runtime.can_load(
                artifact.target, artifact.observation_schema, artifact.action_schema,
            ),
            "文件 SHA-256": self.store.payload_matches(artifact.id, artifact.payload_sha256),
        }
        return ValidationResult(compatible=all(checks.values()), checks=checks)

    def validate(self, artifact_id: str, robot: RobotDescription) -> ValidationResult:
        return self._check(require_record(self.artifacts, artifact_id), robot)

    def compatible_deployment(self, robot: RobotDescription) -> Deployment:
        """保留适用于当前构型的部署指针，旧产物继续留在资产库。"""
        def compatible_id(artifact_id: str | None) -> str | None:
            artifact = self.artifacts.get(artifact_id) if artifact_id is not None else None
            if artifact is not None and self._check(artifact, robot).compatible:
                return artifact.id
            return None

        deployment = self.deployment
        active_id = compatible_id(deployment.active_artifact_id)
        previous_id = compatible_id(deployment.previous_artifact_id)
        if (active_id, previous_id) == (deployment.active_artifact_id, deployment.previous_artifact_id):
            return deployment
        return Deployment(active_artifact_id=active_id, previous_artifact_id=previous_id, updated_at=now())

    def active_is_compatible(self, robot: RobotDescription) -> bool:
        active_id = self.deployment.active_artifact_id
        return active_id is not None and self.validate(active_id, robot).compatible

    def activate(self, artifact_id: str, robot: RobotDescription) -> bool:
        # 页面上的检查结果只是提示。每次部署或回滚都按当前构型和文件重新检查。
        if not self.validate(artifact_id, robot).compatible:
            raise DomainError("artifact_incompatible", "版本或文件校验未通过，请检查兼容性。")
        return self._load(artifact_id)

    def _load(self, artifact_id: str) -> bool:
        # 重复激活当前产物时直接结束。新产物必须先被运行时接受，之后才替换当前和回滚指针。
        if self.deployment.active_artifact_id == artifact_id:
            return False
        try:
            self.runtime.activate(self.store.payload_path(artifact_id))
        except (OSError, ValueError) as error:
            raise DomainError("runtime_load_failed", "运行时加载失败，当前激活记录已保留。") from error

        deployment = Deployment(
            active_artifact_id=artifact_id,
            previous_artifact_id=self.deployment.active_artifact_id,
            updated_at=now(),
        )
        self.store.put("state", "deployment", deployment)
        self.deployment = deployment
        return True
