"""公开工作台的模拟与工程接口。"""

import asyncio
from collections.abc import Callable
from typing import Annotated
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, Request, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse

from .contracts import (
    CreateProjectRequest, DatasetRequest, Diagnostic, Health, JobRequest, NavigationRequest,
    ProfileRequest, RecordingAnnotation, Replay, Settings, TargetRequest, TaskRequest,
    Telemetry, ValidationResult, Workspace,
)
from .displays import is_local_display
from .domain import DomainError
from .service import ConsoleService


router = APIRouter()
WORKSPACE_PUSH_INTERVAL_S = 0.4


def service(request: Request) -> ConsoleService:
    return request.app.state.service


# Depends(service) 告诉 FastAPI 如何获得 svc 参数。每次请求都从 app.state 取出同一个业务服务，
# 因此识别、控制和部署操作看到的是同一份状态。
Service = Annotated[ConsoleService, Depends(service)]


async def domain_error(_request: Request, error: DomainError):
    return JSONResponse(status_code=error.status, content={"code": error.code, "message": error.message})

async def invalid_request(_request: Request, error: RequestValidationError):
    messages = [f"{'.'.join(str(part) for part in item['loc'])} {item['msg']}" for item in error.errors()[:5]]
    return JSONResponse(status_code=422, content={"code": "invalid_request", "message": "，".join(messages)})

@router.get("/api/v1/health", response_model=Health, tags=["system"])
async def health(request: Request):
    if any(worker.done() for worker in request.app.state.workers):
        return JSONResponse(status_code=503, content={"code": "runtime_failed", "message": "运行循环已停止，请检查服务日志。"})
    return Health(mode="live" if request.app.state.service.live_telemetry else "simulated")

@router.get("/api/v1/workspace", response_model=Workspace, tags=["workspace"])
async def workspace(svc: Service):
    async with svc.lock:
        return svc.snapshot()

@router.get("/api/v1/telemetry", response_model=Telemetry, tags=["device"])
async def telemetry(svc: Service):
    async with svc.lock:
        return svc.telemetry()


async def mutate(svc: ConsoleService, operation: Callable, *args, request: Request | None = None) -> Workspace:
    # 在同一把锁内校验工程上下文、执行命令，再生成响应快照。
    # 如果先校验再等锁，两个屏幕同时操作时，另一个请求可能已切换到别的工程。
    # 后端切换工程或确认新绑定时会更新 context_id，迟到的旧指令会在这里被拒绝。
    async with svc.lock:
        if request is not None:
            require_workspace_context(svc, request)
        operation(*args)
        return svc.snapshot()


def require_workspace_context(svc: ConsoleService, request: Request) -> None:
    context_id = request.headers.get("X-Workspace-Context")
    if (svc.project or context_id is not None) and context_id != svc.context_id:
        raise DomainError("workspace_changed", "当前工程或舵机映射已变化，请查看同步后的状态再操作。")


@router.put("/api/v1/workspace/navigation", response_model=Workspace, tags=["workspace"])
async def navigate(body: NavigationRequest, request: Request, svc: Service):
    return await mutate(svc, svc.navigate, body, request=request)


@router.post("/api/v1/projects", response_model=Workspace, tags=["workspace"])
async def create_project(body: CreateProjectRequest, request: Request, svc: Service):
    return await mutate(svc, svc.create_project, body, request=request)

@router.post("/api/v1/projects/{project_id}/open", response_model=Workspace, tags=["workspace"])
async def open_project(project_id: str, request: Request, svc: Service):
    return await mutate(svc, svc.open_project, project_id, request=request)

@router.delete("/api/v1/projects/{project_id}", response_model=Workspace, tags=["workspace"])
async def delete_project(project_id: str, request: Request, svc: Service):
    return await mutate(svc, svc.delete_project, project_id, request=request)

@router.post("/api/v1/device/profile", response_model=Workspace, tags=["device"])
async def profile(body: ProfileRequest, request: Request, svc: Service):
    return await mutate(svc, svc.switch_profile, body.profile, request=request)

@router.post("/api/v1/control/targets", response_model=Workspace, tags=["control"])
async def targets(body: TargetRequest, request: Request, svc: Service):
    return await mutate(svc, svc.command, body.assembly_version, body.positions_rad, body.complete_move, request=request)

@router.post("/api/v1/control/stop", response_model=Workspace, tags=["control"])
async def stop(svc: Service):
    # 模拟停止可立即执行，无需等待浏览器同步工程上下文。
    return await mutate(svc, svc.stop)


