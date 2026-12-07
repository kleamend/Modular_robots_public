"""启动本地公开工作台，设备数据由模拟适配器提供。"""

import asyncio
import os
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .adapters import MockCloud, MockDevice, MockIMU, MockModelRuntime, MockVision
from .contracts import ErrorDetail
from .domain import DomainError
from .routes import domain_error, invalid_request, router
from .service import ConsoleService
from .storage import Store


WEBSITE_ROOT = Path(__file__).resolve().parents[2]


def create_app(data_dir: Path | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        root = data_dir or Path(os.environ.get("ROBOT_DATA_DIR", WEBSITE_ROOT / "runtime"))
        store = Store(root)
        try:
            service = ConsoleService(store, MockDevice(), MockVision(), MockIMU(), MockCloud(), MockModelRuntime())
        except Exception:
            store.close()
            raise
        app.state.service = service
        worker = asyncio.create_task(service.run(), name="workspace")
        app.state.workers = [worker]
        try:
            yield
        finally:
            worker.cancel()
            try:
                with suppress(asyncio.CancelledError):
                    await worker
            finally:
                service.shutdown()

    app = FastAPI(
        title="ROBOCRAFT · 拼好机公开工作台 API", version="1.0.0", lifespan=lifespan,
        docs_url="/api/docs", redoc_url="/api/redoc", openapi_url="/api/openapi.json",
        responses={409: {"model": ErrorDetail}, 404: {"model": ErrorDetail}, 422: {"model": ErrorDetail}},
    )
    app.add_exception_handler(DomainError, domain_error)
    app.add_exception_handler(RequestValidationError, invalid_request)
    app.include_router(router)

    frontend = WEBSITE_ROOT / "frontend" / "dist"
    if frontend.is_dir():
        app.mount("/assets", StaticFiles(directory=frontend / "assets"), name="assets")

        @app.get("/", include_in_schema=False)
        async def index():
            return FileResponse(frontend / "index.html")
    return app


app = create_app()
