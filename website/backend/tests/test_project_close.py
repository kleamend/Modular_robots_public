from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import create_app


class ProjectCloseTests(unittest.TestCase):
    def test_home_to_workbench_can_close_project_without_deleting_it(self):
        with TemporaryDirectory() as runtime, patch.dict("os.environ", {"ROBOT_ADAPTER": "mock"}):
            app = create_app(Path(runtime))
            with TestClient(app) as client:
                created = client.post("/api/v1/projects", json={"name": "Close test"})
                self.assertEqual(created.status_code, 200, created.text)
                workspace = created.json()
                project_id = workspace["view"]["project_id"]
                self.assertIsNotNone(project_id)

                closed = client.put("/api/v1/workspace/navigation", headers={
                    "X-Workspace-Context": workspace["context_id"],
                }, json={"page": "workbench", "close_project": True})
                self.assertEqual(closed.status_code, 200, closed.text)
                body = closed.json()
                self.assertIsNone(body["view"]["project_id"])
                self.assertEqual(body["view"]["page"], "workbench")
                self.assertIn(project_id, [project["id"] for project in body["projects"]])

                denied = client.put("/api/v1/workspace/navigation", headers={
                    "X-Workspace-Context": body["context_id"],
                }, json={"page": "recognition"})
                self.assertEqual(denied.status_code, 409, denied.text)

                opened = client.post(f"/api/v1/projects/{project_id}/open", headers={
                    "X-Workspace-Context": body["context_id"],
                })
                self.assertEqual(opened.status_code, 200, opened.text)
                self.assertEqual(opened.json()["view"]["project_id"], project_id)

                kept = client.put("/api/v1/workspace/navigation", headers={
                    "X-Workspace-Context": opened.json()["context_id"],
                }, json={"page": "workbench"})
                self.assertEqual(kept.status_code, 200, kept.text)
                self.assertEqual(kept.json()["view"]["project_id"], project_id)


if __name__ == "__main__":
    unittest.main()
