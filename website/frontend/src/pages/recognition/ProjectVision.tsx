import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Download, Image } from "lucide-react";
import { VisionStageImage } from "./VisionStageImage";
import { findDistinctStages, getRecognitionStageImages, stageLabel } from "./visionStages";
import { isVisionJobPending, useCaptureUrdf, useVisionCapture, useVisionExport, type VisionJob } from "./useVisionJobs";

const GeometryPreview = lazy(() => import("./GeometryPreview"));

const captureDownloads = [
  { file: "observation.json", label: "下载识别明细 JSON" },
  { file: "configuration.json", label: "下载构型 JSON" },
];

function previewArtifact(stepFile: string) {
  return stepFile.replace(/\.step$/, ".stl");
}

export function selectExportFiles(job: VisionJob | undefined, selected?: string) {
  const archived = new Set(job?.state === "completed" ? job.artifacts : []);
  const stepFiles = [...archived].filter((name) => name.endsWith(".step"));
  // STEP 是下载源文件。只有同编号的 STL 也已归档时才显示三维预览，缺一份时仍保留 STEP 下载。
  const preferred = selected && stepFiles.includes(selected) ? selected : undefined;
  const pickedStep = preferred ?? stepFiles.find((name) => archived.has(previewArtifact(name))) ?? stepFiles[0];
  const stl = pickedStep ? previewArtifact(pickedStep) : undefined;
  return { stepFiles, pickedStep, previewFile: stl && archived.has(stl) ? stl : undefined };
}

export function JobProgress({ job, title }: { job: VisionJob; title: string }) {
  return (
    <div className="vision-job-progress" role="status">
      <span>{title} · {stageLabel(job.stage)}</span>
      <progress aria-label={title} value={job.percent} max={100} />
      <strong>{job.percent}%</strong>
    </div>
  );
}

export function ProjectVision({ vision, connected, onSelectCapture }: {
  vision: ReturnType<typeof useVisionCapture>;
  connected: boolean;
  onSelectCapture: (id: string) => void;
}) {
  const [stage, setStage] = useState<string>();
  // 按单帧重置导出及预览，阶段偏好由工程级组件保留。
  return <CaptureVision key={vision.capture?.id} {...vision} connected={connected}
    stage={stage} selectStage={setStage} onSelectCapture={onSelectCapture} />;
}

