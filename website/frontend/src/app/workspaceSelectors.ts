import type { Models, Workspace } from "../api/client";

// 页面只用这些条件决定展示和按钮状态。最终能否执行以服务端为准。
type ActiveScan = NonNullable<Workspace["scan"]> & {
  status: "scanning" | "ready";
};

export function isScanActive(scan: Workspace["scan"]): scan is ActiveScan {
  return scan?.status === "scanning" || scan?.status === "ready";
}

export function isJobPending(job: Models["Job"]) {
  return job.status === "queued" || job.status === "running";
}

export function robotVersionKey({ context_id, robot }: Workspace) {
  // 同一构型切换版本、重新标定或服务重启后，需要重新读取相关诊断与校验。
  return [
    context_id,
    robot.id,
    robot.assembly_version,
    robot.calibration_version,
  ].join(":");
}
