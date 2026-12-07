"""将公开工作台的运行时 API 契约输出到标准输出。"""

import json

from app.main import create_app

if __name__ == "__main__":
    print(json.dumps(create_app().openapi(), ensure_ascii=False, indent=2))