function CaptureVision({ root, capturePath, capture, captures, connected,
  stage, selectStage, onSelectCapture }: {
  root: string;
  capturePath: string;
  capture?: VisionJob;
  captures: VisionJob[];
  connected: boolean;
  stage?: string;
  selectStage: (stage: string) => void;
  onSelectCapture: (id: string) => void;
}) {
  const { step, stepPath, starting, exporting, exportError, startExport } = useVisionExport(root, capturePath, capture?.id);
  const urdf = useCaptureUrdf(capturePath, capture?.state === "completed");
  const [file, setFile] = useState<string>();
  const [tab, setTab] = useState<"stages" | "step" | "urdf">("stages");
  const artifacts = capture?.artifacts;
  const images = useMemo(() => getRecognitionStageImages(artifacts ?? []), [artifacts]);
  const imagesPath = `/api/v1${capturePath}/files`;
  const [stageList, setStageList] = useState<{ images: typeof images; options: string[] }>();

  useEffect(() => {
    if (!capturePath || images.size < 2) return;
    const controller = new AbortController();
    void findDistinctStages(imagesPath, images, controller.signal).then((options) => {
      if (!controller.signal.aborted) setStageList({ images, options });
    });
    return () => controller.abort();
  }, [capturePath, images, imagesPath]);

  async function handleExport() {
    if (await startExport()) {
      setFile(undefined);
      setTab("stages");
    }
  }

  const defaultStage = images.has("assembly") ? "assembly" : images.keys().next().value;
  const stageOptions = stageList?.images === images ? stageList.options : defaultStage ? [defaultStage] : [];
  const selectedStage = stage && stageOptions.includes(stage) ? stage
    : defaultStage && stageOptions.includes(defaultStage) ? defaultStage : stageOptions[0];
  const picked = selectedStage ? images.get(selectedStage) : undefined;
  const { stepFiles, pickedStep, previewFile } = selectExportFiles(step, file);
  const jsonDownloads = capture?.state === "completed"
    ? captureDownloads.filter(({ file }) => capture.artifacts?.includes(file)) : [];
  const stepUrl = !starting && previewFile ? "/api/v1" + stepPath + "/files/" + previewFile : undefined;
  const urdfResult = urdf.status?.result;
  const urdfFiles = `/api/v1${urdf.path}/files/`;
  const urdfUrl = urdfResult ? urdfFiles + urdfResult.model_file : undefined;
  const previewUrl = tab === "step" ? stepUrl : tab === "urdf" ? urdfUrl : undefined;
  const previewFormat = tab === "urdf" ? "URDF" : "STEP";
  const localInference = capture?.host === null;
  const canExport = !localInference && capture?.state === "completed" && capture.summary?.can_export;
  const summary = capture?.summary;
  const modules = summary?.detected_modules ?? [];
  const links = summary?.inferred_links ?? [];
  const shortId = (id: string) => id.replace(/^frame-\d+-module-/, "M");

  return (<>
    <div className="project-vision">
      <div className="recognition-preview-toolbar">
        {(captures.length > 0 || selectedStage) && <div className="recognition-toolbar-row">
          {captures.length > 0 && (
            <label className="vision-history">
              <span>采集记录</span>
              <select value={capture?.id ?? ""} disabled={exporting || isVisionJobPending(capture)}
                onChange={(event) => onSelectCapture(event.target.value)}>
                {captures.map((item) => <option key={item.id} value={item.id}>
                  {new Date(item.created_at).toLocaleString("zh-CN", { hour12: false })} · {(
                    item.camera_source ?? (item.host === null ? "local" : "s100")) === "local" ? "本机画面" : "S100 相机"}
                  {` → ${item.host === null ? "电脑" : "S100"}推理`}
                </option>)}
              </select>
            </label>
          )}
          {selectedStage && <label className="vision-stage-select">
            <span>阶段画面</span>
            <select value={selectedStage} disabled={stageOptions.length < 2}
              onChange={(event) => { selectStage(event.target.value); setTab("stages"); }}>
              {stageOptions.map((name) => <option key={name} value={name}>{stageLabel(name)}</option>)}
            </select>
          </label>}
        </div>}
        {(stepUrl || urdfUrl || jsonDownloads.length > 0) && <div className="recognition-toolbar-row">
          {(stepUrl || urdfUrl) && <div className="vision-view-switch" role="group" aria-label="可视化类型">
            <button type="button" aria-pressed={!previewUrl} onClick={() => setTab("stages")}>识别阶段</button>
            {stepUrl && <button type="button" aria-pressed={tab === "step"} onClick={() => setTab("step")}>STEP 预览</button>}
            {urdfUrl && <button type="button" aria-pressed={tab === "urdf"} onClick={() => setTab("urdf")}>URDF 预览</button>}
          </div>}
          {jsonDownloads.length > 0 && <div className="vision-downloads">
            {jsonDownloads.map(({ file, label }) => <a key={file} className="button light"
              href={"/api/v1" + capturePath + "/files/" + file} download={file}>
              <Download size={16} /> {label}
            </a>)}
          </div>}
        </div>}
      </div>
      <div className="recognition-preview-body">
        {previewUrl ? (
          <div className="recognition-media vision-image-frame vision-step-frame">
            <Suspense fallback={<div className="vision-placeholder">正在加载三维预览</div>}>
              <GeometryPreview key={previewUrl} url={previewUrl} format={previewFormat} />
            </Suspense>
          </div>
        ) : picked && selectedStage ? (
          <VisionStageImage key={picked} source={`${imagesPath}/${picked}`}
            label={stageLabel(selectedStage)} original={selectedStage === "original"} />
        ) : (
          <div className="recognition-media vision-image-frame">
            <div className="vision-placeholder"><Image size={22} />{!root ? "创建或打开工程后即可采集构型。"
              : isVisionJobPending(capture) ? "识别完成后可查看阶段画面。"
                : capture ? "这条记录没有阶段画面。" : "采集后可查看阶段画面。"}</div>
          </div>
        )}
        {capture?.state === "completed" && summary && (
          <details className="vision-structure">
            <summary>本帧识别结果 · {summary.modules} 个模块 · {summary.faces} 个面 · {summary.connections} 条候选连接</summary>
            {modules.length > 0 && (
              <ul>{modules.map((module) => <li key={module.id}>
                {shortId(module.id)} · {module.type} · {module.face_ids.length} 个关联面
              </li>)}</ul>
            )}
            {links.length > 0 && (
              <ul>{links.map((link) => <li key={link.map((end) => end.module_id + end.interface_face).join("-")}>
                {link.map((end) => shortId(end.module_id) + "." + end.interface_face).join(" ↔ ")}
              </li>)}</ul>
            )}
          </details>
        )}
      </div>
    </div>
    <details className="vision-structure">
      <summary>装配导出</summary>
      <div className="project-step-export">
        <section className="vision-export-format" aria-label="STEP 导出">
          <div className="vision-export-heading">
            <h3>STEP</h3>
            <button type="button" className="button light" disabled={!canExport || !connected || exporting}
              onClick={() => void handleExport()}>导出 STEP</button>
          </div>
          {starting ? <p className="vision-export-hint" role="status">正在提交导出任务</p>
            : step && step.state !== "failed" && step.state !== "cancelled" && <JobProgress job={step} title="STEP 导出进度" />}
          {exportError && <p className="vision-error" role="alert">{exportError}</p>}
          {step?.state === "failed" && <p className="vision-error" role="alert">{step.stage}</p>}
          {step?.state === "cancelled" && <p className="vision-export-hint" role="status">{step.stage}</p>}
          {!step && !starting && !exportError && !canExport && (
            <p className="vision-export-hint">{isVisionJobPending(capture) ? "识别完成后可查看导出选项。"
              : localInference ? "STEP 导出需要在 S100 上推理的记录。"
              : capture?.state === "completed" ? "当前采集记录没有可导出的装配。" : "先采集构型，再导出 STEP。"}</p>
          )}
          {pickedStep && !starting && (
            <div className="vision-downloads">
              {stepFiles.length > 1 && <label>装配组件 <select value={pickedStep} onChange={(event) => setFile(event.target.value)}>
                {stepFiles.map((name, index) => <option key={name} value={name}>组件 {index + 1}</option>)}
              </select></label>}
              <a className="button light" href={"/api/v1" + stepPath + "/files/" + pickedStep} download>
                <Download size={16} /> 下载 STEP
              </a>
              {step?.summary?.partial && <span>部分装配</span>}
            </div>
          )}
        </section>
        <section className="vision-export-format" aria-label="URDF 导出">
          <div className="vision-export-heading">
            <h3>URDF</h3>
            {urdfResult ? (
              <a className="button light" href={urdfFiles + urdfResult.archive_file} aria-label="下载 URDF ZIP" download>
                <Download size={16} /> 下载 ZIP
              </a>
            ) : (
              <button type="button" className="button light" disabled={!urdf.status?.available || urdf.generating}
                onClick={() => void urdf.generate().then((result) => { if (result) setTab("urdf"); })}>
                {urdf.generating ? "正在生成" : "生成 URDF"}
              </button>
            )}
          </div>
          {urdf.error ? <p className="vision-error" role="alert">{urdf.error}</p>
            : urdf.generating ? <p className="vision-export-hint" role="status">正在归档模型和网格文件。</p>
            : urdfResult ? <p className="vision-export-hint">本帧候选装配 · {urdfResult.module_count} 个模块 · 关节零位预览</p>
            : <p className="vision-export-hint">{urdf.status?.reason ?? (urdf.status?.available ? "基于本帧识别结果生成仿真模型。"
              : capture?.state === "completed" ? "正在检查本帧装配。" : "请选择一条已完成的采集记录。")}</p>}
        </section>
      </div>
    </details>
  </>);
}
