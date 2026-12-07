import { useEffect, useRef, type MouseEvent } from "react";
import type { Models, Workspace } from "../api/client";
import { navigation, type PageId } from "./navigation";
import type { Action } from "./types";

type NavigationRequest = Models["NavigationRequest"];
type ProjectDialog = NonNullable<NavigationRequest["dialog"]>;
type WorkspacePage = "home" | PageId;

function pageFromLink(event: MouseEvent<HTMLDivElement>): WorkspacePage | undefined {
  // 只拦截普通左键点击。文档链接和用组合键打开新标签页仍由浏览器处理。
  const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
  if (event.defaultPrevented || event.button !== 0 || modified || !(event.target instanceof Element)) {
    return;
  }
  const anchor = event.target.closest<HTMLAnchorElement>("a[href^='#']");
  const id = anchor?.hash.slice(1);
  if (id === "tasks") return "assets";
  return id === "home" ? id : navigation.find((entry) => entry.id === id)?.id;
}

// 两个屏幕共用后端记录的页面。点击链接先提交请求，等快照回来后再渲染对应页面。
export function useSharedNavigation(data: Workspace | null, act: Action) {
  const view = data?.view;
  // 兼容旧版后端返回的页面 ID。
  const page = view?.page === "settings" ? "workbench"
    : view?.page === "tasks" ? "assets" : view?.page ?? "home";
  const projectId = view?.project_id;
  const hasView = Boolean(view);
  const previousProjectId = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (!hasView) return;
    if (previousProjectId.current !== undefined && previousProjectId.current !== (projectId ?? null)) {
      sessionStorage.removeItem("configuration-urdf-draft");
    }
    previousProjectId.current = projectId ?? null;
  }, [hasView, projectId]);

  useEffect(() => {
    // 地址栏反映收到的页面。replaceState 只更新地址，可以避免另一个屏幕重复发出切页请求。
    const address = page === "home" ? location.pathname + location.search : `#${page}`;
    history.replaceState(null, "", address);
    window.scrollTo(0, 0);
  }, [page, projectId]);

  function updateView(view: NavigationRequest) {
    void act("/workspace/navigation", view, "PUT");
  }

  function showProjects(next: ProjectDialog) {
    // 打开工程时默认选中当前工程。当前工程已不存在时，按快照顺序选中首项。
    const projects = data?.projects?.filter(
      (project) => project.id === projectId
        || (project.profile !== "arm" && project.profile !== "quadruped"),
    );
    const selected = projects?.find((project) => project.id === projectId) ?? projects?.[0];
    updateView({ page, dialog: next, selection: next === "open" ? selected?.id : undefined });
  }

  function selectProject(projectId: string) {
    sessionStorage.removeItem("configuration-urdf-draft");
    updateView({ page, dialog: "open", selection: projectId });
  }

  function closeDialog() {
    updateView({ page });
  }

  function handleLink(event: MouseEvent<HTMLDivElement>) {
    const destination = pageFromLink(event);
    if (!destination) return;
    event.preventDefault();
    if (destination !== "configuration") sessionStorage.removeItem("configuration-urdf-draft");
    // 从首页进入设备工作台时关闭当前工程；从工程页面切到工作台则保留工程。
    // 初始快照到达前也拦截哈希跳转，等服务端确认页面后再更新地址栏。
    if (data) updateView(destination === "workbench" && page === "home"
      ? { page: destination, close_project: true }
      : { page: destination });
  }

  return { page, dialog: view?.dialog, showProjects, selectProject, closeDialog, handleLink };
}
