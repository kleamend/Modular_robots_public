"""存储布局集中在这里。SQLite 保存索引，JSONL 保存连续采样，文件保存可部署产物。"""

import hashlib
import json
import sqlite3
from pathlib import Path
from typing import Iterator, TypeVar

from pydantic import BaseModel

from .contracts import LegacyProjectState, ReplaySample, Session, WorkspaceView


Model = TypeVar("Model", bound=BaseModel)
REPLAY_SAMPLE_LIMIT = 6000


class Store:
    def __init__(self, root: Path, connection: sqlite3.Connection | None = None, prefix: str = ""):
        self.root = root.resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.prefix = prefix
        if connection is not None:
            self.connection = connection
            return
        # SQLite 把索引保存在本地数据库文件中。kind 和 id 联合定位一条记录，
        # 例如 ("state", "settings") 对应全局设置，而 ("job", 作业ID) 对应一条作业。
        self.connection = sqlite3.connect(self.root / "console.sqlite3")
        self.connection.execute("PRAGMA journal_mode=WAL")
        self.connection.execute(
            "CREATE TABLE IF NOT EXISTS records (kind TEXT, id TEXT, body TEXT, PRIMARY KEY(kind,id))"
        )
        self.connection.commit()

    def for_project(self, project_id: str) -> "Store":
        # 工程共用一个数据库连接，通过记录类型前缀区分。录制和产物放在各自的目录。
        return Store(self.root / "projects" / project_id, self.connection, f"{project_id}/")

    def put_many(
        self, records: list[tuple[str, str, BaseModel]], shared: list[tuple[str, str, BaseModel]] | None = None,
    ) -> None:
        # records 使用当前工程的前缀。shared 用于同笔事务里的全局记录，例如当前页面和工程摘要。
        # 若写入失败，SQLite 会回滚这一批记录。确认构型时，数据库里的新构型与对应页面会一起生效。
        with self.connection:
            self.connection.executemany(
                "INSERT OR REPLACE INTO records(kind,id,body) VALUES (?,?,?)",
                [(self.prefix + kind, key, value.model_dump_json()) for kind, key, value in records]
                + [(kind, key, value.model_dump_json()) for kind, key, value in shared or []],
            )

    def put(self, kind: str, key: str, value: BaseModel) -> None:
        self.put_many([(kind, key, value)])

    def remove(self, kind: str, key: str) -> None:
        with self.connection:
            self.connection.execute("DELETE FROM records WHERE kind=? AND id=?", (self.prefix + kind, key))

    def delete_project_records(self, project_id: str, view: WorkspaceView, *, legacy: bool = False) -> None:
        """原子删除工程索引、目录项及共享页面状态。"""
        with self.connection:
            if legacy:
                # 旧工程复用了根命名空间，只删除该工作区的数据，不动全局设置和 Agent 凭据。
                self.connection.execute(
                    "DELETE FROM records WHERE kind IN ('session', 'dataset', 'job', 'artifact')"
                )
                self.connection.execute(
                    "DELETE FROM records WHERE kind='state' AND id IN "
                    "('robot', 'scan', 'recognized_assembly', 'deployment')"
                )
                marker = LegacyProjectState(deleted=True)
                self.connection.execute(
                    "INSERT OR REPLACE INTO records(kind,id,body) VALUES (?,?,?)",
                    ("state", "legacy_project", marker.model_dump_json()),
                )
            else:
                prefix = f"{project_id}/"
                self.connection.execute(
                    "DELETE FROM records WHERE substr(kind, 1, ?) = ?",
                    (len(prefix), prefix),
                )
            self.connection.execute("DELETE FROM records WHERE kind='project' AND id=?", (project_id,))
            self.connection.execute(
                "INSERT OR REPLACE INTO records(kind,id,body) VALUES (?,?,?)",
                ("state", "view", view.model_dump_json()),
            )

    def all(self, kind: str, model: type[Model]) -> list[Model]:
        rows = self.connection.execute("SELECT body FROM records WHERE kind=? ORDER BY rowid DESC", (self.prefix + kind,))
        return [model.model_validate_json(row[0]) for row in rows]

    def one(self, kind: str, key: str, model: type[Model]) -> Model | None:
        row = self.connection.execute("SELECT body FROM records WHERE kind=? AND id=?", (self.prefix + kind, key)).fetchone()
        return model.model_validate_json(row[0]) if row else None

    def _session_dir(self, session_id: str) -> Path:
        return self.root / "sessions" / session_id

    def _append_line(self, session_id: str, filename: str, line: str) -> None:
        # JSONL 每一行保存一份 JSON，例如一帧遥测。追加时只写新的一行，回放时按顺序读取。
        folder = self._session_dir(session_id)
        folder.mkdir(parents=True, exist_ok=True)
        with (folder / filename).open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")

    def append_sample(self, session_id: str, sample: ReplaySample) -> None:
        self._append_line(session_id, "telemetry.jsonl", sample.model_dump_json())

    def append_observation(self, session_id: str, observation: dict) -> None:
        self._append_line(session_id, "observations.jsonl", json.dumps(observation, ensure_ascii=False))

    def save_session_json(self, session_id: str, filename: str, value: BaseModel) -> None:
        folder = self._session_dir(session_id)
        folder.mkdir(parents=True, exist_ok=True)
        self.write_json(folder / filename, value.model_dump(mode="json"))

    def save_session_description(self, session: Session) -> None:
        self.save_session_json(session.id, "session.json", session)

    def frame_path(self, session_id: str, index: int) -> Path:
        return self._session_dir(session_id) / "frames" / f"{index:06}.jpg"

    def write_frame(self, session_id: str, index: int, jpeg: bytes) -> None:
        self._write_binary(self.frame_path(session_id, index), jpeg)

    def _complete_sample_lines(self, session_id: str) -> Iterator[bytes]:
        """回放和异常退出恢复共享同一边界。末尾没有换行的记录可能只写了一半。"""
        path = self._session_dir(session_id) / "telemetry.jsonl"
        try:
            handle = path.open("rb")
        except FileNotFoundError:
            return
        # 在 UTF-8 解码前判断换行，避免末尾残留的半个汉字使前面的完整采样也无法读取。
        with handle:
            for line in handle:
                if not line.endswith(b"\n"):
                    break
                yield line

    def read_samples(self, session_id: str, limit: int = REPLAY_SAMPLE_LIMIT) -> tuple[list[ReplaySample], bool]:
        """仅在还存在下一条完整采样时标记截断，限制单次回放传给网页的数据量。"""
        samples = []
        for line in self._complete_sample_lines(session_id):
            if len(samples) == limit:
                return samples, True
            samples.append(ReplaySample.model_validate_json(line))
        return samples, False

    def count_samples(self, session_id: str) -> int:
        return sum(1 for _ in self._complete_sample_lines(session_id))

    @staticmethod
    def write_json(path: Path, content: dict) -> None:
        # 在同一目录写临时文件，写完后替换正式文件，避免留下半份 JSON。
        temporary = path.with_suffix(".tmp")
        temporary.write_text(json.dumps(content, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(path)

    def payload_path(self, artifact_id: str) -> Path:
        return self.root / "artifacts" / artifact_id / "payload.bin"

    def write_payload(self, artifact_id: str, content: bytes) -> str:
        self._write_binary(self.payload_path(artifact_id), content)
        return hashlib.sha256(content).hexdigest()

    @staticmethod
    def _write_binary(path: Path, content: bytes) -> None:
        """先写同目录临时文件，再发布完整的图像或二进制产物。"""
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(".tmp")
        temporary.write_bytes(content)
        temporary.replace(path)

    def payload_matches(self, artifact_id: str, expected_hash: str) -> bool:
        path = self.payload_path(artifact_id)
        return path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == expected_hash

    def close(self) -> None:
        self.connection.close()
