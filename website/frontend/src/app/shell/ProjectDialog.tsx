import { useEffect, useRef, useState, type FormEvent } from "react";
import { Box, Trash2, X } from "lucide-react";
import type { Workspace } from "../../api/client";
import type { Action } from "../types";
import { formatTime } from "../../components/ui";
import "./project-dialog.css";

type Props = {
  data: Workspace;
  act: Action;
  busy: boolean;
  error: string;
  close: () => void;
  selectProject: (projectId: string) => void;
};

export function ProjectDialog({ data, act, busy, error, close, selectProject }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  // 名称和备注是浏览器里的输入草稿。提交后工程才会进入工作空间快照。
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const create = data.view.dialog === "create";
  // 当前网站只面向机械蛇；旧的机械臂/四足工程不再出现在打开列表里，数据仍保留。
  const visibleProjects = data.projects.filter(
    (project) => project.id === data.view.project_id
      || (project.profile !== "arm" && project.profile !== "quadruped"),
  );
  const deletingProject = data.projects.find((project) => project.id === deletingId);
  const title = deletingProject ? "删除工程" : create ? "创建新工程" : "打开已有工程";
  const projectName = name.trim();
  // 待打开的工程 ID 来自共享视图，所以另一端能看到相同的选中项。
  const selection = data.view.selection;

  useEffect(() => {
    // 浏览器原生弹窗管理键盘焦点。收到共享状态后，两端挂载同一个操作界面。
    modal.current?.showModal();
  }, []);

  useEffect(() => {
    if (deletingId && !deletingProject) setDeletingId(null);
  }, [deletingId, deletingProject]);

  function submitProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (create) {
      if (projectName) void act("/projects", { name: projectName, note });
      return;
    }
    if (selection) void act(`/projects/${selection}/open`);
  }

  async function deleteProject() {
    if (!deletingProject || busy) return;
    const result = await act(`/projects/${deletingProject.id}`, undefined, "DELETE");
    if (result) setDeletingId(null);
  }

  function cancelDialog() {
    if (deletingId) setDeletingId(null);
    else close();
  }

  return (
    <dialog
      className="project-dialog"
      ref={modal}
      aria-labelledby="project-dialog-title"
      onCancel={(event) => { event.preventDefault(); cancelDialog(); }}
      onClick={(event) => { if (event.target === modal.current) cancelDialog(); }}
    >
      <div className="project-dialog-content">
        <header>
          <h2 id="project-dialog-title">{title}</h2>
          <button className="icon-button" aria-label="关闭工程弹窗" onClick={close}><X size={22} /></button>
        </header>
        {deletingProject ? (
          <section className="project-delete-confirmation" aria-describedby="project-delete-description">
            <div className="project-delete-icon"><Trash2 size={22} aria-hidden="true" /></div>
            <p id="project-delete-description">
              确定删除“<strong>{deletingProject.name}</strong>”吗？工程内的录制数据和模拟作业都会被删除，此操作无法撤销。
            </p>
            {data.view.project_id === deletingProject.id && <p className="project-delete-current">删除当前工程后会返回首页。</p>}
            {error && <p className="project-form-error" role="alert">{error}</p>}
            <footer>
              <button type="button" className="button light" autoFocus disabled={busy} onClick={() => setDeletingId(null)}>返回</button>
              <button type="button" className="button danger" disabled={busy} onClick={() => void deleteProject()}>
                {busy ? "正在删除…" : "确认删除"}
              </button>
            </footer>
          </section>
        ) : (
        <form onSubmit={submitProject}>
          {create ? (
            <div className="project-form">
              <label>
                <span>工程名称 <em>*</em></span>
                <input required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} autoFocus />
              </label>
              <label>
                <span>备注（选填）</span>
                <textarea rows={2} placeholder="记录用途或装配说明" maxLength={500} value={note}
                  onChange={(event) => setNote(event.target.value)} />
              </label>
            </div>
          ) : (
            <div className="project-list">
              {visibleProjects.length === 0 && <p>暂无工程。返回后可以创建新工程。</p>}
              {visibleProjects.map((project) => (
                <div className="project-list-row" key={project.id}>
                  <button
                    className={selection === project.id ? "project-row selected" : "project-row"}
                    type="button"
                    aria-pressed={selection === project.id}
                    onClick={() => selectProject(project.id)}
                  >
                    <span className="project-thumbnail">
                      <Box size={26} aria-hidden="true" />
                    </span>
                    <span>
                      <strong>{project.name}</strong>
                      <small>{data.view.project_id === project.id ? "当前工程" : "已保存"}</small>
                    </span>
                    <time dateTime={project.last_opened_at}>{formatTime(project.last_opened_at)}</time>
                  </button>
                  <button
                    type="button"
                    className="project-delete-button"
                    aria-label={`删除工程 ${project.name}`}
                    disabled={busy}
                    onClick={() => setDeletingId(project.id)}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                    <span>删除</span>
                  </button>
                </div>
              ))}
            </div>
          )}
          {error && <p className="project-form-error" role="alert">{error}</p>}
          <footer>
            <button type="button" className="button light" onClick={close}>取消</button>
            <button className="button primary" disabled={busy || (create ? !projectName : !selection)}>
              {create ? "创建并进入工作台" : "打开工程"}
            </button>
          </footer>
        </form>
        )}
      </div>
    </dialog>
  );
}
