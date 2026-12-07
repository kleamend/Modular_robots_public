import { lazy } from "react";
import {
  House,
  PanelsTopLeft,
  Box,
  Gamepad2,
  ChartNoAxesColumnIncreasing,
  Cpu,
  PackageOpen,
} from "lucide-react";
// 工作区外壳和侧栏共用这份路由表。id 对应网址 # 后面的名字，component 指向页面文件。
// lazy 表示浏览器第一次打开该页时才加载它的代码，加载期间由工作区外壳显示等待提示。
export const navigation = [
  {
    id: "workbench",
    name: "工作台",
    icon: PanelsTopLeft,
    component: lazy(() => import("../pages/workbench/WorkbenchPage")),
  },
  {
    id: "recognition",
    name: "识别建模",
    icon: Box,
    component: lazy(async () => ({ default: (await import("../pages/PublicFeatureNotes")).PublicRecognition })),
  },
  {
    id: "configuration",
    name: "构型与导出",
    icon: PackageOpen,
    component: lazy(async () => ({ default: (await import("../pages/PublicFeatureNotes")).PublicExport })),
  },
  {
    id: "twin",
    name: "数字孪生",
    icon: Gamepad2,
    component: lazy(() => import("../pages/twin/TwinPage")),
  },
  {
    id: "assets",
    name: "训练与部署",
    icon: Cpu,
    component: lazy(() => import("../pages/assets/TrainingDeploymentPage")),
  },
  {
    id: "data",
    name: "数据与回放",
    icon: ChartNoAxesColumnIncreasing,
    component: lazy(() => import("../pages/data-replay/DataReplayPage")),
  },
] as const;

export type NavigationItem = (typeof navigation)[number];
export type PageId = NavigationItem["id"];
