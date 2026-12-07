import { useCallback, useEffect, useState } from "react";
import { errorMessage, request, type Workspace } from "../api/client";
import type { Action } from "./types";

const CONNECTION_ERROR = "后端连接失败，请检查工作台服务是否已启动。";
const MESSAGE_ERROR = "状态消息格式异常，请检查前后端接口版本。";
const SNAPSHOT_TIMEOUT_MS = 2500;
const INITIAL_RETRY_MS = 1000;
const MAX_RETRY_MS = 10_000;

function latestSnapshot(current: Workspace | null, incoming: Workspace): Workspace {
  // 服务重启后版本从头计数。同一实例内先比较业务修改版本，再比较同版本的遥测序号。
  if (current?.instance_id !== incoming.instance_id) return incoming;
  if (incoming.revision !== current.revision) {
    return incoming.revision > current.revision ? incoming : current;
  }
  return incoming.telemetry.sequence >= current.telemetry.sequence ? incoming : current;
}

function parseSnapshot(message: string): Workspace {
  const snapshot: Workspace | null = JSON.parse(message);
  // 能解析成 JSON 也可能是 null 或其他版本的消息。排序字段缺失时保留上一份有效快照。
  if (!snapshot?.instance_id || !Number.isInteger(snapshot.revision) ||
      !Number.isInteger(snapshot.telemetry?.sequence)) {
    throw new Error(MESSAGE_ERROR);
  }
  return snapshot;
}

// 工作空间快照包括构型、遥测、会话和作业。页面共用同一份快照与命令入口。
export function useWorkspace() {
  const [data, setData] = useState<Workspace | null>(null);
  const [live, setLive] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(0);

  const merge = useCallback((incoming: Workspace) => {
    setData((current) => latestSnapshot(current, incoming));
    // 收到有效快照即清除连接层的错误，页面操作错误仍保留在原位置供用户查看。
    setError((message) => (message === CONNECTION_ERROR || message === MESSAGE_ERROR ? "" : message));
  }, []);

  // Effect 负责浏览器与后端的连接。页面挂载时启动，断线后在同一个 Effect 里重新连接。
  useEffect(() => {
    let disconnect: () => void;
    let retryTimer: number | undefined;
    let snapshotTimer: number | undefined;
    let failures = 0;
    setLive(false);

    const connect = () => {
      const controller = new AbortController();
      const { signal } = controller;
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(
        `${protocol}//${location.host}/ws/v1/workspace`,
      );

      // HTTP 仅负责首屏。若实时快照已到达，忽略迟到的 HTTP，避免服务刚重启时切回旧实例。
      let receivedLiveSnapshot = false;
      request<Workspace>("/workspace", { signal })
        .then((snapshot) => {
          if (!signal.aborted && !receivedLiveSnapshot) merge(snapshot);
        })
        .catch(() => {
          if (!signal.aborted && !receivedLiveSnapshot) setError(CONNECTION_ERROR);
        });

      socket.onmessage = (event) => {
        let snapshot: Workspace;
        try {
          snapshot = parseSnapshot(event.data);
        } catch {
          setError(MESSAGE_ERROR);
          return;
        }
        receivedLiveSnapshot = true;
        merge(snapshot);
        failures = 0;

        // 收到快照才表示实时通道可用。每条消息刷新同一个超时计时器。
        setLive(true);
        window.clearTimeout(snapshotTimer);
        snapshotTimer = window.setTimeout(
          () => setLive(false),
          SNAPSHOT_TIMEOUT_MS,
        );
      };
      socket.onclose = () => {
        // 保留本次 HTTP 首屏请求作为后备，开始下一次连接时再取消。
        setLive(false);
        window.clearTimeout(snapshotTimer);
        // 连续断线时按 1 秒、2 秒、4 秒等逐渐延长重试间隔，最多等 10 秒。
        const delay = Math.min(INITIAL_RETRY_MS * 2 ** failures, MAX_RETRY_MS);
        failures += 1;
        retryTimer = window.setTimeout(() => {
          disconnect();
          connect();
        }, delay);
      };
      disconnect = () => {
        controller.abort();
        socket.onmessage = null;
        socket.onclose = null;
        socket.close();
      };
    };
    connect();

    // React 开发模式会重新运行 Effect。清理旧连接和计时器可避免收到重复的快照。
    return () => {
      window.clearTimeout(retryTimer);
      window.clearTimeout(snapshotTimer);
      disconnect();
    };
  }, [merge]);

  const act: Action = async (path, body, method = "POST") => {
    // act 是页面发命令的公共入口。成功时把响应交给 merge，所有页面便能读取更新后的状态。
    // 比如保存设置时仍可能点击软件停止，所以用计数记录正在处理的请求。
    // finally 在请求成功或失败时都会执行。计数归零，App 才结束等待提示。
    setPending((count) => count + 1);
    try {
      const result = await request<Workspace>(path, {
        method,
        body,
        contextId: data?.context_id,
      });
      merge(result);
      setError("");
      return result;
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending((count) => count - 1);
    }
  };

  return {
    data,
    act,
    busy: pending > 0,
    error,
    live,
    notify: setError,
  };
}
