import { useEffect, useState } from "react";
import { errorMessage, request, type Diagnostic } from "../api/client";
import type { PageProps } from "./types";

// 顶栏抽屉和任务页共用诊断请求逻辑。每个入口都只在打开、构型变化或手动刷新时读取。
export function useDiagnostics(
  notify: PageProps["notify"],
  versionKey?: string,
) {
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshCount, setRefreshCount] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    request<Diagnostic[]>("/diagnostics", { signal: controller.signal })
      .then((items) => {
        // 请求完成后构型仍可能被切换。由当前轮次决定是否显示诊断结果。
        if (!controller.signal.aborted) setDiagnostics(items);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) notify(errorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [notify, versionKey, refreshCount]);

  return {
    diagnostics,
    loading,
    refresh: () => setRefreshCount((count) => count + 1),
  };
}
