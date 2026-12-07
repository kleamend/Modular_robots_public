from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import create_app


class PublicWorkbenchTests(unittest.TestCase):
    def test_simulated_project_can_submit_job(self):
        with TemporaryDirectory() as runtime, TestClient(create_app(Path(runtime))) as client:
            created = client.post("/api/v1/projects", json={"name": "Training navigation"})
            self.assertEqual(created.status_code, 200, created.text)
            headers = {"X-Workspace-Context": created.json()["context_id"]}
            destination = client.put("/api/v1/workspace/navigation", headers=headers, json={"page": "tasks"})
            self.assertEqual(destination.status_code, 200, destination.text)
            self.assertEqual(destination.json()["view"]["page"], "assets")
            queued = client.post("/api/v1/jobs", headers=headers, json={
                "kind": "program", "request_id": "training-navigation-test",
            })
            self.assertEqual(queued.status_code, 200, queued.text)
            self.assertEqual(len(queued.json()["jobs"]), 1)

    def test_simulation_does_not_switch_to_hardware(self):
        with TemporaryDirectory() as runtime, patch.dict("os.environ", {"ROBOT_ADAPTER": "s100"}):
            with TestClient(create_app(Path(runtime))) as client:
                self.assertEqual(client.get("/api/v1/health").json()["mode"], "simulated")
                self.assertEqual(client.get("/api/v1/s100/status").status_code, 404)
                self.assertEqual(client.post("/api/v1/control/s100-servo").status_code, 404)
                workspace = client.get("/api/v1/workspace").json()
                headers = {"X-Workspace-Context": workspace["context_id"]}
                running = client.post("/api/v1/tasks/run", headers=headers, json={
                    "kind": "marker_follow", "assembly_version": workspace["robot"]["assembly_version"],
                })
                self.assertEqual(running.status_code, 200, running.text)
                self.assertEqual(running.json()["simulated_task"], "marker_follow")
                stopped = client.post("/api/v1/tasks/stop", headers=headers)
                self.assertEqual(stopped.status_code, 200, stopped.text)
                self.assertIsNone(stopped.json()["simulated_task"])
                self.assertEqual(stopped.json()["sessions"][0]["status"], "completed")
