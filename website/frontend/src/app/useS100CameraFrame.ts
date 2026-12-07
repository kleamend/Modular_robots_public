import type { Models } from "../api/client";
import type { S100Status } from "./useS100Status";

type CameraRole = "module" | "configuration";

export function useS100CameraFrame(_host: string | undefined, _role: CameraRole): string | undefined {
  return undefined;
}

export function useConfigurationCamera(_s100: S100Status, _enabled = true): {
  camera?: Models["S100Camera"];
  src?: string;
  status: string;
} {
  return { status: "公开演示 · 相机未连接" };
}
