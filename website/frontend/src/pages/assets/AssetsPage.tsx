import { useEffect, useState } from "react";
import {
  Activity, ArrowRight, Bot, Box, CheckCircle2, Code2, Cpu, Database, Download, FileJson, FlaskConical,
  GitBranch, Layers3, Plus, Rocket, RotateCcw, ShieldCheck,
} from "lucide-react";
import { errorMessage, request, type Validation } from "../../api/client";
import type { PageProps } from "../../app/types";
import { isScanActive, robotVersionKey } from "../../app/workspaceSelectors";
import { PhysicalModuleLibrary } from "./PhysicalModuleLibrary";
import { Empty, formatTime, NavLink, Panel, Pill } from "../../components/ui";
import { useDiagnostics } from "../../app/useDiagnostics";

const categories = [
  { id: "models", title: "模型与程序", icon: Code2 },
  { id: "deployments", title: "部署记录", icon: Layers3 },
  { id: "modules", title: "模块库", icon: Box },
  {
    id: "assemblies",
    title: "构型档案",
    icon: GitBranch,
  },
] as const;

export function DeploymentAssets({ data, act, busy, notify, artifactId, selectArtifact, openTraining }:
  Pick<PageProps, "data" | "act" | "busy" | "notify"> & {
    artifactId: string;
    selectArtifact: (id: string) => void;
    openTraining: () => void;
  }) {
  const [category, setCategory] = useState<(typeof categories)[number]["id"]>("models");
  const artifact =
    data.artifacts.find((item) => item.id === artifactId) ?? data.artifacts[0];
  const { validation, refresh } = useAssetValidation(
    artifact?.id,
    robotVersionKey(data),
    notify,
  );
  // 入库、通过兼容性校验、成为当前激活版本是三个阶段。
  // 激活状态以部署指针为准。后端在构型升级时会清理已不兼容的指针，旧产物仍可查看。
  const current = Boolean(artifact && artifact.id === data.deployment.active_artifact_id);
  const job = data.jobs.find((item) => item.id === artifact?.job_id);
  const dataset = data.datasets.find((item) => item.id === job?.dataset_id);
  const idle = !data.simulated_task &&
    ["idle", "stopped"].includes(data.telemetry.controller) &&
    !isScanActive(data.scan);
  const versionLabel = (id: string) =>
    "版本 #" +
    (data.artifacts.length -
      data.artifacts.findIndex((item) => item.id === id));
  return (
    <>
      <DeploymentDiagnostics notify={notify} versionKey={robotVersionKey(data)} />
      <nav className="deployment-tools" aria-label="部署与资产">
        {categories.map((item) => (
          <button
            key={item.id}
            type="button"
            className="button light"
            aria-pressed={category === item.id}
            onClick={() => setCategory(item.id)}
          >
            <item.icon size={18} aria-hidden="true" /> {item.title}
          </button>
        ))}
      </nav>
      {category === "models" ? (
        <div className="asset-workspace">
          <Panel
            title="模型与程序"
            className="asset-versions"
          >
            <p className="asset-model-description">
              保存来源作业、构型依赖与输入输出协议。
            </p>
            <div className="version-list-heading">
              <h3>
                版本列表 <small>共 {data.artifacts.length} 个版本</small>
              </h3>
              <button type="button" className="button light small-button" onClick={openTraining}>
                <Plus size={14} />
                新建版本
              </button>
            </div>
            <div className="asset-version-list">
              {data.artifacts.length ? (
                data.artifacts.map((item) => (
                  <button
                    key={item.id}
                    className={artifact?.id === item.id ? "selected" : ""}
                    onClick={() => selectArtifact(item.id)}
                  >
                    <span className="version-radio" />
                    <div>
                      <strong>{versionLabel(item.id)}</strong>
                      <Pill
                        tone={
                          item.id === data.deployment.active_artifact_id
                            ? "green"
                            : "orange"
                        }
                      >
                        {item.id === data.deployment.active_artifact_id
                          ? "当前版本"
                          : "已入库"}
                      </Pill>
                      <small>{formatTime(item.created_at)}</small>
                      <p>{item.name}</p>
                      <small>
                        构型 v{item.assembly_version} ·{" "}
                        {item.kind === "model" ? "模拟模型" : "控制程序"}
                      </small>
                    </div>
                  </button>
                ))
              ) : (
                <Empty>完成训练或程序生成后，版本将自动入库。</Empty>
              )}
            </div>
            <div className="asset-lineage">
              <h3>版本关系</h3>
              <div>
                {data.artifacts
                  .slice(0, 3)
                  .reverse()
                  .map((item, index) => (
                    <span key={item.id}>
                      {index > 0 && <ArrowRight size={18} />}
                      <button
                        className={
                          item.id === data.deployment.active_artifact_id
                            ? "current"
                            : item.id === artifact?.id
                              ? "candidate"
                              : ""
                        }
                        onClick={() => selectArtifact(item.id)}
                      >
                        {versionLabel(item.id)}
                        <small>
                          {item.id === data.deployment.active_artifact_id
                            ? "当前"
                            : item.id === artifact?.id
                              ? "已选"
                              : "入库"}
                        </small>
                      </button>
                    </span>
                  ))}
              </div>
              <small>按入库时间排列 · 构型与来源由 manifest 追溯</small>
            </div>
            <button
              className="button light full small-button"
              disabled={busy || !data.project_ready || !data.deployment.previous_artifact_id || !idle}
              onClick={() => void act("/deployment/rollback")}
            >
              <RotateCcw size={16} />
              回滚上一版本
            </button>
          </Panel>
          <Panel
            title={<>版本详情 {artifact ? versionLabel(artifact.id) : ""}</>}
            className="asset-detail"
            action={
              <Pill tone={current ? "green" : "orange"}>
                {current ? "当前版本" : "候选版本"}
              </Pill>
            }
          >
            {artifact ? (
              <>
                <div className="asset-detail-intro">
                  <div className="asset-preview">
                    <FileJson size={28} aria-hidden="true" />
                  </div>
                  <div>
                    <h3>{artifact.name}</h3>
                    <p>
                      关联 {job?.name ?? "来源作业"}
                      ，用于验证模拟运行时的版本匹配与加载流程。
                    </p>
                  </div>
                </div>
                <dl className="manifest-rows">
                  <div>
                    <dt>
                      <FlaskConical size={18} />
                      来源实验
                    </dt>
                    <dd>{job?.name ?? artifact.job_id}</dd>
                  </div>
                  <div>
                    <dt>
                      <Database size={18} />
                      数据集
                    </dt>
                    <dd>
                      {dataset
                        ? dataset.name + "（" + dataset.sample_count + " 帧）"
                        : "当前构型快照"}
                    </dd>
                  </div>
                  <div>
                    <dt>
                      <Cpu size={18} />
                      目标运行时
                    </dt>
                    <dd>
                      <Pill tone="green">{artifact.target}</Pill>
                      <small>构型 v{artifact.assembly_version}</small>
                    </dd>
                  </div>
                  <div>
                    <dt>
                      <Download size={18} />
                      输入协议
                    </dt>
                    <dd>{artifact.observation_schema}</dd>
                  </div>
                  <div>
                    <dt>
                      <Download
                        size={18}
                        style={{ transform: "rotate(180deg)" }}
                      />
                      输出协议
                    </dt>
                    <dd>{artifact.action_schema}</dd>
                  </div>
                  <div>
                    <dt>
                      <FileJson size={18} />
                      完整性
                    </dt>
                    <dd title={artifact.payload_sha256}>
                      SHA-256 {artifact.payload_sha256.slice(0, 18)}…
                    </dd>
                  </div>
                  <div>
                    <dt>
                      <ShieldCheck size={18} />
                      验证报告
                    </dt>
                    <dd>
                      <Pill tone={validation?.compatible ? "green" : "neutral"}>
                        {validation
                          ? validation.compatible
                            ? "兼容性校验通过"
                            : "存在未通过项"
                          : "待校验"}
                      </Pill>
                      <button className="text-button" onClick={refresh}>
                        重新校验 <ArrowRight size={13} />
                      </button>
                    </dd>
                  </div>
                </dl>
                <div className="deployment-flow">
                  <h3>部署流程</h3>
                  <div>
                    {[
                      { name: "已入库", icon: Download, passed: true },
                      {
                        name: "完整性",
                        icon: ShieldCheck,
                        passed: validation?.checks["文件 SHA-256"],
                      },
                      {
                        name: "兼容检查",
                        icon: Layers3,
                        passed: validation?.compatible,
                      },
                      { name: "加载验证", icon: Activity, passed: current },
                      { name: "模拟部署", icon: Rocket, passed: current },
                    ].map((step, index) => (
                      <div key={step.name}>
                        {index > 0 && (
                          <ArrowRight className="deploy-flow-arrow" size={18} />
                        )}
                        <span className={step.passed ? "passed" : ""}>
                          <i>
                            <step.icon size={24} />
                          </i>
                          <small>
                            {step.passed && <CheckCircle2 size={12} />}
                            {step.name}
                          </small>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="asset-validation-checks">
                  {validation &&
                    Object.entries(validation.checks).map(([name, passed]) => (
                      <span
                        key={name}
                        className={passed ? "positive" : "pending"}
                        title={name}
                      >
                        {passed ? "✓" : "○"} {name}
                      </span>
                    ))}
                </div>
                <div className="asset-deploy-actions">
                  <div>
                    <small>模拟运行时</small>
                    <Pill tone={idle ? "green" : "orange"}>
                      {!data.project_ready ? "等待确认构型" : idle ? "空闲 · 可模拟激活" : "运行中 · 等待空闲"}
                    </Pill>
                  </div>
                  <button
                    className="button primary"
                    disabled={
                      busy || !data.project_ready || current || !idle || !validation?.compatible
                    }
                    onClick={() =>
                      void act("/artifacts/" + artifact.id + "/activate")
                    }
                  >
                    <Rocket size={19} />
                    {current ? "模拟版本已激活" : "激活模拟版本"}
                  </button>
                </div>
              </>
            ) : (
              <Empty>选择模型或程序版本，查看协议、兼容性与部署信息。</Empty>
            )}
          </Panel>
        </div>
      ) : (
        <Panel
          className="asset-other-panel"
          title={categories.find((item) => item.id === category)?.title}
          action={
            <button
              className="text-button"
              onClick={() => setCategory("models")}
            >
              查看模型与程序 <ArrowRight size={15} />
            </button>
          }
        >
          {category === "modules" && <PhysicalModuleLibrary />}
          {category === "assemblies" && (
            <div className="assembly-archive">
              <h3>
                {data.robot.name} · 构型 v{data.robot.assembly_version}
              </h3>
              <p>
                {data.robot.joints.length} 个关节 · 标定 v
                {data.robot.calibration_version}
              </p>
              {data.sessions
                .filter((item) => item.kind === "scan")
                .map((item) => (
                  <article key={item.id}>
                    <GitBranch size={24} />
                    <div>
                      <strong>{item.name}</strong>
                      <small>
                        {formatTime(item.created_at)} · 构型 v
                        {item.robot.assembly_version}
                      </small>
                    </div>
                    <NavLink page="data">回放记录</NavLink>
                  </article>
                ))}
              {!data.sessions.some((item) => item.kind === "scan") && (
                <Empty>在识别建模页保存一次构型，建立记录档案。</Empty>
              )}
            </div>
          )}
          {category === "deployments" && (
            <div className="deployment-pointers">
              {[
                {
                  label: "当前激活版本",
                  id: data.deployment.active_artifact_id,
                },
                {
                  label: "可回退版本",
                  id: data.deployment.previous_artifact_id,
                },
              ].map((item) => (
                <article key={item.label}>
                  <Layers3 size={29} />
                  <h3>{item.label}</h3>
                  <p>
                    {data.artifacts.find((a) => a.id === item.id)?.name ??
                      "暂无版本"}
                  </p>
                  {item.id && (
                    <button
                      className="button light"
                      onClick={() => {
                        if (item.id) selectArtifact(item.id);
                        setCategory("models");
                      }}
                    >
                      查看版本 <ArrowRight size={16} />
                    </button>
                  )}
                </article>
              ))}
              <p className="muted">
                最近更新{" "}
                {data.deployment.updated_at
                  ? formatTime(data.deployment.updated_at)
                  : "暂无部署"}{" "}
                · 当前保存激活与回退指针。
              </p>
            </div>
          )}
        </Panel>
      )}
    </>
  );
}

function DeploymentDiagnostics({ notify, versionKey }: { notify: PageProps["notify"]; versionKey: string }) {
  const { diagnostics, loading, refresh } = useDiagnostics(notify, versionKey);
  return (
    <details className="panel deployment-diagnostics">
      <summary>
        <Bot size={21} aria-hidden="true" />
        <strong>Agent 与部署检查</strong>
        <Pill tone="orange">Agent 与 S100 模型部署待接入</Pill>
      </summary>
      <ul>
        {diagnostics.map(({ title, detail, passed }) => (
          <li key={title}>
            <Pill tone={passed ? "green" : "neutral"}>{passed ? "通过" : "未就绪"}</Pill>
            <div><strong>{title}</strong><p>{detail}</p></div>
          </li>
        ))}
      </ul>
      <button type="button" className="button light" disabled={loading} onClick={refresh}>
        {loading ? "正在检查" : "刷新本地诊断"}
      </button>
    </details>
  );
}

function useAssetValidation(
  artifactId: string | undefined,
  versionKey: string,
  notify: PageProps["notify"],
) {
  const [result, setResult] = useState<{ key: string; value: Validation }>();
  const [refreshCount, setRefreshCount] = useState(0);
  const key = `${versionKey}:${artifactId}`;

  useEffect(() => {
    if (!artifactId) return;

    // 只校验当前选中的产物。构型或产物变化时，取消已失效的请求。
    const controller = new AbortController();
    request<Validation>(`/artifacts/${artifactId}/validate`, {
      signal: controller.signal,
    })
      .then((value) => {
        // 即使请求在切换版本前刚完成解析，清理后的旧结果也不应覆盖新一轮校验。
        if (!controller.signal.aborted) setResult({ key, value });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) notify(errorMessage(error));
      });
    return () => controller.abort();
  }, [artifactId, key, notify, refreshCount]);

  // 校验针对「这一份产物和这一版构型」。换了其中任何一个，旧报告便不会继续显示。
  // 比如同一个模型在机械臂上校验通过，切到机械狗后需要重新向后端校验。
  return {
    validation: result?.key === key ? result.value : undefined,
    refresh: () => setRefreshCount((count) => count + 1),
  };
}
