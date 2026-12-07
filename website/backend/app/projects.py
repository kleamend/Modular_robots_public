"""管理全局工程目录和两个浏览器共享的页面状态。"""

import logging
import os
import shutil
import tempfile
from pathlib import Path

from .contracts import CreateProjectRequest, Job, LegacyProjectState, NavigationRequest, PageId, Project, RobotDescription, Session, WorkspaceView
from .domain import DomainError, identifier, now, require_record
from .robots import make_robot
from .storage import Store

LEGACY_PROJECT = "legacy"
logger = logging.getLogger(__name__)


class ProjectCatalog:
    """工程摘要保存在全局目录，构型和录制通过工程专属 Store 访问。"""

    def __init__(self, store: Store):
        self.store = store
        self.projects = {project.id: project for project in store.all("project", Project)}
        self.view = store.one("state", "view", WorkspaceView) or WorkspaceView(page="home")
        self._register_legacy_project()
        self._restore_safe_view()

    def _restore_safe_view(self) -> None:
        # 进程重启会清除本次实物绑定确认，回到对应的准备页面。
        if self.current and self.view.page == "twin":
            page = "configuration" if self.current.vision_configured else "recognition"
            self.view = self.view.model_copy(update={"page": page})

    def _legacy_robot(self) -> RobotDescription | None:
        # 优先复用旧工作空间的构型，再尝试会话自带的快照。只有工程确实有旧作业时才使用默认构型。
        robot = self.store.one("state", "robot", RobotDescription)
        if robot is not None:
            return robot
        sessions = self.store.all("session", Session)
        if sessions:
            return sessions[0].robot
        return make_robot("arm") if self.store.all("job", Job) else None

    def _register_legacy_project(self) -> None:
        """给旧数据登记一个工程入口，沿用原构型 ID 和文件目录。"""
        if LEGACY_PROJECT in self.projects or (
            self.store.one("state", "legacy_project", LegacyProjectState) or LegacyProjectState()
        ).deleted:
            return
        robot = self._legacy_robot()
        if robot is None:
            return
        stamp = now()
        project = Project(
            id=LEGACY_PROJECT,
            name=robot.name,
            note="此前工作台保存的记录",
            profile=robot.profile,
            created_at=stamp,
            last_opened_at=stamp,
        )
        self.store.put_many([("project", project.id, project), ("state", "robot", robot)])
        self.projects[project.id] = project

    @property
    def current(self) -> Project | None:
        return self.projects.get(self.view.project_id or "")

    def ordered(self) -> list[Project]:
        return sorted(self.projects.values(), key=lambda project: project.last_opened_at, reverse=True)

    def project_store(self, project: Project | None) -> Store:
        # 初始工作台和旧工程沿用根存储。正规工程共享数据库，使用独立的索引前缀和文件目录。
        if project is None or project.id == LEGACY_PROJECT:
            return self.store
        return self.store.for_project(project.id)

    def draft(self, request: CreateProjectRequest) -> Project:
        stamp = now()
        return Project(
            id=identifier("project"),
            name=request.name,
            note=request.note.strip(),
            created_at=stamp,
            last_opened_at=stamp,
        )

    def find(self, project_id: str) -> Project:
        return require_record(self.projects, project_id)

    def navigate(self, request: NavigationRequest) -> bool:
        """保存页面、弹窗及选中项。返回值表示快照是否需要提高 revision。"""
        # 工程选择只属于「打开工程」弹窗。浏览页面时不应持久化上一次弹窗的选中项。
        selection = request.selection if request.dialog == "open" else None
        if selection is not None:
            self.find(selection)
        view = WorkspaceView(
            page=request.page,
            dialog=request.dialog,
            selection=selection,
            project_id=self.view.project_id,
        )
        if view == self.view:
            return False
        self.store.put("state", "view", view)
        self.view = view
        return True

    def close_project(self) -> bool:
        """保留工程记录，只清除当前选择，回到无工程的设备视图。"""
        if self.view.project_id is None:
            return False
        self.view = self.view.model_copy(update={"project_id": None})
        self.store.put("state", "view", self.view)
        return True

    def enter(self, project: Project, page: PageId) -> None:
        view = WorkspaceView(page=page, project_id=project.id)
        # 工程记录和当前页面一并提交。下次启动时，页面引用的工程也已经存在。
        self.store.put_many([("project", project.id, project), ("state", "view", view)])
        self.accept_saved(project, view)

    def accept_saved(self, project: Project, view: WorkspaceView) -> None:
        """数据库提交完成后，更新内存里的工程摘要和共享页面。"""
        self.projects[project.id] = project
        self.view = view

    def delete(self, project_id: str, *, return_home: bool = False) -> Project:
        """先隔离工程文件，再原子删除索引，数据库失败时恢复目录。"""
        project = self.find(project_id)
        view = self.view
        if view.project_id == project_id or return_home:
            view = WorkspaceView(page="home", dialog="open")
        elif view.dialog == "open" and view.selection == project_id:
            view = view.model_copy(update={"selection": None})

        sources = self._delete_sources(project_id)
        staging = Path(tempfile.mkdtemp(prefix=".project-delete-", dir=self.store.root))
        moved: list[tuple[Path, Path]] = []
        try:
            for index, source in enumerate(sources):
                if source.exists():
                    target = staging / str(index)
                    os.replace(source, target)
                    moved.append((source, target))
            self.store.delete_project_records(project_id, view, legacy=project_id == LEGACY_PROJECT)
        except Exception:
            for source, target in reversed(moved):
                if target.exists():
                    source.parent.mkdir(parents=True, exist_ok=True)
                    os.replace(target, source)
            shutil.rmtree(staging, ignore_errors=True)
            raise

        self.projects.pop(project_id, None)
        self.view = view
        try:
            shutil.rmtree(staging)
        except OSError:
            logger.exception("工程已从目录删除，但隔离文件清理失败：%s", project_id)
        return project

    def _delete_sources(self, project_id: str) -> list[Path]:
        root = self.store.root.resolve()
        if project_id == LEGACY_PROJECT:
            candidates = [root / "sessions", root / "artifacts", root / "projects" / LEGACY_PROJECT]
        else:
            candidates = [root / "projects" / project_id]

        for candidate in candidates:
            if candidate.is_symlink():
                raise DomainError("project_path_unsafe", "工程目录包含符号链接，已停止删除以保护目录外的数据。")
            resolved = candidate.resolve()
            if resolved.parent != candidate.parent.resolve() or root not in resolved.parents:
                raise DomainError("project_path_unsafe", "工程目录超出运行数据根目录，已停止删除。")
        return candidates
