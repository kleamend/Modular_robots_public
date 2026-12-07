import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, LoaderCircle, RefreshCw } from "lucide-react";
import { errorMessage, request } from "../../api/client";
import type { PageProps } from "../../app/types";
import { PageTitle, Panel } from "../../components/ui";
import { JobProgress, selectExportFiles } from "../recognition/ProjectVision";
import { isVisionJobPending, stepComputeStorageKey, useCaptureUrdf, useVisionCapture, useVisionExport, type VisionJob } from "../recognition/useVisionJobs";
import { UrdfEditor, type UrdfEditorHandle, type UrdfEditorProject } from "./UrdfEditor";
import type { HomeAssemblySource } from "./urdfWorkbench";
import "./configuration.css";

const GeometryPreview = lazy(() => import("../recognition/GeometryPreview"));

type UrdfDraft = {
  id?: string;
  revision: number;
  project?: UrdfEditorProject | null;
  source_payload?: HomeAssemblySource | null;
  source_assembly?: Record<string, unknown> | null;
  source?: { kind: "home" | "blank"; capture_id?: string } | null;
  latest_export_id?: string | null;
  latest_step_export_id?: string | null;
};

type UrdfDraftExport = VisionJob & {
  model_file?: string;
  archive_file?: string;
  mesh_files?: string[];
  draft_revision?: number | null;
  baseline?: boolean;
};

type ExportView = "EDIT" | "STEP" | "URDF";
type StepComputeTarget = "computer" | "s100";

function jobUrl(path: string, job?: VisionJob) {
  return job ? `${path}/${job.id}` : "";
}

