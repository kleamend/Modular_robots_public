import type { ReactNode } from "react";
import { ArrowUpRight, Check, Circle, LoaderCircle } from "lucide-react";

export function Panel({
  title,
  detail,
  action,
  className = "",
  children,
}: {
  title?: ReactNode;
  detail?: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`panel ${className}`}>
      {title && (
        <div className="panel-heading">
          <div>
            <h2>{title}</h2>
            {detail && <p>{detail}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Pill({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "blue" | "orange" | "green" | "red";
}) {
  return (
    <span className={`pill ${tone}`}>
      <span />
      {children}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="empty">
      <Circle size={24} strokeWidth={1.2} />
      <p>{children}</p>
    </div>
  );
}

export function PageTitle({
  title,
  detail,
  action,
}: {
  title: string;
  detail?: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-title">
      <div>
        <h1>{title}</h1>
        {detail && <p>{detail}</p>}
      </div>
      {action}
    </div>
  );
}

export function Metric({
  label,
  value,
  detail,
}: {
  label: string;
  value: ReactNode;
  detail: string;
}) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}

export function Stage({
  name,
  status,
}: {
  name: string;
  status: "done" | "active" | "waiting";
}) {
  return (
    <div className={`stage ${status}`}>
      {status === "done" ? (
        <Check size={15} />
      ) : status === "active" ? (
        <LoaderCircle size={15} className="spinning" />
      ) : (
        <Circle size={15} />
      )}
      <span>{name}</span>
    </div>
  );
}

export function NavLink({
  page,
  children,
}: {
  page: string;
  children: ReactNode;
}) {
  return (
    <a className="text-link" href={`#${page}`}>
      {children}
      <ArrowUpRight size={15} />
    </a>
  );
}

export function formatTime(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export const statusText: Record<string, string> = {
  idle: "待机",
  manual: "手动控制",
  task: "任务运行中",
  stopped: "软件停止",
  recording: "记录中",
  completed: "已完成",
  interrupted: "已中断",
  cancelled: "已取消",
  queued: "排队中",
  running: "运行中",
  failed: "失败",
  scanning: "识别中",
  ready: "待确认",
  confirmed: "已保存",
};
