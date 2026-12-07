import { lazy, Suspense } from "react";
import { CircleHelp, LoaderCircle, X } from "lucide-react";
import { WorkspaceShell } from "./app/shell/WorkspaceShell";
import { useS100Status } from "./app/useS100Status";
import { useSharedNavigation } from "./app/useSharedNavigation";
import { useWorkspace } from "./app/useWorkspace";
import { ProjectDialog } from "./app/shell/ProjectDialog";

const HomePage = lazy(() => import("./pages/home/HomePage"));

// 应用入口把后端快照交给首页、工作台外壳和工程弹窗。三个界面共用一个连接。
export default function App() {
  const { data, act, busy, error, live, notify } = useWorkspace();
  const navigation = useSharedNavigation(data, act);
  const { page, dialog, showProjects } = navigation;
  const s100 = useS100Status();

  return (
    <div onClick={navigation.handleLink}>
      {page === "home" ? (
        <Suspense fallback={null}>
          <HomePage
            data={data}
            busy={busy}
            act={act}
            s100={s100}
            notify={notify}
            showProjects={showProjects}
          />
        </Suspense>
      ) : data && (
        <WorkspaceShell
          page={page}
          data={data}
          act={act}
          busy={busy}
          live={live}
          s100={s100}
          notify={notify}
          showProjects={showProjects}
        />
      )}
      {error && !dialog && (
        <div className="toast" role="alert">
          <CircleHelp size={17} />
          <span>{error}</span>
          <button className="icon-button" aria-label="关闭提示" onClick={() => notify("")}>
            <X size={16} />
          </button>
        </div>
      )}
      {data && dialog && (
        <ProjectDialog
          key={dialog}
          data={data}
          act={act}
          busy={busy}
          error={error}
          selectProject={navigation.selectProject}
          close={navigation.closeDialog}
        />
      )}
      {busy && (
        <div className="busy-indicator" role="status">
          <LoaderCircle className="spinning" size={15} />
          正在保存到后端
        </div>
      )}
    </div>
  );
}
