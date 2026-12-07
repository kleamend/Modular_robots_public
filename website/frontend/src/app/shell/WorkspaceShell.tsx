import { Suspense, useEffect, useState } from "react";
import { ArrowUpRight, LoaderCircle, ShieldCheck } from "lucide-react";
import { navigation, type PageId } from "../navigation";
import type { PageProps } from "../types";
import { Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";
import { AgentDrawer, JobsDrawer } from "./WorkspaceDrawers";

export function WorkspaceShell({ page, ...props }: PageProps & { page: PageId }) {
  const { data, act, busy, s100, notify, showProjects } = props;
  const projectId = data.view.project_id;
  const homeDraftMode = page === "configuration"
    && Boolean(sessionStorage.getItem("configuration-urdf-draft"));
  const current = navigation.find((entry) => entry.id === page) ?? navigation[0];
  const Page = current.component;
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [drawer, setDrawer] = useState<"jobs" | "agent" | null>(null);

  useEffect(() => {
    // 抽屉和侧栏是当前浏览器的临时界面状态。共享页面或工程变更后，关闭旧页面的面板。
    setSidebarOpen(false);
    setDrawer(null);
  }, [page, projectId]);

  const closeDrawer = () => setDrawer(null);

  return (
    <div className={`app-shell ${sidebarOpen ? "sidebar-open" : ""}`}>
      <Sidebar pageId={current.id} hasProject={Boolean(projectId)} homeDraftMode={homeDraftMode} s100={s100} />
      {sidebarOpen && (
        <button className="sidebar-backdrop" aria-label="收起导航" onClick={() => setSidebarOpen(false)} />
      )}
      <div className="main-shell">
        <Topbar
          data={data}
          act={act}
          busy={busy}
          sidebarOpen={sidebarOpen}
          toggleSidebar={() => setSidebarOpen((open) => !open)}
          openJobs={() => setDrawer("jobs")}
          openAgent={() => setDrawer("agent")}
          showProjects={showProjects}
        />
        {(data.telemetry.stop_latched || (data.telemetry.mode !== "live" && s100.snapshot?.servo?.stop_latched)) && (
          <div className="stop-banner">
            <ShieldCheck size={16} />
            软件停止已锁定。
            <button className="text-link" onClick={() => void act("/control/release")}>
              解除软件停止 <ArrowUpRight size={14} />
            </button>
          </div>
        )}
        {/* key 包含工程 ID。同一页切换工程时，React 会重新建立页面表单和临时选择。 */}
        <main key={`${current.id}:${projectId ?? ""}`} className={`page-${current.id}`}>
          <Suspense fallback={
            <div className="empty">
              <LoaderCircle className="spinning" size={25} />
              <p>正在加载页面</p>
            </div>
          }>
            <Page {...props} />
          </Suspense>
        </main>
      </div>
      {drawer === "jobs" && <JobsDrawer jobs={data.jobs} close={closeDrawer} />}
      {drawer === "agent" && <AgentDrawer notify={notify} close={closeDrawer} />}
    </div>
  );
}
