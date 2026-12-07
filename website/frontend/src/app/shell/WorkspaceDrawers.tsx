import {
  ArrowUpRight,
  LoaderCircle,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { Sheet } from "../../components/Sheet";
import { Empty, formatTime, Pill, statusText } from "../../components/ui";
import type { Models } from "../../api/client";
import type { PageProps } from "../types";
import { useDiagnostics } from "../useDiagnostics";

export function JobsDrawer({
  jobs,
  close,
}: {
  jobs: Models["Job"][];
  close: () => void;
}) {
  return (
    <Sheet title="后台作业" close={close}>
      {jobs.length === 0 ? (
        <Empty>暂无作业，可前往训练与部署页创建。</Empty>
      ) : (
        jobs.map((job) => (
          <div className="drawer-job" key={job.id}>
            <strong>{job.name}</strong>
            <Pill tone="blue">{statusText[job.status]}</Pill>
            <p>
              {job.stages[job.stage]} · {formatTime(job.created_at)}
            </p>
            <a className="text-link" href="#assets" onClick={close}>
              查看训练与部署
              <ArrowUpRight size={14} />
            </a>
          </div>
        ))
      )}
    </Sheet>
  );
}

export function AgentDrawer({
  close,
  notify,
}: {
  close: () => void;
  notify: PageProps["notify"];
}) {
  const { diagnostics, loading: diagnosing, refresh } = useDiagnostics(notify);
  return (
    <Sheet title="本地诊断" close={close}>
      <div className="agent-intro">
        <Sparkles size={28} />
        <h3>设备与部署诊断</h3>
        <p>查看模拟设备和本地作业的当前状态。</p>
        <Pill>本地模拟</Pill>
      </div>
      <button
        className="button light full"
        disabled={diagnosing}
        onClick={refresh}
      >
        {diagnosing ? (
          <LoaderCircle className="spinning" size={16} />
        ) : (
          <ShieldCheck size={16} />
        )}
        刷新诊断
      </button>
      {diagnostics.map((item) => (
        <div className="diagnostic" key={item.title}>
          <span className={item.passed ? "dot" : "dot orange"} />
          <div>
            <strong>{item.title}</strong>
            <p>{item.detail}</p>
          </div>
        </div>
      ))}
    </Sheet>
  );
}
