import {
  Bot,
  CalendarDays,
  ChevronDown,
  Menu,
  PanelLeftClose,
  Plus,
  Square,
} from "lucide-react";
import type { Workspace } from "../../api/client";
import type { Action, PageProps } from "../types";
import { isJobPending } from "../workspaceSelectors";

type Props = {
  data: Workspace | null;
  act: Action;
  busy: boolean;
  sidebarOpen: boolean;
  toggleSidebar: () => void;
  openJobs: () => void;
  openAgent: () => void;
  showProjects: PageProps["showProjects"];
};

export function Topbar({
  data,
  act,
  busy,
  sidebarOpen,
  toggleSidebar,
  openJobs,
  openAgent,
  showProjects,
}: Props) {
  const pendingJobs = data?.jobs.filter(isJobPending).length ?? 0;
  const project = data?.projects.find((item) => item.id === data.view.project_id);

  // 软件停止需要能在其他命令处理期间提交，因此不使用 busy 禁用它。
  return (
    <header className="topbar">
      <div className="topbar-context">
        <button
          className="mobile-menu icon-button"
          aria-label="展开导航"
          onClick={toggleSidebar}
        >
          {sidebarOpen ? <PanelLeftClose size={20} /> : <Menu size={20} />}
        </button>
        <div className="header-field header-project-field">
          <button
            type="button"
            className="header-select button primary header-create-project"
            aria-label="创建新工程"
            title="创建新工程"
            disabled={!data || busy}
            onClick={() => showProjects("create")}
          >
            <Plus size={17} aria-hidden="true" />
            <span>创建新工程</span>
          </button>
          <button
            type="button"
            className="header-select header-open-project"
            aria-label="打开已有工程"
            title={project?.name ?? "打开已有工程"}
            disabled={!data || busy}
            onClick={() => showProjects("open")}
          >
            <span>{project?.name ?? "未打开工程"}</span>
            <ChevronDown size={15} aria-hidden="true" />
          </button>
        </div>
        {project?.profile && (
          <>
            <i />
            <div className="header-field header-field-profile">
              <span>构型</span>
              <a className="header-select" href="#recognition">
                {data?.project_ready ? "已核对" : "待核对"}
              </a>
            </div>
          </>
        )}
      </div>
      <div className="topbar-actions">
        <button aria-label="作业" onClick={openJobs}>
          <CalendarDays size={22} />
          <span>作业</span>
          {pendingJobs > 0 && <b>{pendingJobs}</b>}
        </button>
        <button aria-label="Agent" onClick={openAgent}>
          <Bot size={24} />
          <span>Agent</span>
        </button>
        <button
          className="stop-button"
          disabled={!data}
          onClick={() => void act("/control/stop")}
        >
          <Square size={13} fill="currentColor" />
          软件停止
        </button>
      </div>
    </header>
  );
}
