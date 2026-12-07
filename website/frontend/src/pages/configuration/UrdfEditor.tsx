import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { ScanSearch } from "lucide-react";
import { errorMessage } from "../../api/client";
import type { ModulePlacement } from "../../components/module-models/assemblyGeometry";
import { loadModuleCatalog } from "../../components/module-models/moduleLibrary";
import { HomeAssembly } from "../home/HomeAssembly";
import "../home/home.css";
import { cadModuleAssets, canExportProject, configFor, createWorkbench, makeExportPayload, type HomeAssemblySource } from "./urdfWorkbench";
// @ts-expect-error The standalone editor and the website use the same CAD collision meshes and OBB test.
import { checkCadCollisions } from "../../../../../urdf_generator/editor/collision.js";

export type UrdfEditorProject = Record<string, unknown>;
export type UrdfEditorHandle = { exportUrdf: () => Promise<void> };
type Workbench = Awaited<ReturnType<typeof createWorkbench>>;
type Props = {
  initialProject?: UrdfEditorProject;
  initialPayload?: unknown;
  initialHome?: HomeAssemblySource;
  onProjectChange: (project: UrdfEditorProject) => void;
  onSelectionChange?: (module: { id: string; kind: ModulePlacement["kind"] } | undefined) => void;
  onExport?: (payload: Record<string, unknown>) => Promise<void>;
  onExportGate: (gate: { step: boolean; urdf: boolean }) => void;
};

const moduleLabel = { connector: "连接块", actuator: "执行模块", imu: "IMU 模块", camera: "摄像头模块" };

export const UrdfEditor = forwardRef<UrdfEditorHandle, Props>(function UrdfEditor(props, ref) {
  const initial = useRef(props);
  const callbacks = useRef(props);
  callbacks.current = props;
  const skipSavedSnapshot = useRef(props.initialProject?.workbenchVersion === 1);
  const [workbench, setWorkbench] = useState<Workbench>();
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [pieces, setPieces] = useState<ModulePlacement[]>();
  const [root, setRoot] = useState<number>();
  const [rootLink, setRootLink] = useState("base_link");
  const [checked, setChecked] = useState<{ project: object; passed: boolean; message: string }>();
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const { initialProject, initialPayload, initialHome } = initial.current;
    void loadModuleCatalog().then((catalog) => createWorkbench(catalog, initialProject, initialPayload, initialHome))
      .then((loaded) => {
        if (cancelled) return;
        setRoot(loaded.initialRoot);
        setRootLink(loaded.initialLink);
        setWorkbench(loaded);
      }).catch((error: unknown) => {
        if (!cancelled) setLoadError(errorMessage(error));
      });
    return () => { cancelled = true; };
  }, [attempt]);

  const project = useMemo(() => workbench && pieces ? workbench.project(pieces, root, rootLink) : undefined,
    [workbench, pieces, root, rootLink]);
  // STEP 只要求有模块；URDF 要求完整连通树，两种导出各用自己的门槛。
  const stepReady = Boolean(project && project.modules.length > 0);
  const urdfReady = Boolean(project && canExportProject(project));
  const checkedCurrent = Boolean(checked?.project === project && checked?.passed);
  const stepAvailable = stepReady && checkedCurrent;
  const urdfAvailable = urdfReady && checkedCurrent;

  useEffect(() => {
    if (!project) return;
    if (skipSavedSnapshot.current) {
      skipSavedSnapshot.current = false;
      return;
    }
    callbacks.current.onProjectChange(project);
  }, [project]);
  useEffect(() => {
    callbacks.current.onExportGate({ step: stepAvailable, urdf: urdfAvailable });
  }, [stepAvailable, urdfAvailable]);

  useImperativeHandle(ref, () => ({
    async exportUrdf() {
      if (project && urdfAvailable) await callbacks.current.onExport?.(makeExportPayload(project));
    },
  }), [project, urdfAvailable]);

  async function checkCollision() {
    if (!project || checking) return;
    setChecking(true);
    try {
      const report: { collisions: Array<{ moduleA: string; moduleB: string }> } =
        await checkCadCollisions(project.modules, configFor, cadModuleAssets);
      const passed = report.collisions.length === 0;
      setChecked({ project, passed, message: passed ? "CAD 碰撞检查通过。" :
        "发现模块重叠：" + report.collisions.map(({ moduleA, moduleB }) => moduleA + " / " + moduleB).join("、") });
    } catch (error) {
      setChecked({ project, passed: false, message: errorMessage(error) });
    } finally {
      setChecking(false);
    }
  }

  if (loadError) return <div className="configuration-editor-error" role="alert">
    <span>{loadError}</span><button type="button" className="button light" onClick={() => {
      setLoadError("");
      setAttempt((count) => count + 1);
    }}>重新载入构型</button>
  </div>;
  if (!workbench) return <div className="configuration-editor-loading" role="status">正在读取模块与构型</div>;

  const rootModule = project?.modules.find((module) => module.id === project.rootId);
  const feedback = checking ? "正在检查 CAD 碰撞"
    : !stepReady ? "点选模块托盘开始拼装。"
      : !urdfReady ? "STEP 可导出；URDF 需要拼成一个完整连通构型。"
        : checked?.project === project ? checked?.message : "导出前请检查 CAD 碰撞。";
  return <div className="urdf-editor-embed" aria-label="构型编辑器">
    <HomeAssembly title="构型编辑"
      initialPieces={workbench.initialPieces} onPiecesChange={setPieces} occupiedFaces={workbench.occupiedFaces}
      onSelectedChange={(piece) => callbacks.current.onSelectionChange?.(
        piece ? { id: workbench.moduleId(piece), kind: piece.kind } : undefined)}
      moduleNameFor={(piece) => moduleLabel[piece.kind] + " " + workbench.moduleId(piece)}
      renderOptions={(selected) => <>
        <button type="button" className="assembly-clear" disabled={!selected || workbench.moduleId(selected) === rootModule?.id}
          onClick={() => { setRoot(selected?.id); setRootLink("base_link"); }}>设为根模块</button>
        {rootModule?.type === "servo" && <label>根连杆<select value={project?.rootLink}
          onChange={(event) => {
            setRoot(pieces?.find((piece) => workbench.moduleId(piece) === rootModule.id)?.id);
            setRootLink(event.target.value);
          }}>
          <option value="base_link">舵机基座</option>
          <option value="output_link">舵机输出端</option>
        </select></label>}
        <button type="button" className="assembly-clear" disabled={!stepReady || checking}
          onClick={() => void checkCollision()}><ScanSearch size={15} aria-hidden="true" />检查 CAD 碰撞</button>
      </>} />
    <p className="configuration-editor-feedback" role="status">
      {rootModule && <span>根模块 {rootModule.id} · </span>}{feedback}
    </p>
    {workbench.missing > 0 && <p className="configuration-editor-feedback">
      本帧有 {workbench.missing} 个检测项缺少三维位姿。可用模块托盘补齐实际装配。
    </p>}
  </div>;
});
