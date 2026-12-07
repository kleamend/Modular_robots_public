import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, ChevronDown, Focus, ImagePlus, Maximize, Save, ScanLine, Square, Wifi } from "lucide-react";
import { errorMessage, request, type Models } from "../../api/client";
import type { PageProps } from "../../app/types";
import { useConfigurationCamera } from "../../app/useS100CameraFrame";
import { PageTitle, Panel, Pill } from "../../components/ui";
import { JobProgress, ProjectVision } from "./ProjectVision";
import { useLocalVisionInput } from "./useLocalVisionInput";
import { isVisionJobPending, useVisionCapture, type VisionJob } from "./useVisionJobs";

const RecognizedAssembly = lazy(() => import("./RecognizedAssembly"));
const moduleLabels = { servo: "执行模块", imu: "IMU", camera: "相机模块", connection: "连接块" } as const;

function boxStyle([left, top, right, bottom]: Models["ActuatorCandidate"]["box"]) {
  return { left: `${100 * left}%`, top: `${100 * top}%`,
    width: `${100 * (right - left)}%`, height: `${100 * (bottom - top)}%` };
}

function RecognitionStatus({ snapshot, result, saved }: {
  snapshot: PageProps["s100"]["snapshot"];
  result?: VisionJob;
  saved?: Models["ProjectConfiguration"];
}) {
  const cameraModules = snapshot?.cameras.filter((camera) => camera.role === "module").length;
  const moduleTypes = Object.entries(moduleLabels);
  const detections = result?.summary?.detected_modules ?? [];
  const hasDetectionCounts = result && (detections.length > 0 || result.summary?.modules === 0);
  const groups = [
    { title: "在线设备", icon: Wifi, cells: [
      ["舵机", snapshot ? snapshot.servo.servos?.filter((servo) => servo.online).length ?? snapshot.servo.count : "—"],
      ["IMU", snapshot ? Number(Boolean(snapshot.imu.reading)) : "—"],
      ["相机模块", cameraModules ?? "—"],
    ] },
    { title: "本帧识别候选", icon: Focus, cells: moduleTypes.map(([type, label]) => [label,
      hasDetectionCounts ? detections.filter((module) => module.type.toLowerCase() === type).length : "—",
    ]) },
    ...(saved ? [{ title: "已保存构型", icon: CheckCircle2, cells: moduleTypes.map(([type, label]) => [label,
      saved.assembly.modules.filter((module) => module.type === type).length,
    ]) }] : []),
  ];
  return (
    <section className="recognition-status" aria-label="构型识别状态">
      {groups.map(({ title, icon: Icon, cells }) => (
        <div className="recognition-status-group" role="group" aria-label={title} key={title}>
          <div className="recognition-status-label"><Icon aria-hidden="true" />{title}</div>
          <div className="recognition-status-values">
            {cells.map(([label, value]) => <span key={label}>{label}<b>{value}</b></span>)}
          </div>
        </div>
      ))}
    </section>
  );
}

export default function RecognitionPage(props: PageProps) {
  return <RecognitionWorkspace key={props.data.view.project_id ?? ""} {...props} />;
}

