import { Cpu, House } from "lucide-react";
import { BrandLogo } from "../../components/BrandLogo";
import { navigation, type PageId } from "../navigation";
import type { S100Status } from "../useS100Status";

// 导航从同一份页面注册表生成，侧栏和路由读取相同的页面 ID。
export function Sidebar({
  pageId,
  hasProject,
  homeDraftMode,
  s100,
}: {
  pageId: PageId;
  hasProject: boolean;
  homeDraftMode: boolean;
  s100: S100Status;
}) {
  // 没有工程时只开放设备工作台；首页草稿模式只开放构型与导出。
  const visiblePages = homeDraftMode
    ? navigation.filter((item) => item.id === "configuration")
    : hasProject
      ? navigation
      : navigation.filter((item) => item.id === "workbench");
  return (
    <aside className="sidebar">
      <BrandLogo />
      <div className="sidebar-section-label">机器人工作空间</div>
      <nav aria-label="主导航">
        <a href="#home"><House size={20} /><span>首页</span></a>
        {visiblePages.map((item) => (
          <a
            key={item.id}
            href={`#${item.id}`}
            className={pageId === item.id ? "active" : ""}
            aria-current={pageId === item.id ? "page" : undefined}
          >
            <item.icon size={20} />
            <span>{item.name}</span>
            {pageId === item.id && <span className="nav-active-dot" />}
          </a>
        ))}
      </nav>
      <div className="sidebar-footer">
        <div className="sidebar-device" role="status">
          <span className="device-symbol" aria-hidden="true">
            <Cpu size={20} />
          </span>
          <div>
            <strong>S100 {s100.connection}</strong>
            {s100.snapshot?.imu.reading && <small>IMU 数据在线</small>}
          </div>
          <span className={s100.snapshot ? "dot" : "dot orange"} aria-hidden="true" />
        </div>
      </div>
    </aside>
  );
}