export default function ConfigurationExportPage({ data, s100, act, notify }: PageProps) {
  const projectId = data.view.project_id;
  const [homeDraftId] = useState(() => sessionStorage.getItem("configuration-urdf-draft") ?? "");
  const activeProjectId = homeDraftId ? undefined : projectId;
  const project = activeProjectId ? data.projects.find((item) => item.id === activeProjectId) : undefined;
  const savedProject = activeProjectId ? data.configuration?.project ?? undefined : undefined;
  const savedCaptureId = data.configuration?.source_capture_id;
  const captureStorageKey = activeProjectId ? "configuration-capture:" + activeProjectId : "";
  const requestedCapture = useRef(captureStorageKey ? sessionStorage.getItem(captureStorageKey) ?? savedCaptureId : null);
  const vision = useVisionCapture(activeProjectId ?? undefined, requestedCapture.current);
  const capture = vision.capture;
  const capturePath = vision.capturePath;
  const captureComplete = capture?.state === "completed";
  const captureMatchesSaved = capture?.id === savedCaptureId || (!savedCaptureId && !requestedCapture.current);
  const confirmedFile = capture?.artifacts?.includes("confirmed-assembly.json") ? "confirmed-assembly.json" : undefined;
  const baseUrdf = useCaptureUrdf(capturePath, Boolean(captureComplete));
  const editor = useRef<UrdfEditorHandle>(null);
  const [view, setView] = useState<ExportView>("EDIT");
  const [stepSelection, setStepSelection] = useState<string>();
  const [stepTarget, setStepTarget] = useState<StepComputeTarget>(() =>
    sessionStorage.getItem(stepComputeStorageKey) === "s100" ? "s100" : "computer");
  const [draft, setDraft] = useState<UrdfDraft>();
  const [sourcePayload, setSourcePayload] = useState<unknown>();
  const [draftLoading, setDraftLoading] = useState(false);
  const [draftError, setDraftError] = useState("");
  const [draftSaved, setDraftSaved] = useState(true);
  const [gates, setGates] = useState({ step: false, urdf: false });
  const [urdfJob, setUrdfJob] = useState<UrdfDraftExport>();
  const [urdfStarting, setUrdfStarting] = useState(false);
  const [urdfError, setUrdfError] = useState("");
  const [editorGeneration, setEditorGeneration] = useState(0);
  const [switchingCapture, setSwitchingCapture] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [editorProject, setEditorProject] = useState<UrdfEditorProject | undefined>(savedProject);
  const [selectedModule, setSelectedModule] = useState<{ id: string; kind: string }>();
  const [bindings, setBindings] = useState<Record<string, string>>({});
  const bindingsRef = useRef<Record<string, string>>({});
  const [bindingBusy, setBindingBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(Boolean(data.configuration?.confirmed));
  const bindingConfirmed = confirmed && data.twin_ready;
  const draftRevision = useRef(0);
  const projectRef = useRef<UrdfEditorProject | undefined>(undefined);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saveLock = useRef(false);
  const pendingProject = useRef<UrdfEditorProject | undefined>(undefined);
  // 没有识别采集草稿的工程直接保存到工程配置；这个队列与采集草稿队列互斥使用。
  const configurationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const configurationSaveLock = useRef(false);
  const pendingConfiguration = useRef<UrdfEditorProject | undefined>(undefined);
  const selectedServoInput = useRef<HTMLInputElement>(null);
  const selectedServoModuleId = selectedModule?.kind === "actuator" ? selectedModule.id : undefined;

  useEffect(() => {
    if (selectedServoModuleId) selectedServoInput.current?.focus({ preventScroll: true });
  }, [selectedServoModuleId]);

  useEffect(() => {
    if (!activeProjectId) return;
    const next = Object.fromEntries(Object.entries(data.configuration?.bindings ?? {})
      .map(([moduleId, servoId]) => [moduleId, String(servoId)]));
    setBindings(next);
    bindingsRef.current = next;
    setConfirmed(Boolean(data.configuration?.confirmed));
    // 只在工程切换或确认状态变化时同步；构型自动保存产生的 binding_revision
    // 不应覆盖用户正在填写的舵机 ID 输入。
  }, [activeProjectId, data.configuration?.confirmed]);

  const draftPath = useMemo(() => {
    if (homeDraftId) return `/urdf-drafts/${homeDraftId}`;
    if (activeProjectId && captureComplete) return `/projects/${activeProjectId}/vision/captures/${capture.id}/urdf-draft`;
    return "";
  }, [homeDraftId, activeProjectId, captureComplete, capture?.id]);
  const stepExportPath = homeDraftId ? `${draftPath}/step-exports` : capture?.id ? `${capturePath}/exports` : "";
  const stepHistoryPath = homeDraftId ? `${draftPath}/step-exports` : undefined;
  const { step, stepPath, starting, exporting, exportError, startExport } = useVisionExport(
    homeDraftId ? `home-step:${homeDraftId}` : vision.root,
    homeDraftId ? draftPath : capturePath,
    homeDraftId || capture?.id,
    stepHistoryPath,
    stepExportPath,
  );

  useEffect(() => {
    if (!homeDraftId) return;
    const controller = new AbortController();
    setDraftLoading(true);
    setDraftError("");
    void request<UrdfDraft>(`/urdf-drafts/${homeDraftId}`, { signal: controller.signal }).then(async (result) => {
      if (controller.signal.aborted) return;
      setDraft(result);
      draftRevision.current = result.revision;
      projectRef.current = result.project ?? undefined;
      setEditorProject(result.project ?? undefined);
      setSourcePayload(undefined);
      setGates({ step: false, urdf: false });
      if (result.latest_export_id) {
        const job = await request<UrdfDraftExport>(
          `/urdf-drafts/${homeDraftId}/exports/${result.latest_export_id}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setUrdfJob(job);
      } else setUrdfJob(undefined);
      setEditorGeneration((value) => value + 1);
    }).catch((error) => {
      if (!controller.signal.aborted) setDraftError(errorMessage(error));
    }).finally(() => {
      if (!controller.signal.aborted) setDraftLoading(false);
    });
    return () => controller.abort();
  }, [homeDraftId]);

  useEffect(() => {
    if (homeDraftId || !activeProjectId || !capture?.id || !captureComplete) {
      if (!homeDraftId) {
        setDraft(undefined);
        setSourcePayload(undefined);
        setUrdfJob(undefined);
        setEditorProject(savedProject);
      }
      return;
    }
    const controller = new AbortController();
    setDraftLoading(true);
    setDraftError("");
    setSourcePayload(undefined);
    setDraft(undefined);
    setUrdfJob(undefined);
    setGates({ step: false, urdf: false });
    projectRef.current = undefined;
    void request<UrdfDraft>(`${capturePath}/urdf-draft`, { signal: controller.signal }).then(async (saved) => {
      if (controller.signal.aborted) return;
      setDraft(saved);
      draftRevision.current = saved.revision;
      projectRef.current = saved.project ?? (captureMatchesSaved ? savedProject : undefined);
      setEditorProject(projectRef.current);
      if (saved.latest_export_id) {
        const job = await request<UrdfDraftExport>(
          `${capturePath}/urdf-draft/exports/${saved.latest_export_id}`, { signal: controller.signal });
        if (!controller.signal.aborted) setUrdfJob(job);
      } else {
        setUrdfJob(undefined);
      }
      // 等待归档后再启动编辑器，否则无位姿的记录可能抢先挂载空白编辑器。
      const sourceFile = confirmedFile ?? "observation.json";
      const payload = capture.artifacts?.includes(sourceFile)
        ? await request<unknown>(`${capturePath}/files/${sourceFile}`, { signal: controller.signal }).catch(() => undefined)
        : undefined;
      if (controller.signal.aborted) return;
      setSourcePayload(payload);
      setEditorGeneration((value) => value + 1);
    }).catch((error) => {
      if (!controller.signal.aborted) setDraftError(errorMessage(error));
    }).finally(() => {
      if (!controller.signal.aborted) setDraftLoading(false);
    });
    return () => controller.abort();
  }, [homeDraftId, activeProjectId, capture?.id, captureComplete, capturePath, confirmedFile]);

  useEffect(() => {
    if (!draftPath || !isVisionJobPending(urdfJob)) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      try {
        const snapshot = await request<UrdfDraftExport>(jobUrl(`${draftPath}/exports`, urdfJob), { signal: controller.signal });
        if (controller.signal.aborted) return;
        setUrdfJob(snapshot);
        if (!isVisionJobPending(snapshot)) return;
      } catch (error) {
        if (!controller.signal.aborted) setUrdfError(errorMessage(error));
      }
      timer = setTimeout(poll, 900);
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [draftPath, urdfJob?.id, urdfJob?.state]);

  const flushProjectSave = useCallback(async (): Promise<boolean> => {
    if (!draftPath) return false;
    if (saveLock.current) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return flushProjectSave();
    }
    saveLock.current = true;
    let failed = false;
    try {
      while (pendingProject.current) {
        const next = pendingProject.current;
        pendingProject.current = undefined;
        try {
          const saved = await request<UrdfDraft>(draftPath, {
            method: "PUT",
            body: { revision: draftRevision.current, project: next },
          });
          draftRevision.current = saved.revision;
          setDraft(saved);
          setDraftError("");
        } catch (error) {
          pendingProject.current ??= next;
          setDraftError(errorMessage(error));
          failed = true;
          break;
        }
      }
      if (!failed) setDraftSaved(true);
    } finally {
      saveLock.current = false;
      if (pendingProject.current && !failed) saveTimer.current = setTimeout(() => void flushProjectSave(), 0);
    }
    return !failed;
  }, [draftPath]);

  const flushConfigurationSave = useCallback(async (): Promise<boolean> => {
    if (!activeProjectId) return false;
    if (configurationSaveLock.current) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return flushConfigurationSave();
    }
    configurationSaveLock.current = true;
    let failed = false;
    try {
      while (pendingConfiguration.current) {
        const next = pendingConfiguration.current;
        pendingConfiguration.current = undefined;
        const numeric: Record<string, number> = {};
        const seen = new Set<number>();
        for (const [moduleId, raw] of Object.entries(bindingsRef.current)) {
          const value = Number(raw);
          if (Number.isInteger(value) && value >= 0 && value <= 253 && !seen.has(value)) {
            numeric[moduleId] = value;
            seen.add(value);
          }
        }
        try {
          const saved = await act(`/projects/${activeProjectId}/configuration`, {
            project: next,
            bindings: numeric,
            confirmed: false,
            source_capture_id: captureComplete ? capture?.id : savedCaptureId,
          }, "PUT");
          if (!saved) throw new Error("构型草稿保存失败，请重试。");
          setDraftError("");
        } catch (error) {
          pendingConfiguration.current ??= next;
          setDraftError(errorMessage(error));
          failed = true;
          break;
        }
      }
      if (!failed) setDraftSaved(true);
    } finally {
      configurationSaveLock.current = false;
      if (pendingConfiguration.current && !failed) {
        configurationTimer.current = setTimeout(() => void flushConfigurationSave(), 0);
      }
    }
    return !failed;
  }, [activeProjectId, captureComplete, capture?.id, savedCaptureId, act]);

  const scheduleConfigurationSave = useCallback(() => {
    if (!activeProjectId || draftPath || !projectRef.current) return;
    // 没有识别采集草稿时，把构型和已填写的舵机 ID 直接保存到工程配置。
    pendingConfiguration.current = projectRef.current;
    setDraftSaved(false);
    clearTimeout(configurationTimer.current);
    configurationTimer.current = setTimeout(() => void flushConfigurationSave(), 400);
  }, [activeProjectId, draftPath, flushConfigurationSave]);

  const saveProject = useCallback((next: UrdfEditorProject) => {
    projectRef.current = next;
    setEditorProject(next);
    // 用户要求每次修改构型后全部重填舵机绑定。
    setBindings({});
    bindingsRef.current = {};
    setConfirmed(false);
    if (draftPath) {
      pendingProject.current = next;
      setDraftSaved(false);
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => void flushProjectSave(), 400);
      return;
    }
    scheduleConfigurationSave();
  }, [draftPath, flushProjectSave, scheduleConfigurationSave]);

  const editorModules = Array.isArray(editorProject?.modules)
    ? editorProject.modules as Array<Record<string, unknown>> : [];
  const actuatorModules = editorModules.filter((module) => String(module.type) === "servo")
    .map((module) => String(module.id));
  const assignedBindings = Object.entries(bindings).filter(([, value]) => value.trim() !== "")
    .map(([moduleId, value]) => [moduleId, Number(value)] as const);
  const duplicateBinding = new Set(assignedBindings.map(([, value]) => value)).size !== assignedBindings.length;
  const allActuatorsBound = actuatorModules.length > 0
    && actuatorModules.every((moduleId) => bindings[moduleId]?.trim());
  const onlineServoIds = (s100.snapshot?.servo?.bus_connected ? s100.snapshot.servo.servos ?? [] : [])
    .filter((servo) => servo.online).map((servo) => servo.id);

  async function saveConfiguration(confirm: boolean) {
    if (!activeProjectId || !editorProject || bindingBusy) return;
    if (confirm && (!allActuatorsBound || duplicateBinding)) {
      setDraftError("确认前请给每个执行模块填写互异的舵机 ID。");
      return;
    }
    clearTimeout(configurationTimer.current);
    pendingConfiguration.current = undefined;
    await flushConfigurationSave();
    setBindingBusy(true);
    setDraftError("");
    try {
      const numeric = Object.fromEntries(assignedBindings);
      const saved = await act(`/projects/${activeProjectId}/configuration`, {
        project: editorProject,
        bindings: numeric,
        confirmed: confirm,
        source_capture_id: captureComplete ? capture?.id : savedCaptureId,
      }, "PUT");
      if (saved) {
        setConfirmed(confirm);
        notify(confirm ? "构型与舵机绑定已确认。" : "构型草稿已保存。");
      }
    } catch (error) {
      setDraftError(errorMessage(error));
    } finally {
      setBindingBusy(false);
    }
  }

  async function exportStep() {
    if (!draft || !canStep || !projectRef.current) return;
    setView("EDIT");
    clearTimeout(saveTimer.current);
    if (!(await flushProjectSave())) return;
    await startExport(stepTarget, stepTarget === "s100" ? s100.host ?? undefined : undefined,
      draftRevision.current, projectRef.current);
  }

  async function exportUrdf(payload: Record<string, unknown>) {
    if (!draftPath || urdfStarting) return;
    setUrdfStarting(true);
    setUrdfError("");
    try {
      clearTimeout(saveTimer.current);
      if (!(await flushProjectSave())) throw new Error("构型草稿保存失败，请检查保存状态后重试导出。");
      const job = await request<UrdfDraftExport>(`${draftPath}/exports`, { method: "POST", body: { payload } });
      setUrdfJob(job);
    } catch (error) {
      setUrdfError(errorMessage(error));
    } finally {
      setUrdfStarting(false);
    }
  }

  async function resetProject() {
    if (!draftPath || !draft?.project || resetting || !draftSaved) return;
    if (!window.confirm(homeDraftId ? "将构型恢复为首页拼装基线？" : "将构型恢复为识别确认基线？")) return;
    setResetting(true);
    clearTimeout(saveTimer.current);
    try {
      const reset = await request<UrdfDraft>(`${draftPath}/reset`, {
        method: "POST",
        body: { revision: draftRevision.current },
      });
      draftRevision.current = reset.revision;
      setDraft(reset);
      projectRef.current = undefined;
      setDraftSaved(true);
      setDraftError("");
      setGates({ step: false, urdf: false });
      setEditorGeneration((value) => value + 1);
    } catch (error) {
      setDraftError(errorMessage(error));
    } finally {
      setResetting(false);
    }
  }

  const { stepFiles, pickedStep: stepFile, previewFile: stepPreview } = selectExportFiles(step, stepSelection);
  const stepUrl = stepPath && stepPreview ? `/api/v1${stepPath}/files/${stepPreview}` : "";
  const stepStem = stepFile?.replace(/\.step$/i, "");
  const stepModuleFiles = useMemo(() => (step?.artifacts ?? []).flatMap((name) => {
    const prefix = stepStem + "_preview_";
    if (!stepStem || !stepPath || !name.startsWith(prefix)) return [];
    const match = name.slice(prefix.length).match(
      /^(.+)_(servo|connection|imu|camera)(?:__([A-Za-z0-9_]+)__([0-9a-fA-F]{6}))?\.stl$/i);
    if (!match) return [];
    return [{
      id: match[1], kind: match[2].toLowerCase(),
      color: match[4] ? parseInt(match[4], 16) : undefined,
      url: `/api/v1${stepPath}/files/${name}`,
    }];
  }), [step?.artifacts, stepPath, stepStem]);
  const urdfModel = urdfJob?.state === "completed" ? urdfJob.artifacts?.find((name) => name.endsWith(".urdf")) : undefined;
  const urdfBase = draftPath && urdfJob ? `/api/v1${draftPath}/exports/${urdfJob.id}/files/` : "";
  const archivedUrdf = baseUrdf.status?.result;
  const archivedUrdfBase = `/api/v1${baseUrdf.path}/files/`;
  const urdfUrl = urdfModel ? urdfBase + urdfModel : archivedUrdf ? archivedUrdfBase + archivedUrdf.model_file : "";
  const urdfZip = urdfJob?.state === "completed" ? urdfJob.artifacts?.find((name) => name.endsWith(".zip")) : undefined;
  const urdfZipUrl = urdfZip ? urdfBase + urdfZip : archivedUrdf ? archivedUrdfBase + archivedUrdf.archive_file : "";
  const urdfIsOlder = urdfJob?.draft_revision != null &&
    (urdfJob.draft_revision !== draft?.revision || !draftSaved);
  const stepExportIsOlder = Boolean(step?.state === "completed" && (
    !draftSaved || (step.step_draft_revision != null && draft
      && step.step_draft_revision !== draft.revision)));
  const activeView = (view === "STEP" && !stepUrl) || (view === "URDF" && !urdfUrl) ? "EDIT" : view;
  const useSavedProject = Boolean(savedProject && (!captureComplete || captureMatchesSaved));
  const initialProject = draft?.project ?? (useSavedProject ? savedProject : undefined);
  const editorKey = draftPath || (useSavedProject ? activeProjectId : undefined);
  const initialPayload = homeDraftId ? undefined
    : sourcePayload ?? (draft?.source_assembly ? { configuration: { assembly: draft.source_assembly } } : undefined);
  const draftHasSource = homeDraftId ? Boolean(draft?.project || draft?.source_payload)
    : Boolean(initialProject || (captureComplete && draft));
  const canStep = Boolean(draft && gates.step && !draftLoading && draftSaved && !resetting
    && !switchingCapture && !exporting && (stepTarget !== "s100" || s100.snapshot));
  const canUrdf = Boolean(draft && gates.urdf && !draftLoading && draftSaved && !resetting
    && !switchingCapture && !urdfStarting && !isVisionJobPending(urdfJob));
  const sourceName = homeDraftId ? "首页自由拼装" : useSavedProject ? "已保存工程构型"
    : capture ? `识别记录 · ${new Date(capture.created_at).toLocaleString("zh-CN", { hour12: false })}` : "等待选择识别记录";
  const cameraAndInference = capture
    ? `${(capture.camera_source ?? (capture.host === null ? "local" : "s100")) === "local" ? "本机相机" : "S100 相机"} · ${capture.host === null ? "电脑推理" : "S100 推理"}`
    : activeProjectId ? "暂无识别采集记录" : homeDraftId ? "首页自由拼装" : "请先创建或打开工程";
  const captureTopology = capture?.summary
    ? `${capture.summary.modules} 个模块 · ${capture.summary.connections} 条连接`
    : "等待采集数据";
  const captureOverview = capture
    ? confirmedFile ? cameraAndInference : `${cameraAndInference} · ${captureTopology}`
    : "未载入识别采集记录";
  const projectModules = Array.isArray(initialProject?.modules) ? initialProject.modules as unknown[] : undefined;
  const editedModules = projectModules?.length ?? draft?.source_payload?.modules.length ?? capture?.summary?.modules;
  const editedConnections = Array.isArray(initialProject?.connections)
    ? initialProject.connections.length
    : draft?.source_payload
      ? draft.source_payload.modules.filter((module) => Boolean(module.joint)).length
      : capture?.summary?.connections;
  const editedTopology = editedModules === undefined
    ? "等待构型载入"
    : `${editedModules} 个模块 · ${editedConnections ?? 0} 条连接`;
  const stepComputeLabel = step ? step.host === null ? "本机电脑" : "S100 板端" : stepTarget === "s100" ? "S100 板端" : "本机电脑";
  const stepPreviewCount = new Set(stepModuleFiles.map((file) => file.id)).size;
  const urdfMeshCount = urdfJob?.artifacts?.filter((name) => name.toLowerCase().endsWith(".stl")).length ?? 0;

  return (
    <div className="configuration-page">
      <PageTitle title="构型与导出" detail={project?.name ?? (homeDraftId ? "首页自由拼装构型草稿" : "等待构型载入")} />
      <div className="configuration-toolbar">
        <label>
          <span>构型来源</span>
          <strong>{sourceName}</strong>
        </label>
        {!homeDraftId && vision.captures.length > 0 && (
          <label className="configuration-capture-select">
            <span>采集记录</span>
            <select value={capture?.id ?? ""} disabled={draftLoading || exporting || urdfStarting || switchingCapture || resetting}
              onChange={async (event) => {
                const selected = vision.captures.find((item) => item.id === event.target.value);
                if (!selected || selected.id === capture?.id) return;
                setSwitchingCapture(true);
                try {
                  if (draftPath && !(await flushProjectSave())) return;
                  sessionStorage.setItem(captureStorageKey, selected.id);
                  requestedCapture.current = selected.id;
                  setView("EDIT");
                  setStepSelection(undefined);
                  setDraft(undefined);
                  setDraftLoading(selected.state === "completed");
                  setSourcePayload(undefined);
                  setUrdfJob(undefined);
                  setGates({ step: false, urdf: false });
                  setUrdfError("");
                  setDraftError("");
                  projectRef.current = undefined;
                  vision.selectCapture(selected);
                } finally {
                  setSwitchingCapture(false);
                }
              }}>
              {vision.captures.map((item) => <option key={item.id} value={item.id}>
                {new Date(item.created_at).toLocaleString("zh-CN", { hour12: false })} · {item.host ? "S100 推理" : "电脑推理"}
                {item.artifacts?.includes("confirmed-assembly.json") ? " · 确认构型" : ""}
              </option>)}
            </select>
          </label>
        )}
        <span className={`configuration-save-state ${draftSaved ? "saved" : "saving"}`} role="status">
          {draftLoading ? "正在读取构型草稿" : draftError ? "构型草稿不可用"
            : !draftSaved ? "构型修改正在保存" : draft?.project ? `构型草稿 v${draft.revision}`
              : homeDraftId ? "基于首页拼装构型" : "基于识别确认构型"}
        </span>
      </div>
      {draftError && <p className="configuration-error" role="alert">
        {draftError} {!draftSaved && <button className="button light" type="button"
          onClick={() => void (draftPath ? flushProjectSave() : flushConfigurationSave())}>重试保存</button>}
      </p>}

      <div className="configuration-layout">
        <section className="configuration-editor-area" aria-label="构型编辑及模型预览">
          <div className="configuration-view-toolbar">
            <div className="configuration-view-tabs" role="tablist" aria-label="构型编辑与模型预览">
              <button type="button" role="tab" aria-selected={activeView === "EDIT"} disabled={!draftPath} onClick={() => setView("EDIT")}>构型编辑</button>
              <button type="button" role="tab" aria-selected={activeView === "STEP"} disabled={!stepUrl} onClick={() => setView("STEP")}>STEP 模型</button>
              <button type="button" role="tab" aria-selected={activeView === "URDF"} disabled={!urdfUrl} onClick={() => setView("URDF")}>URDF 模型</button>
            </div>
            {draft?.project && activeView === "EDIT" && (
              <button className="button light configuration-draft-reset" type="button"
                disabled={!draftSaved || resetting || exporting || urdfStarting || switchingCapture}
                onClick={() => void resetProject()}>{homeDraftId ? "恢复首页构型" : "恢复识别构型"}</button>
            )}
          </div>
          <div className="configuration-editor-viewport" hidden={activeView !== "EDIT"} inert={resetting || switchingCapture}>
            {draftLoading ? <div className="configuration-editor-loading"><LoaderCircle className="spinning" />正在读取构型草稿</div>
                : draftError && !draft && !useSavedProject ? null
                : editorKey && draftHasSource && (
                  <UrdfEditor key={`${editorKey}:${editorGeneration}`} ref={editor}
                    initialProject={initialProject}
                    initialPayload={initialPayload}
                    initialHome={homeDraftId ? draft?.source_payload ?? undefined : undefined}
                    onProjectChange={saveProject} onSelectionChange={setSelectedModule}
                    onExport={exportUrdf} onExportGate={setGates} />
                )}
            {!homeDraftId && !draftLoading && !draftPath && !useSavedProject && (
              <div className="configuration-editor-loading">选择一条已完成的识别记录后，可以编辑并导出构型。</div>
            )}
            {!homeDraftId && capture && !captureComplete && !useSavedProject && (
              <div className="configuration-editor-loading">识别记录完成后，可以编辑并导出构型。</div>
            )}
            {homeDraftId && !draftLoading && draft && !draftHasSource && (
              <div className="configuration-editor-loading">首页构型缺少模块数据，请返回首页重新拼装后再进入。</div>
            )}
          </div>
          {activeView === "STEP" && stepUrl && (
            <div className="configuration-model-preview">
              <Suspense fallback={<div className="configuration-editor-loading">正在加载 STEP 模型预览</div>}>
                <GeometryPreview key={stepUrl} url={stepUrl} format="STEP" moduleFiles={stepModuleFiles} />
              </Suspense>
            </div>
          )}
          {activeView === "URDF" && urdfUrl && (
            <div className="configuration-model-preview">
              <Suspense fallback={<div className="configuration-editor-loading">正在加载 URDF 模型预览</div>}>
                <GeometryPreview key={urdfUrl} url={urdfUrl} format="URDF" />
              </Suspense>
            </div>
          )}
        </section>

        <Panel title="导出" className="configuration-export-panel">
          {activeProjectId && (
            <section className="configuration-export-section" aria-label="构型与舵机绑定">
              <div className="configuration-export-heading"><h3>构型与舵机绑定</h3><span>{bindingConfirmed ? "已确认" : "待确认"}</span></div>
              <p className="configuration-export-status">{selectedModule
                ? `已选 ${selectedModule.id} · ${selectedModule.kind === "actuator" ? "执行模块" : "非执行模块，不能绑定舵机"}`
                : "在三维编辑器中点选执行模块，或直接在下方列表填写。"}</p>
              {selectedServoModuleId && <label className="configuration-target">
                <span>当前模块舵机 ID</span>
                <input ref={selectedServoInput} type="number" min={0} max={253} list="configuration-servo-ids"
                  value={bindings[selectedServoModuleId] ?? ""}
                  onChange={(event) => {
                    setBindings({ ...bindings, [selectedServoModuleId]: event.target.value });
                    setConfirmed(false);
                  }} />
              </label>}
              <datalist id="configuration-servo-ids">
                {onlineServoIds.map((servoId) => <option key={servoId} value={servoId} />)}
              </datalist>
              <div className="configuration-binding-list">
                {actuatorModules.map((moduleId) => <label key={moduleId}>
                  <span>{moduleId}</span>
                  <input type="number" min={0} max={253} placeholder="0–253"
                    value={bindings[moduleId] ?? ""}
                    onChange={(event) => {
                      const next = { ...bindings, [moduleId]: event.target.value };
                      setBindings(next);
                      bindingsRef.current = next;
                      setConfirmed(false);
                      scheduleConfigurationSave();
                    }} />
                </label>)}
                {actuatorModules.length === 0 && <p>当前构型中没有执行模块。</p>}
              </div>
              {duplicateBinding && <p className="configuration-error">舵机 ID 不能重复。</p>}
              {!allActuatorsBound && actuatorModules.length > 0
                && <p className="configuration-export-status">确认前请给每个执行模块填写舵机 ID。</p>}
              <button className="button primary" type="button"
                disabled={bindingBusy || draftLoading || !editorProject || !allActuatorsBound || duplicateBinding}
                onClick={() => void saveConfiguration(true)}>
                {bindingConfirmed ? "重新确认构型与绑定" : "确认构型与绑定"}
              </button>
            </section>
          )}
          <section className="configuration-export-section" aria-label="STEP 导出">
            <div className="configuration-export-heading"><h3>STEP</h3><span>
              {step?.state === "completed" ? stepExportIsOlder ? `有新修改 · 上次由${stepComputeLabel}生成` : `已生成 · ${stepComputeLabel}`
                : exporting ? "导出中" : draft ? null : "等待输入"}
            </span></div>
            <dl className="configuration-export-facts">
              <div><dt>拓扑</dt><dd>{editedTopology}</dd></div>
            </dl>
            <div className={stepFiles.length > 1 ? "configuration-step-settings split" : "configuration-step-settings"}>
              <label className="configuration-target">
                <span>计算端</span>
                <select value={stepTarget} disabled={!draft || exporting} onChange={(event) => {
                  const target = event.target.value as StepComputeTarget;
                  setStepTarget(target);
                  sessionStorage.setItem(stepComputeStorageKey, target);
                }}>
                  <option value="computer">本机电脑</option>
                  <option value="s100">S100 板端</option>
                </select>
              </label>
              {stepFiles.length > 1 && <label className="configuration-target">
                <span>装配组件</span>
                <select value={stepFile} onChange={(event) => setStepSelection(event.target.value)}>
                  {stepFiles.map((file, index) => <option key={file} value={file}>组件 {index + 1}</option>)}
                </select>
              </label>}
            </div>
            {starting ? <p role="status">正在提交 STEP 任务</p>
              : exporting && step ? <JobProgress job={step} title="STEP 导出进度" />
                : exportError ? <p className="configuration-error" role="alert">{exportError}</p>
                  : step?.state === "failed" ? <p className="configuration-error" role="alert">{step.stage}</p>
                    : step?.state === "completed" ? <p className="configuration-export-status">
                      {stepExportIsOlder ? "构型草稿有新修改，当前显示上次导出的模型。"
                        : `${step.summary?.partial ? "部分构型 · " : ""}${stepFiles.length} 个 STEP 文件`}
                      {stepPreviewCount ? ` · 当前组件 ${stepPreviewCount} 个模块可预览` : ""}
                    </p>
                      : !draft ? <p className="configuration-export-status">等待构型载入。</p>
                        : stepTarget === "s100" && !s100.snapshot
                          ? <p className="configuration-export-status">S100 未连通，请选择本机电脑。</p>
                          : !gates.step ? <p className="configuration-export-status">请先在构型编辑中完成 CAD 碰撞检查。</p>
                            : null}
            <div className="configuration-export-actions">
              <button className="button primary" type="button" disabled={!canStep} onClick={() => void exportStep()}>
                <RefreshCw size={15} aria-hidden="true" />{step?.state === "completed" ? "重新导出 STEP" : "导出 STEP"}
              </button>
              {stepUrl && <button className="button light" type="button" onClick={() => setView("STEP")}>查看模型</button>}
              {stepFile && stepPath && <a className="button light" href={`/api/v1${stepPath}/files/${stepFile}`} download>
                <Download size={15} aria-hidden="true" />下载 STEP
              </a>}
            </div>
          </section>

          <section className="configuration-export-section" aria-label="URDF 导出">
            <div className="configuration-export-heading"><h3>URDF</h3><span>
              {urdfJob?.state === "completed" ? urdfJob.baseline ? "识别基准" : urdfIsOlder ? "上次导出" : "已生成"
                : draft?.project ? null : "等待构型"}
            </span></div>
            <dl className="configuration-export-facts">
              <div><dt>拓扑</dt><dd>{editedTopology}</dd></div>
            </dl>
            {urdfStarting ? <div className="vision-job-progress" role="status">
              <span>URDF 导出任务 · 正在提交</span><progress aria-label="URDF 导出进度" value={0} max={100} /><strong>0%</strong>
            </div>
              : urdfJob && isVisionJobPending(urdfJob) ? <JobProgress job={urdfJob} title="URDF 导出进度" />
                : urdfJob?.state === "failed" ? <p className="configuration-error" role="alert">{urdfJob.stage}</p>
                  : urdfError ? <p className="configuration-error" role="alert">{urdfError}</p>
                    : urdfJob?.state === "completed" ? <p className="configuration-export-status">{urdfIsOlder
                      ? "草稿有新修改，当前显示上次导出的文件。"
                      : `URDF 与 ${urdfMeshCount} 个网格、压缩包已生成`}</p>
                      : !draft ? <p className="configuration-export-status">等待构型载入。</p>
                        : !gates.urdf ? <p className="configuration-export-status">需要完整连通的构型，并通过 CAD 碰撞检查。</p>
                          : archivedUrdf ? <p className="configuration-export-status">已有识别基准 URDF，可重新生成。</p>
                            : null}
            <div className="configuration-export-actions">
              <button className="button primary" type="button" disabled={!canUrdf}
                onClick={() => void editor.current?.exportUrdf()}>
                <RefreshCw size={15} aria-hidden="true" />{urdfJob?.state === "completed" ? "重新生成 URDF" : "生成 URDF"}
              </button>
              {urdfUrl && <button className="button light" type="button" onClick={() => setView("URDF")}>查看模型</button>}
              {urdfZipUrl && <a className="button light" href={urdfZipUrl} download>
                <Download size={15} aria-hidden="true" />下载 ZIP
              </a>}
            </div>
          </section>
        </Panel>
      </div>
    </div>
  );
}
