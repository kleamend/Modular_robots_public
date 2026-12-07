import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.contracts import AgentProviderSettings, LegacyProjectState, Settings
from app.main import create_app
from app.robots import make_robot
from app.storage import Store


class ProjectDeletionTests(unittest.TestCase):
    def test_deleting_inactive_project_preserves_current_project_and_global_settings(self):
        with TemporaryDirectory() as runtime, patch.dict("os.environ", {"ROBOT_ADAPTER": "mock"}):
            app = create_app(Path(runtime))
            with TestClient(app) as client:
                alpha = client.post("/api/v1/projects", json={"name": "alpha"}).json()
                alpha_id = alpha["view"]["project_id"]
                beta = client.post(
                    "/api/v1/projects", json={"name": "beta"},
                    headers={"X-Workspace-Context": alpha["context_id"]},
                ).json()
                beta_id = beta["view"]["project_id"]

                service = app.state.service
                def seed_project_and_global_settings():
                    alpha_store = service.catalog.project_store(service.catalog.find(alpha_id))
                    alpha_store.put("state", "robot", service.robot)
                    service.root_store.put("state", "agent_providers", AgentProviderSettings())
                    service.root_store.put("state", "settings", Settings(project_name="保留的全局设置"))

                client.portal.call(seed_project_and_global_settings)
                project_file = Path(runtime) / "projects" / alpha_id / "vision" / "captures" / "sample.json"
                project_file.parent.mkdir(parents=True)
                project_file.write_text("project data", encoding="utf-8")

                response = client.delete(
                    f"/api/v1/projects/{alpha_id}",
                    headers={"X-Workspace-Context": beta["context_id"]},
                )

                self.assertEqual(response.status_code, 200, response.text)
                workspace = response.json()
                self.assertEqual(workspace["view"]["project_id"], beta_id)
                self.assertIn(beta_id, [project["id"] for project in workspace["projects"]])
                self.assertNotIn(alpha_id, [project["id"] for project in workspace["projects"]])
                self.assertFalse((Path(runtime) / "projects" / alpha_id).exists())
                settings, providers = client.portal.call(lambda: (
                    service.root_store.one("state", "settings", Settings),
                    service.root_store.one("state", "agent_providers", AgentProviderSettings),
                ))
                self.assertEqual(settings.project_name, "保留的全局设置")
                self.assertIsNotNone(providers)

    def test_deleting_current_project_returns_home_and_invalidates_old_context(self):
        with TemporaryDirectory() as runtime, patch.dict("os.environ", {"ROBOT_ADAPTER": "mock"}):
            app = create_app(Path(runtime))
            with TestClient(app) as client:
                created = client.post("/api/v1/projects", json={"name": "active"}).json()
                project_id = created["view"]["project_id"]
                response = client.delete(
                    f"/api/v1/projects/{project_id}",
                    headers={"X-Workspace-Context": created["context_id"]},
                )

                self.assertEqual(response.status_code, 200, response.text)
                workspace = response.json()
                self.assertEqual(workspace["view"]["page"], "home")
                self.assertEqual(workspace["view"]["dialog"], "open")
                self.assertIsNone(workspace["view"]["project_id"])
                self.assertNotEqual(workspace["context_id"], created["context_id"])
                self.assertNotIn(project_id, [project["id"] for project in workspace["projects"]])
                stale = client.post(
                    f"/api/v1/projects/{project_id}/open",
                    headers={"X-Workspace-Context": created["context_id"]},
                )
                self.assertEqual(stale.status_code, 409)

    def test_active_export_prevents_deletion_and_can_be_retried(self):
        with TemporaryDirectory() as runtime, patch.dict("os.environ", {"ROBOT_ADAPTER": "mock"}):
            app = create_app(Path(runtime))
            with TestClient(app) as client:
                created = client.post("/api/v1/projects", json={"name": "exporting"}).json()
                project_id = created["view"]["project_id"]
                job = Path(runtime) / "projects" / project_id / "vision" / "captures" / "sample" / "job.json"
                job.parent.mkdir(parents=True)
                job.write_text(json.dumps({"state": "running"}), encoding="utf-8")

                blocked = client.delete(
                    f"/api/v1/projects/{project_id}",
                    headers={"X-Workspace-Context": created["context_id"]},
                )
                self.assertEqual(blocked.status_code, 409)
                self.assertEqual(blocked.json()["code"], "project_export_active")
                self.assertTrue(job.is_file())

                job.write_text(json.dumps({"state": "failed"}), encoding="utf-8")
                deleted = client.delete(
                    f"/api/v1/projects/{project_id}",
                    headers={"X-Workspace-Context": created["context_id"]},
                )
                self.assertEqual(deleted.status_code, 200, deleted.text)

    def test_deleting_legacy_project_does_not_register_it_again_on_restart(self):
        with TemporaryDirectory() as runtime, patch.dict("os.environ", {"ROBOT_ADAPTER": "mock"}):
            root = Path(runtime)
            store = Store(root)
            store.put("state", "robot", make_robot("arm"))
            store.put("state", "settings", Settings(project_name="全局名称"))
            store.put("state", "agent_providers", AgentProviderSettings())
            store.close()
            (root / "sessions" / "old-session").mkdir(parents=True)
            (root / "sessions" / "old-session" / "session.json").write_text("{}", encoding="utf-8")
            (root / "artifacts" / "old-artifact").mkdir(parents=True)
            (root / "projects" / "legacy" / "vision" / "captures").mkdir(parents=True)

            app = create_app(root)
            with TestClient(app) as client:
                workspace = client.get("/api/v1/workspace").json()
                self.assertEqual([project["id"] for project in workspace["projects"]], ["legacy"])
                deleted = client.delete(
                    "/api/v1/projects/legacy",
                    headers={"X-Workspace-Context": workspace["context_id"]},
                )
                self.assertEqual(deleted.status_code, 200, deleted.text)
                self.assertFalse((root / "sessions").exists())
                self.assertFalse((root / "artifacts").exists())

            restarted = create_app(root)
            with TestClient(restarted) as client:
                workspace = client.get("/api/v1/workspace").json()
                self.assertEqual(workspace["projects"], [])
                marker, settings, providers = client.portal.call(lambda: (
                    restarted.state.service.root_store.one("state", "legacy_project", LegacyProjectState),
                    restarted.state.service.root_store.one("state", "settings", Settings),
                    restarted.state.service.root_store.one("state", "agent_providers", AgentProviderSettings),
                ))
                self.assertTrue(marker.deleted)
                self.assertEqual(settings.project_name, "全局名称")
                self.assertIsNotNone(providers)

    def test_active_legacy_recording_blocks_delete_without_a_selected_project(self):
        with TemporaryDirectory() as runtime, patch.dict("os.environ", {"ROBOT_ADAPTER": "mock"}):
            root = Path(runtime)
            store = Store(root)
            store.put("state", "robot", make_robot("arm"))
            store.close()
            app = create_app(root)
            with TestClient(app) as client:
                workspace = client.get("/api/v1/workspace").json()
                self.assertIsNone(workspace["view"]["project_id"])
                client.portal.call(
                    app.state.service.recordings.begin,
                    "task",
                    "临时录制",
                    app.state.service.robot,
                )

                blocked = client.delete(
                    "/api/v1/projects/legacy",
                    headers={"X-Workspace-Context": workspace["context_id"]},
                )
                self.assertEqual(blocked.status_code, 409)
                self.assertEqual(blocked.json()["code"], "project_recording")


if __name__ == "__main__":
    unittest.main()