@router.post("/api/v1/control/release", response_model=Workspace, tags=["control"])
async def release(request: Request, svc: Service):
    return await mutate(svc, svc.release_stop, request=request)

@router.post("/api/v1/tasks/run", response_model=Workspace, tags=["tasks"])
async def run_task(body: TaskRequest, request: Request, svc: Service):
    return await mutate(svc, svc.run_task, body.kind, body.assembly_version, request=request)


@router.post("/api/v1/tasks/stop", response_model=Workspace, tags=["tasks"])
async def stop_task(request: Request, svc: Service):
    return await mutate(svc, svc.stop_task, request=request)


@router.get("/api/v1/sessions/{session_id}/replay", response_model=Replay, tags=["data"])
async def replay(session_id: str, svc: Service):
    async with svc.lock:
        return svc.replay(session_id)


@router.post("/api/v1/sessions/start", response_model=Workspace, tags=["data"])
async def start_recording(request: Request, svc: Service):
    return await mutate(svc, svc.start_recording, request=request)


@router.post("/api/v1/sessions/{session_id}/stop", response_model=Workspace, tags=["data"])
async def stop_recording(session_id: str, request: Request, svc: Service):
    return await mutate(svc, svc.stop_recording, session_id, request=request)


@router.get("/api/v1/sessions/{session_id}/frames/{index}", response_class=FileResponse, tags=["data"])
async def replay_frame(session_id: str, index: int, svc: Service):
    async with svc.lock:
        path = svc.recordings.frame(session_id, index)
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.put("/api/v1/sessions/{session_id}/occlusion", response_model=Workspace, tags=["data"])
async def annotate_recording(session_id: str, body: RecordingAnnotation, request: Request, svc: Service):
    return await mutate(svc, svc.mark_recording_occlusion, session_id, body.index, body.occluded, request=request)

@router.post("/api/v1/datasets", response_model=Workspace, tags=["data"])
async def dataset(body: DatasetRequest, request: Request, svc: Service):
    return await mutate(svc, svc.create_dataset, body.session_ids, request=request)

@router.post("/api/v1/jobs", response_model=Workspace, tags=["jobs"])
async def job(body: JobRequest, request: Request, svc: Service):
    return await mutate(svc, svc.create_job, body, request=request)


@router.post("/api/v1/jobs/{job_id}/cancel", response_model=Workspace, tags=["jobs"])
async def cancel_job(job_id: str, request: Request, svc: Service):
    return await mutate(svc, svc.cancel_job, job_id, request=request)

@router.get("/api/v1/artifacts/{artifact_id}/validate", response_model=ValidationResult, tags=["deployment"])
async def validate(artifact_id: str, svc: Service):
    async with svc.lock:
        return svc.validate_artifact(artifact_id)

@router.post("/api/v1/artifacts/{artifact_id}/activate", response_model=Workspace, tags=["deployment"])
async def activate(artifact_id: str, request: Request, svc: Service):
    return await mutate(svc, svc.activate, artifact_id, request=request)

@router.post("/api/v1/deployment/rollback", response_model=Workspace, tags=["deployment"])
async def rollback(request: Request, svc: Service):
    return await mutate(svc, svc.rollback, request=request)

@router.put("/api/v1/settings", response_model=Workspace, tags=["system"])
async def settings(body: Settings, request: Request, svc: Service):
    return await mutate(svc, svc.update_settings, body, request=request)


@router.get("/api/v1/diagnostics", response_model=list[Diagnostic], tags=["agent"])
async def diagnostics(svc: Service):
    async with svc.lock:
        return svc.diagnostics()

@router.websocket("/ws/v1/workspace")
async def stream(websocket: WebSocket):
    origin = websocket.headers.get("origin")
    if origin and urlparse(origin).hostname != websocket.url.hostname:
        await websocket.close(code=1008)
        return
    await websocket.accept()
    svc = websocket.app.state.service
    host = websocket.client.host if websocket.client else ""
    server = websocket.scope.get("server")
    local = is_local_display(host, server[0] if server else None)
    svc.displays.connected(local)
    try:
        while True:
            async with svc.lock:
                snapshot = svc.snapshot().model_dump(mode="json")
            # 在锁内复制一份可转成 JSON 的快照，随后释放锁再发包。
            # 浏览器接收较慢时，后台控制和其他请求仍可更新状态。
            await websocket.send_json(snapshot)
            await asyncio.sleep(WORKSPACE_PUSH_INTERVAL_S)
    except (WebSocketDisconnect, OSError):
        pass
    finally:
        svc.displays.disconnected(local)
