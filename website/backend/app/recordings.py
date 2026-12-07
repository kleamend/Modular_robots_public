"""管理某个工程的录制、回放与数据集。"""

import time
from pathlib import Path

from .contracts import Dataset, Origin, Replay, ReplaySample, RobotDescription, ScanAssembly, Session, Telemetry
from .domain import DomainError, identifier, now, require_record
from .storage import Store


class Recordings:
    def __init__(self, store: Store):
        self.store = store
        self.sessions = {session.id: session for session in store.all("session", Session)}
        self.datasets = {dataset.id: dataset for dataset in store.all("dataset", Dataset)}
        # 会话开始时登记单调时钟。相对计时用它计算，系统日期调整时曲线仍连续。
        self.started_at: dict[str, float] = {}
        for session in self.sessions.values():
            if session.status == "recording":
                # 进程退出时最后一行采样可能只写了一部分。按完整 JSONL 行恢复采样数。
                session.sample_count = store.count_samples(session.id)
                self.finish(session.id, "interrupted")

    def _save(self, session: Session) -> None:
        # 起止及标注等状态同时存入索引和归档说明。连续采样只更新索引中的帧数。
        self.store.put("session", session.id, session)
        self.store.save_session_description(session)

    @property
    def is_recording(self) -> bool:
        return bool(self.started_at)

    def begin(self, kind: str, name: str, robot: RobotDescription, *, origin: Origin = "simulated",
              assembly: ScanAssembly | None = None, bindings: dict[str, int] | None = None) -> Session:
        # 后续换舵机或修改标定时，历史会话继续使用当时的构型与绑定。
        session = Session(
            id=identifier("session"),
            kind=kind,
            name=name,
            status="recording",
            created_at=now(),
            robot=robot.model_copy(deep=True),
            origin=origin, assembly=assembly.model_copy(deep=True) if assembly else None, bindings=dict(bindings or {}),
        )
        started = time.monotonic()
        self._save(session)
        self.sessions[session.id] = session
        self.started_at[session.id] = started
        return session

    def finish(self, session_id: str, status: str = "completed") -> None:
        session = self.sessions[session_id]
        session.status, session.ended_at = status, now()
        self._save(session)
        self.started_at.pop(session_id, None)

    def interrupt(self) -> None:
        for session_id in list(self.started_at):
            self.finish(session_id, "interrupted")

    def active_ids(self, origin: Origin) -> tuple[str, ...]:
        return tuple(session_id for session_id in self.started_at if self.sessions[session_id].origin == origin)

    def record(self, clock: float, telemetry: Telemetry, session_ids: tuple[str, ...], jpeg: bytes | None = None) -> None:
        """只写仍在录制的会话。相机请求返回前，会话可能已停止或被切换。"""
        for session_id in session_ids:
            started = self.started_at.get(session_id)
            if started is None or clock < started:
                continue
            session = self.sessions[session_id]
            frame = None
            if jpeg is not None:
                # 用采样索引命名图片。先发布完整 JPEG，再追加引用它的遥测行。
                frame = session.sample_count
                self.store.write_frame(session_id, frame, jpeg)
            sample = ReplaySample(time_s=clock - started, telemetry=telemetry, camera_frame=frame)
            self.store.append_sample(session_id, sample)
            session.sample_count += 1
            self.store.put("session", session_id, session)

    def frame(self, session_id: str, index: int) -> Path:
        session = require_record(self.sessions, session_id)
        path = self.store.frame_path(session_id, index)
        if not 0 <= index < session.sample_count or not path.is_file():
            raise DomainError("frame_not_found", "这条采样没有实拍画面。", 404)
        return path

    def mark_occlusion(self, session_id: str, index: int, occluded: bool) -> None:
        """只为确实有实拍文件的采样维护遮挡标记。重复设置不会写入重复索引。"""
        self.frame(session_id, index)
        session = self.sessions[session_id]
        marked = set(session.occluded_samples)
        if occluded:
            marked.add(index)
        else:
            marked.discard(index)
        session.occluded_samples = sorted(marked)
        self._save(session)

    def replay(self, session_id: str) -> Replay:
        """连同当时的会话构型返回可播放的采样，避免用当前设备解释历史录制。"""
        session = require_record(self.sessions, session_id)
        samples, truncated = self.store.read_samples(session_id)
        return Replay(session=session, samples=samples, truncated=truncated)

    def create_dataset(self, session_ids: list[str]) -> Dataset:
        # 数据集保存已结束会话的清单。去重可以避免重复统计同一个会话的采样。
        unique_ids = list(dict.fromkeys(session_ids))
        sample_count = 0
        origins = set()
        for session_id in unique_ids:
            session = self.sessions.get(session_id)
            if session is None or session.status == "recording" or session.sample_count == 0:
                raise DomainError("invalid_sessions", "请选择已有采样数据的已结束会话。", 422)
            sample_count += session.sample_count
            origins.add(session.origin)
        if len(origins) != 1:
            raise DomainError("mixed_data_sources", "请按相同数据来源选择会话。", 422)
        dataset = Dataset(
            id=identifier("dataset"),
            name=f"数据集 v{len(self.datasets) + 1}",
            created_at=now(),
            session_ids=unique_ids,
            sample_count=sample_count,
            origin=origins.pop(),
        )
        self.store.put("dataset", dataset.id, dataset)
        self.datasets[dataset.id] = dataset
        return dataset
