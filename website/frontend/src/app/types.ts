import type { Workspace } from "../api/client";
import type { S100Status } from "./useS100Status";

// Action 描述 act 的调用方式。比如 act("/scans/complete") 默认发 POST，
// 保存设置可传入第三个参数 "PUT"。await 之后成功拿到快照，失败得到 undefined。
export type Action = (
  path: string,
  body?: unknown,
  method?: string,
) => Promise<Workspace | undefined>;

// Props 是 App 传给子页面的数据和函数。等首份快照到达再挂载页面，所以这里的 data 已可读取。
// busy 用于让页面在请求期间控制按钮状态。notify 会把提示交给 App 统一展示。
export type PageProps = {
  data: Workspace;
  act: Action;
  busy: boolean;
  live: boolean;
  s100: S100Status;
  notify: (message: string) => void;
  showProjects: (dialog: "create" | "open") => void;
};
