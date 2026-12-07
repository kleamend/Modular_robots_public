import { lazy, Suspense, useEffect, useRef } from "react";
import { X } from "lucide-react";
import type { Models } from "../../api/client";
import { visionModuleLabel } from "../../components/robotPresentation";

const RecognizedAssembly = lazy(() => import("./RecognizedAssembly"));

type Props = {
  projectName: string;
  assembly: Models["ScanAssembly"];
  mismatchDetail: string;
  busy: boolean;
  onCreate: () => void;
  onRetry: () => void;
  onClose: () => void;
};

export function AssemblyMismatchDialog({
  projectName, assembly, mismatchDetail, busy, onCreate, onRetry, onClose,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="project-dialog assembly-mismatch-dialog"
      aria-labelledby="assembly-mismatch-title"
      aria-describedby="assembly-mismatch-detail"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
    >
      <div className="project-dialog-content">
        <header>
          <h2 id="assembly-mismatch-title">构型不匹配</h2>
          <button type="button" className="icon-button" aria-label="关闭构型核对弹窗" onClick={onClose}>
            <X size={22} />
          </button>
        </header>
        <p id="assembly-mismatch-detail">{mismatchDetail}</p>
        <section className="assembly-rebuild" aria-label="已保存构型的拆解图">
          <h3>{projectName} · 拆解拼装引导</h3>
          <p>旋转拆解图核对模块位置，按已保存的连接关系拼装。</p>
          <div className="assembly-rebuild-scene">
            <Suspense fallback={<p role="status">正在加载拆解图</p>}>
              <RecognizedAssembly assembly={assembly} exploded />
            </Suspense>
          </div>
          <details>
            <summary>查看已保存的连接面</summary>
            <ol>
              {assembly.connections.map((edge) => (
                <li key={edge.module_a + "-" + edge.module_b}>
                  {visionModuleLabel(edge.module_a)}.{edge.face_a} ↔ {visionModuleLabel(edge.module_b)}.{edge.face_b}
                </li>
              ))}
            </ol>
          </details>
        </section>
        <footer>
          <button type="button" className="button light" disabled={busy} onClick={onCreate}>创建新工程</button>
          <button type="button" className="button primary" disabled={busy} onClick={onRetry}>拼装完成，重新识别</button>
        </footer>
      </div>
    </dialog>
  );
}
