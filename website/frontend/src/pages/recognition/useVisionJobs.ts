import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { errorMessage, request, type Models } from "../../api/client";

export type VisionJob = Models["VisionJob"];
type VisionHistory = Models["VisionHistory"];
type SetVisionJob = Dispatch<SetStateAction<VisionJob | undefined>>;
const POLL_INTERVAL_MS = 900;
export const stepComputeStorageKey = "configuration-step-target";

export function isVisionJobPending(job?: VisionJob) {
  return job?.state === "queued" || job?.state === "running";
}

function useJobPolling(
  path: string,
  job: VisionJob | undefined,
  update: SetVisionJob,
  reportError: (message: string) => void,
) {
  const jobId = job?.id;
  const pending = isVisionJobPending(job);
  useEffect(() => {
    if (!pending || !path || !jobId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      try {
        const snapshot = await request<VisionJob>(path, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (snapshot.id !== jobId) throw new Error("视觉服务返回了其他任务的状态，正在重试。");
        // 选择和响应可能同时入队。提交新状态时再核对一次 ID，避免旧页面的响应抢回当前记录。
        update((selected) => selected?.id === jobId ? snapshot : selected);
        reportError("");
        if (!isVisionJobPending(snapshot)) return;
      } catch (failure) {
        if (controller.signal.aborted) return;
        reportError(errorMessage(failure));
      }
      // 等本次请求结束再计时，避免板端响应慢时重复发出状态请求。
      timer = setTimeout(poll, POLL_INTERVAL_MS);
    }
    void poll();
    // 切换记录或离开页面后，不再用旧请求的响应更新新画面。
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, jobId, pending, update, reportError]);
}

export function useVisionCapture(projectId: string | undefined, requestedCaptureId?: string | null) {
  const root = projectId ? `/projects/${projectId}/vision` : "";
  const [captures, setCaptures] = useState<VisionJob[]>([]);
  const [capture, selectCapture] = useState<VisionJob>();
  const [captureError, setCaptureError] = useState("");
  const capturePath = root && capture ? `${root}/captures/${capture.id}` : "";

  useEffect(() => {
    if (!root) return;
    const controller = new AbortController();
    void request<VisionHistory>(root, { signal: controller.signal }).then((history) => {
      if (controller.signal.aborted) return;
      setCaptureError("");
      setCaptures(history.captures);
      // 新采集通知可以切换记录。同一任务已有轮询进度时优先保留，避免被较旧的历史列表覆盖。
      const requested = history.captures.find((job) => job.id === requestedCaptureId);
      selectCapture((current) => {
        if (requested && requested.id !== current?.id) return requested;
        return current ?? history.captures[0];
      });
    }).catch((failure) => {
      if (!controller.signal.aborted) setCaptureError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [root, requestedCaptureId]);

  useJobPolling(capturePath, capture, selectCapture, setCaptureError);
  function recordCapture(job: VisionJob) {
    setCaptures((items) => [job, ...items.filter((item) => item.id !== job.id)]);
    selectCapture(job);
    setCaptureError("");
  }
  return { root, capturePath, capture, captures, selectCapture, recordCapture, captureError };
}

// 每个采集记录单独挂载此 Hook，避免沿用上一帧的导出状态及预览地址。
export function useVisionExport(
  root: string,
  capturePath: string,
  captureId?: string,
  historyPath?: string,
  exportPath?: string,
) {
  const [steps, setSteps] = useState<Record<string, VisionJob | undefined>>({});
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [starting, setStarting] = useState(false);
  const sessionKey = `${root}:${captureId ?? ""}`;
  const step = steps[sessionKey];
  const exportError = errors[sessionKey] ?? "";
  const setStep = useCallback<SetVisionJob>((next) => {
    setSteps((current) => {
      const value = typeof next === "function" ? next(current[sessionKey]) : next;
      return { ...current, [sessionKey]: value };
    });
  }, [sessionKey]);
  const setExportError = useCallback((message: string) => {
    setErrors((current) => ({ ...current, [sessionKey]: message }));
  }, [sessionKey]);
  const exportsPath = exportPath ?? (capturePath ? `${capturePath}/exports` : "");
  const stepPath = step && exportsPath ? `${exportsPath}/${step.id}` : "";

  const resolvedHistoryPath = historyPath ?? (root && captureId
    ? `${root}?${new URLSearchParams({ capture_id: captureId })}` : "");

  useEffect(() => {
    if (!resolvedHistoryPath) return;
    const controller = new AbortController();
    void request<VisionHistory>(resolvedHistoryPath, { signal: controller.signal }).then((history) => {
      // 用户可能已经发起新导出，历史请求迟到时不能覆盖刚提交的任务。
      if (!controller.signal.aborted) setStep((current) => current ?? history.exports?.[0]);
    }).catch((failure) => {
      if (!controller.signal.aborted) setExportError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [resolvedHistoryPath]);

  useJobPolling(stepPath, step, setStep, setExportError);

  async function startExport(computeTarget: "computer" | "s100" = "s100", host?: string,
    stepDraftRevision?: number, project?: Record<string, unknown>) {
    if (!exportsPath) return false;
    setStarting(true);
    setExportError("");
    try {
      const job = await request<VisionJob>(exportsPath, {
        method: "POST",
        body: { compute_target: computeTarget, host, step_draft_revision: stepDraftRevision, project },
      });
      setStep(job);
      return true;
    } catch (failure) {
      setExportError(errorMessage(failure));
      return false;
    } finally {
      setStarting(false);
    }
  }

  return { step, stepPath, starting, exporting: starting || isVisionJobPending(step), exportError, startExport };
}

export function useCaptureUrdf(capturePath: string, completed: boolean) {
  const path = capturePath ? `${capturePath}/urdf` : "";
  const [loaded, setLoaded] = useState<{ path: string; status: Models["UrdfStatus"] }>();
  const status = loaded?.path === path && completed ? loaded?.status : undefined;
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!path || !completed) return;
    const controller = new AbortController();
    void request<Models["UrdfStatus"]>(path, { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setLoaded({ path, status: result });
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [path, completed]);

  async function generate() {
    if (!status?.available || generating) return false;
    setGenerating(true);
    setError("");
    try {
      const result = await request<Models["UrdfExport"]>(path, { method: "POST" });
      setLoaded({ path, status: { available: true, result } });
      return true;
    } catch (failure) {
      setError(errorMessage(failure));
      return false;
    } finally {
      setGenerating(false);
    }
  }

  return { path, status, generating, error, generate };
}