function RecognitionWorkspace({ data, act, busy, notify, s100, showProjects, live }: PageProps) {
  const project = data.projects.find(({ id }) => id === data.view.project_id);
  const scan = data.scan && data.scan.status !== "cancelled" ? data.scan : undefined;
  const savedConfiguration = data.configuration?.confirmed ? data.configuration : undefined;
  const [inference, setInference] = useState<"s100" | "local">(() =>
    sessionStorage.getItem("recognition-inference") === "local" ? "local" : "s100");
  const [cameraSource, setCameraSource] = useState<"s100" | "local">(() => {
    const saved = sessionStorage.getItem("recognition-camera-source");
    return saved === "local" || saved === "s100" ? saved : inference;
  });
  const computerInference = inference === "local";
  const computerCamera = cameraSource === "local";
  const input = useLocalVisionInput();
  const configurationCamera = useConfigurationCamera(s100, !computerCamera);
  const preview = computerCamera ? input.preview : configurationCamera.src;
  const [starting, setStarting] = useState(false);
  const [showLive, setShowLive] = useState(false);
  const [submittedPhoto, setSubmittedPhoto] = useState<{ url: string; jobId?: string }>();
  const [modelOpen, setModelOpen] = useState(false);
  const [detailsVisited, setDetailsVisited] = useState(false);
  const [error, setError] = useState("");
  const imageInput = useRef<HTMLInputElement>(null);
  const calibrationInput = useRef<HTMLInputElement>(null);
  const [calibration, setCalibration] = useState<{ configured: boolean; image_width?: number; image_height?: number }>();
  useEffect(() => {
    const controller = new AbortController();
    void request<{ configured: boolean; image_width?: number; image_height?: number }>(
      "/settings/camera-calibration", { signal: controller.signal },
    ).then(setCalibration).catch(() => setCalibration({ configured: false }));
    return () => controller.abort();
  }, []);
  const captureKey = scan?.pending_capture_id ?? scan?.capture_id ?? savedConfiguration?.source_capture_id;
  const vision = useVisionCapture(project?.id, captureKey);
  const job = vision.capture;
  const pending = starting || Boolean(scan?.pending_capture_id) || isVisionJobPending(job);
  const showCapture = pending || (!showLive && Boolean(job));
  const activeJob = !starting && (!scan?.pending_capture_id || scan.pending_capture_id === job?.id) ? job : undefined;
  const result = showCapture && !pending && activeJob?.state === "completed" ? activeJob : undefined;
  const archivedPhoto = activeJob?.artifacts?.includes("original.png")
    ? `/api/v1${vision.capturePath}/files/original.png` : undefined;
  const submittedUrl = submittedPhoto?.url;
  const uploadedPhoto = starting || submittedPhoto?.jobId === activeJob?.id ? submittedUrl : undefined;
  const photo = showCapture ? archivedPhoto ?? uploadedPhoto : undefined;
  const showPreview = !showCapture || (pending && !photo);

  useEffect(() => () => {
    if (submittedUrl) URL.revokeObjectURL(submittedUrl);
  }, [submittedUrl]);

  function resumePreview() {
    setShowLive(true);
    setSubmittedPhoto(undefined);
    setError("");
  }

  async function openConfiguration() {
    if (!project || pending || (!result && !savedConfiguration)) return;
    const key = "configuration-capture:" + project.id;
    if (result) sessionStorage.setItem(key, result.id);
    else sessionStorage.removeItem(key);
    await act("/workspace/navigation", { page: "configuration" }, "PUT");
  }

  async function capture() {
    if (!project || !live || pending) return;
    setStarting(true);
    setError("");
    try {
      const path = `/projects/${project.id}/vision/captures`;
      let accepted: VisionJob;
      if (!computerCamera) {
        // S100 相机只从板端取一次原生 RGB-D，归档原图与推理使用同一帧。
        accepted = await request<VisionJob>(computerInference ? `${path}/s100-camera` : path, {
          method: "POST", body: { host: s100.host }, contextId: data.context_id,
        });
      } else {
        const image = await input.image();
        if (!image || !image.size) throw new Error("未取得当前画面，请重新取景后采集。");
        const url = URL.createObjectURL(image);
        setSubmittedPhoto({ url });
        const query = new URLSearchParams({ camera_source: cameraSource });
        if (!computerInference) query.set("host", s100.host);
        const endpoint = computerInference ? "local" : "s100-image";
        accepted = await request<VisionJob>(`${path}/${endpoint}?${query}`, {
          method: "POST", body: image, contextId: data.context_id,
        });
        setSubmittedPhoto({ url, jobId: accepted.id });
      }
      vision.recordCapture(accepted);
      setShowLive(false);
    } catch (failure) {
      setSubmittedPhoto(undefined);
      setError(errorMessage(failure));
    } finally {
      setStarting(false);
    }
  }

  async function chooseCalibration(file: File) {
    try {
      const payload = JSON.parse(await file.text());
      const result = await request<{ configured: boolean; image_width?: number; image_height?: number }>(
        "/settings/camera-calibration",
        { method: "PUT", body: payload, contextId: data.context_id },
      );
      setCalibration(result);
      setError("");
      notify("本机相机标定已保存。");
    } catch (failure) {
      const message = errorMessage(failure);
      setError(message);
      notify(message);
    }
  }

  function selectInference(next: "s100" | "local") {
    if (inference === next) return;
    setInference(next);
    sessionStorage.setItem("recognition-inference", next);
    setError("");
  }

  function selectCameraSource(next: "s100" | "local") {
    if (cameraSource === next) return;
    if (input.camera) input.toggleCamera();
    setCameraSource(next);
    sessionStorage.setItem("recognition-camera-source", next);
    resumePreview();
  }

  const cameraReady = computerCamera ? input.file || input.ready : preview;
  const inferenceReady = computerInference || s100.snapshot || data.telemetry.s100?.vision?.ready;
  const calibrationReady = !computerCamera || Boolean(calibration?.configured);
  const canCapture = Boolean(project && live && cameraReady && inferenceReady && calibrationReady)
    && !pending && !busy;
  const detected = result?.summary?.detected_modules ?? [];

  function showRecord(id: string) {
    vision.selectCapture(vision.captures.find((item) => item.id === id));
    setShowLive(false);
    setSubmittedPhoto(undefined);
    setError("");
  }

  return (
    <>
      <PageTitle title="识别建模" />
      <RecognitionStatus snapshot={s100.snapshot} result={result} saved={savedConfiguration} />
      <div className="recognition-workspace">
        <Panel className="recognition-preview recognition-camera-preview" title={<><Camera size={22} />识别画面</>}
          action={<div className="recognition-camera-tools">
            {showCapture ? <Pill tone={result ? "green" : "orange"}>{result ? "单帧识别结果" : photo ? "本次采集原图" : "采集中"}</Pill>
              : (computerCamera ? input.ready : preview) && <Pill tone="green">实时</Pill>}
            {!showCapture && !computerCamera && configurationCamera.camera?.capture && <span>{configurationCamera.camera.capture.height}p</span>}
            {!computerCamera && <button type="button" aria-label="拍摄状态" onClick={() => notify(configurationCamera.status)}><Camera size={17} /></button>}
            <button type="button" aria-label="全屏识别画面" onClick={() => void document.getElementById("recognition-camera")
              ?.requestFullscreen().catch(() => notify("浏览器未能进入全屏。"))}><Maximize size={17} /></button>
          </div>}>
          <div className="recognition-preview-toolbar">
            <div className="recognition-toolbar-row">
              <div className="recognition-inference">
                <span id="recognition-camera-source-label">画面来源</span>
                <div className="vision-view-switch" role="group" aria-labelledby="recognition-camera-source-label">
                  <button type="button" aria-pressed={!computerCamera} disabled={pending} onClick={() => selectCameraSource("s100")}>S100 相机</button>
                  <button type="button" aria-pressed={computerCamera} disabled={pending} onClick={() => selectCameraSource("local")}>本机相机或图片</button>
                </div>
              </div>
              <div className="recognition-inference">
                <span id="recognition-inference-label">推理位置</span>
                <div className="vision-view-switch" role="group" aria-labelledby="recognition-inference-label">
                  <button type="button" aria-pressed={!computerInference} disabled={pending} onClick={() => selectInference("s100")}>S100 板端</button>
                  <button type="button" aria-pressed={computerInference} disabled={pending} onClick={() => selectInference("local")}>本机电脑</button>
                </div>
              </div>
            </div>
            <div className="recognition-toolbar-row">
              {computerCamera && <>
                <button type="button" className="button light" disabled={pending} onClick={input.toggleCamera}>
                  <Camera size={16} />{input.camera ? "关闭电脑相机" : "打开电脑相机"}
                </button>
                <button type="button" className="button light" disabled={pending} onClick={() => imageInput.current?.click()}>
                  <ImagePlus size={16} />选择图片
                </button>
                <input ref={imageInput} type="file" aria-label="本机识别图片" hidden accept="image/jpeg,image/png"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) { input.selectFile(file); resumePreview(); }
                    event.target.value = "";
                  }} />
                <button type="button" className="button light" disabled={pending}
                  onClick={() => calibrationInput.current?.click()}>
                  <Focus size={16} />{calibration?.configured
                    ? calibration.image_width && calibration.image_height
                      ? `标定 ${calibration.image_width}×${calibration.image_height}`
                      : "标定已配置"
                    : "选择标定文件"}
                </button>
                <input ref={calibrationInput} type="file" aria-label="本机相机标定 JSON" hidden
                  accept="application/json,.json"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void chooseCalibration(file);
                    event.target.value = "";
                  }} />
                {!calibration?.configured && <small>本机推理需要标定 JSON</small>}
              </>}
              {showCapture && !pending ? <button className="button light" disabled={busy} onClick={resumePreview}>
                <Camera size={17} />返回取景
              </button> : <button className="button primary" disabled={!canCapture} onClick={() => void capture()}>
                <Camera size={17} />{pending ? "正在识别" : "识别当前画面"}
              </button>}
              {scan?.pending_capture_id && <button className="button light"
                disabled={starting || busy} onClick={() => void act(`/scans/cancel?${new URLSearchParams({ scan_id: scan.id })}`)
                  .then((result) => { if (result) resumePreview(); })}>
                <Square size={15} />取消本次识别</button>}
              {computerCamera && input.file && <span className="recognition-image-name" title={input.file.name}>{input.file.name}</span>}
              {!project && <>
                <button className="button primary" onClick={() => showProjects("create")}>创建新工程</button>
                <button className="button light" onClick={() => showProjects("open")}>打开已有工程</button>
              </>}
            </div>
          </div>
          <div className="recognition-preview-body">
            <div className="camera-view" id="recognition-camera">
              {computerCamera && input.camera && <video ref={input.video} className="camera-stream" hidden={!showPreview}
                autoPlay playsInline muted onLoadedData={() => input.setReady(true)} aria-label="电脑相机画面" />}
              {photo ? <div className="recognition-photo">
                <img src={photo} className="camera-stream" alt="本帧识别画面" />
                {detected.map(({ id, box, type }) => box && (
                  <span key={id} className="recognition-photo-detection" style={boxStyle(box)}>
                    <span>{moduleLabels[type.toLowerCase() as keyof typeof moduleLabels] ?? type}</span>
                  </span>
                ))}
              </div> : !showPreview ? <div className="camera-preview-empty" role="status">
                这条记录没有归档原图。
              </div> : !(computerCamera && input.camera) && (preview
                ? <img src={preview} className="camera-stream" alt={computerCamera ? "待识别的本机图片" : "构型相机实时画面"} />
                : <div className="camera-preview-empty" role="status">{computerCamera
                  ? "打开电脑相机，或选择本机图片。" : configurationCamera.status}</div>)}
            </div>
            {isVisionJobPending(activeJob) && activeJob && <JobProgress job={activeJob} title="识别进度" />}
            {(error || vision.captureError || (computerCamera && input.error)) &&
              <p className="vision-error" role="alert">{error || vision.captureError || input.error}</p>}
            {showCapture && job?.state === "failed" && <p className="vision-error" role="alert">{job.stage}</p>}
            {showCapture && job?.state === "cancelled" && <p className="vision-export-hint" role="status">{job.stage}</p>}
          </div>
        </Panel>
        <Panel className="recognition-detail recognition-binding" title={<><Focus size={22} />构型编辑</>}>
          <p className="binding-help">
            {result ? "可在「构型与导出」补加漏检模块、修正连接，并绑定舵机 ID。" : savedConfiguration
              ? "可前往「构型与导出」核对已保存的装配和舵机 ID。"
              : "采集一张画面，识别完成后进入「构型与导出」。"}
          </p>
          {!result && savedConfiguration && <details className="recognition-binding-model"
            onToggle={(event) => setModelOpen(event.currentTarget.open)}>
            <summary>查看已保存构型</summary>
            {modelOpen && <div className="recognition-assembly-scene">
              <Suspense fallback={<p role="status">正在载入实拍构型</p>}>
                <RecognizedAssembly assembly={savedConfiguration.assembly} />
              </Suspense>
            </div>}
          </details>}
          <div className="binding-actions">
            <button className="button primary" type="button" disabled={!project || busy || pending || (!result && !savedConfiguration)}
              onClick={() => void openConfiguration()}>
              <Save size={14} />去构型与导出
            </button>
          </div>
        </Panel>
        <details className="panel recognition-diagnostics" onToggle={(event) => {
          if (event.currentTarget.open) setDetailsVisited(true);
        }}>
          <summary><ScanLine size={21} /><span>识别详情</span><ChevronDown size={18} /></summary>
          {detailsVisited && <ProjectVision vision={vision} connected={Boolean(s100.snapshot)} onSelectCapture={showRecord} />}
        </details>
      </div>
    </>
  );
}
