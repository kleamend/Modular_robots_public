from pathlib import Path
import sys

# 启动脚本以 backend 为工作目录，和从仓库根目录启动时共用同一套 Agent。
repository_root = str(Path(__file__).resolve().parents[3])
if repository_root not in sys.path:
    sys.path.append(repository_root)
