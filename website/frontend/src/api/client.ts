import type { components } from "./schema";

// OpenAPI 描述了后端接口接受和返回哪些字段。schema.d.ts 由它生成。
// 这里给常用类型取短名字，页面用 Workspace 就能查看整份工作空间快照的字段。
export type Models = components["schemas"];
export type Workspace = Models["Workspace"];
export type Robot = Models["RobotDescription"];
export type Telemetry = Models["Telemetry"];
export type Replay = Models["Replay"];
export type Validation = Models["ValidationResult"];
export type Diagnostic = Models["Diagnostic"];

type RequestOptions = {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  contextId?: string;
};

export async function request<T>(
  path: string,
  { method = "GET", body, signal, contextId }: RequestOptions = {},
): Promise<T> {
  // 页面传入 /workspace 等相对路径，这里统一拼接 API 前缀。
  // 开发时 Vite 将请求转给 FastAPI，浏览器只需要访问当前网站的地址。
  // T 供 TypeScript 检查调用方使用的字段。后端实际返回的数据由接口定义决定。
  const headers = new Headers();
  if (body !== undefined) headers.set("Content-Type", body instanceof Blob ? body.type : "application/json");
  // 后端用上下文标识确认命令来自当前工程和绑定。切换工程前发出的迟到请求会被拦住。
  if (contextId) headers.set("X-Workspace-Context", contextId);
  const response = await fetch(`/api/v1${path}`, {
    method,
    signal,
    headers,
    body: body === undefined || body instanceof Blob ? body : JSON.stringify(body),
  });
  if (!response.ok) {
    // 业务错误统一使用 message。代理也可能返回 HTML，因此只在 HTTP 错误处做解析兜底。
    const error: Models["ErrorDetail"] | null = await response
      .json()
      .catch(() => null);
    throw new Error(error?.message ?? `请求失败 (${response.status})`);
  }
  return response.json() as Promise<T>;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
