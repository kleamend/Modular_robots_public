import { useEffect, useLayoutEffect, useRef } from "react";
import { errorMessage, request, type Models } from "../../api/client";

type Positions = Record<string, number>;
const FOLLOW_INTERVAL_MS = 100;
const BOARD_UPRIGHT_DEG = 90;

// S100 网页坐标的 90° 是实物舵机 157.5°，也是 GLB 关节的 0 弧度。
export const angleFromBoard = (angle: number) => (angle - BOARD_UPRIGHT_DEG) * Math.PI / 180;
export const angleToBoard = (angle: number) => Math.max(0, Math.min(180, BOARD_UPRIGHT_DEG + angle * 180 / Math.PI));

export function s100Targets(host: string, positions: Positions, speed: number): Models["S100JointTargets"] {
  const angles = Object.entries(positions).map(([moduleId, angle]) => [moduleId, angleToBoard(angle)]);
  return { host, angles_deg: Object.fromEntries(angles), speed_deg_s: speed };
}

export function useS100Follow(enabled: boolean, host: string, contextId: string, speed: number,
                             notify: (message: string) => void) {
  const settings = useRef({ enabled, host, contextId, speed, notify });
  const queue = useRef({
    latest: null as Positions | null,
    timer: undefined as number | undefined,
    sending: false,
    lastSentAt: -Infinity,
    generation: 0,
  });

  function clear() {
    const state = queue.current;
    window.clearTimeout(state.timer);
    state.timer = undefined;
    state.latest = null;
    // 已发出的请求无法撤回。递增代次，让旧请求的迟到报错不干扰新的操作。
    state.generation += 1;
  }

  useLayoutEffect(() => {
    settings.current = { enabled, host, contextId, speed, notify };
    if (!enabled) clear();
  }, [enabled, host, contextId, speed, notify]);
  useEffect(() => clear, [host, contextId]);

  function schedule() {
    const state = queue.current;
    if (!state.latest || state.sending || state.timer !== undefined || !settings.current.enabled) return;
    const wait = Math.max(0, FOLLOW_INTERVAL_MS - (performance.now() - state.lastSentAt));
    state.timer = window.setTimeout(async () => {
      state.timer = undefined;
      const positions = state.latest;
      const current = settings.current;
      if (!positions || !current.enabled) return;
      // 一次只发一组。请求在途时用最新角度覆盖同一关节的上一帧。
      state.latest = null;
      state.sending = true;
      state.lastSentAt = performance.now();
      const generation = state.generation;
      try {
        await request("/control/s100-targets", { method: "POST", contextId: current.contextId,
          body: s100Targets(current.host, positions, current.speed) });
      } catch (error) {
        if (state.generation === generation) {
          clear();
          current.notify(errorMessage(error));
        }
      } finally {
        state.sending = false;
        schedule();
      }
    }, wait);
  }

  function send(positions: Positions) {
    if (!settings.current.enabled) return;
    // 等待发送时只保留各模块的最新目标，多关节拖动合并到同一次下发。
    queue.current.latest = { ...queue.current.latest, ...positions };
    schedule();
  }

  return { send, clear };
}
