"""业务层共用的错误、标识和时间格式。"""

from datetime import datetime, timezone
from typing import TypeVar
from uuid import uuid4


Record = TypeVar("Record")


class DomainError(Exception):
    """操作不符合业务规则，由 HTTP 层转换成统一的错误响应。"""

    def __init__(self, code: str, message: str, status: int = 409):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def now() -> str:
    # 绝对时间用于展示和排序。控制间隔、记录时长使用单调时钟。
    return datetime.now(timezone.utc).isoformat()


def identifier(prefix: str) -> str:
    return f"{prefix}-{uuid4().hex}"


def require_record(collection: dict[str, Record], key: str) -> Record:
    """在接收用户提供的记录 ID 时检查一次，内部引用可以直接按 ID 读取。"""
    try:
        return collection[key]
    except KeyError as error:
        raise DomainError("not_found", "请求的记录不存在。", 404) from error
