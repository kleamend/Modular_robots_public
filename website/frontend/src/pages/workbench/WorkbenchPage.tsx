import { useState } from "react";
import {
  ArrowRight, Bot, Box, CheckCircle2, CircleHelp, Clock3, Code2, Cpu, EthernetPort, Focus, Globe,
  Laptop, Layers3, MoreHorizontal, Network, Play, Plug, RefreshCw, Save, ScanLine, Wifi,
} from "lucide-react";
import { errorMessage, request, type Models } from "../../api/client";
import type { PageProps } from "../../app/types";
import { S100DevicePanels, S100PeripheralPanels } from "./S100Panels";
import type { S100Status } from "../../app/useS100Status";
import RobotScene from "../../components/RobotScene";
import { RobotThumbnail } from "../../components/RobotThumbnail";
import { Empty, formatTime, NavLink, PageTitle, Panel, Pill, statusText } from "../../components/ui";

const sections = [
  { id: "device", label: "设备", icon: Cpu },
  { id: "peripherals", label: "外设", icon: Plug },
  { id: "automation", label: "自动化", icon: Bot },
] as const;

export default function WorkbenchPage({ data, act, busy, s100, notify }: PageProps) {
  const [section, setSection] = useState<WorkbenchSection>(() => {
    const requestedSection = window.sessionStorage.getItem("workbench-section");
    window.sessionStorage.removeItem("workbench-section");
    return requestedSection === "automation" ? "automation" : "device";
  });
  return (
    <>
      <PageTitle title="设备工作台" />
      <div className="workbench-sections" role="group" aria-label="工作台分区">
        {sections.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" className={`button ${section === id ? "primary" : "light"}`}
            aria-pressed={section === id} onClick={() => setSection(id)}>
            <Icon size={21} aria-hidden="true" />{label}
          </button>
        ))}
      </div>
      {section === "device" && <WorkbenchNetwork s100={s100} />}
      <div className={section === "device" ? "device-workbench-grid" : undefined}>
        {section === "device" && <S100DevicePanels key={s100.host} s100={s100} display={data.display} />}
        {section === "peripherals" && <S100PeripheralPanels />}
        <WorkbenchSettings section={section} data={data} act={act} busy={busy} />
      </div>
      {section === "device" && <ProjectOverview data={data} busy={busy} notify={notify} />}
    </>
  );
}

function ProjectOverview({ data, busy, notify }: Pick<PageProps, "data" | "busy" | "notify">) {
  // 首页直接从 App 提供的快照读取构型、遥测和历史记录。
  // 后端已把最近的作业排在最前，jobs[0] 就是最新作业。列表为空时它是 undefined。
  const { robot, telemetry, sessions, jobs } = data;
  const latestJob = jobs[0];
  const project = data.projects.find((item) => item.id === data.view.project_id);
  if (!project?.profile) return null;
  const inputs = telemetry.s100;
  const liveServos = inputs?.servo?.count ?? 0;
  const visionReady = Boolean(inputs?.vision?.ready && inputs.vision.camera);
  return (
    <>
      <div className="workbench-overview">
        <section className="workbench-hero">
          <div className="hero-copy">
            <h2>
              {project.name}
              <em>//</em>
            </h2>
            <div className="hero-badges">
              <Pill tone={liveServos > 0 ? "green" : "neutral"}>
                {liveServos} 个实机舵机在线
              </Pill>
              <Pill tone={visionReady ? "green" : "neutral"}>
                {visionReady ? "板端视觉就绪" : "等待板端视觉"}
              </Pill>
            </div>
            <div className="hero-badges">
              <Pill tone="blue">
                <Layers3 size={18} />
                构型 v{robot.assembly_version}
              </Pill>
              <Pill tone="blue">
                <Code2 size={18} />
                {data.deployment.active_artifact_id
                  ? "已激活程序"
                  : "程序待部署"}
              </Pill>
            </div>
            <p className="hero-description">
              基于标准舵机模块的{robot.joints.length}自由度
              {robot.profile === "arm" ? "桌面机械臂"
                : robot.profile === "quadruped" ? "四足构型"
                  : robot.profile === "dog" ? "八自由度机械狗"
                    : robot.profile === "gimbal" ? "三轴云台" : "五自由度机械蛇"}，<br />
              可以在公开工作台查看模拟关节、录制和回放。
            </p>
            <div className="hero-actions">
              <a className="button primary" href="#recognition">
                <ScanLine size={22} />
                {"查看识别说明"}
                <ArrowRight size={18} />
              </a>
              {data.project_ready && <a className="button light" href="#twin">
                <Box size={22} />
                打开孪生
                <ArrowRight size={18} />
              </a>}
              {data.project_ready && <a className="button light" href="#assets">
                <Play size={22} />
                打开训练与部署
                <ArrowRight size={18} />
              </a>}
            </div>
          </div>
          <div className="hero-robot">
            {(robot.profile === "snake" || robot.profile === "dog"
              || robot.profile === "gimbal") && data.configuration?.assembly ? (
              <RobotScene robot={data.configuration.robot ?? robot}
                assembly={data.configuration.assembly} appearance="modules" telemetry={telemetry} />
            ) : (
              <RobotScene robot={robot} telemetry={telemetry} />
            )}
            <div className="hero-joint-labels">
              {robot.joints.slice(0, 5).map((joint, index) => (
                <span
                  key={joint.id}
                  className={"joint-callout joint-callout-" + index}
                >
                  <i />
                  {joint.id}{" "}
                  <b>±{Math.round((joint.upper_rad * 180) / Math.PI)}°</b>
                </span>
              ))}
            </div>
            <span className="hero-model-note">
              外观示意 · 实际尺寸以标定为准
            </span>
            <div className="floor-grid" />
          </div>
          <Panel title="构型信息" className="robot-summary">
            <div className="robot-topology">
              {robot.joints.slice(0, 5).map((joint) => (
                <span key={joint.id}>
                  <i />
                  {joint.id}
                </span>
              ))}
            </div>
            <dl>
              <div>
                <dt>模块数量</dt>
                <dd>{robot.joints.length}</dd>
              </div>
              <div>
                <dt>自由度</dt>
                <dd>{robot.joints.length}-DoF</dd>
              </div>
              <div>
                <dt>标定版本</dt>
                <dd>v{robot.calibration_version}</dd>
              </div>
              <div>
                <dt>工作状态</dt>
                <dd>{statusText[telemetry.controller]}</dd>
              </div>
            </dl>
          </Panel>
        </section>
        <div className="workbench-right">
          <Panel title="标定与检查">
            <div className="checklist">
              {[
                {
                  icon: Focus,
                  name: "构型相机与推理",
                  value: visionReady ? "就绪" : "等待板端数据",
                  ready: visionReady,
                },
                {
                  icon: Cpu,
                  name: "舵机识别与绑定",
                  value:
                    data.twin_ready ? "已确认" : "待本次绑定",
                  ready: data.twin_ready,
                },
                {
                  icon: Layers3,
                  name: "结构一致性",
                  value: data.twin_ready ? "已确认" : "待本次识别",
                  ready: data.twin_ready,
                },
                {
                  icon: Clock3,
                  name: "IMU 实测数据",
                  value: inputs?.imu?.reading ? "在线" : "缺失",
                  ready: Boolean(inputs?.imu?.reading),
                },
              ].map((item) => (
                <div key={item.name}>
                  <item.icon size={20} />
                  <span>{item.name}</span>
                  <strong className={item.ready ? "positive" : "pending"}>
                    {item.ready ? (
                      <CheckCircle2 size={16} />
                    ) : (
                      <CircleHelp size={16} />
                    )}
                    {item.value}
                  </strong>
                </div>
              ))}
            </div>
            <button
              className="button light full"
              disabled={busy}
              onClick={() => void request<Models["Diagnostic"][]>("/diagnostics")
                .then((items) => notify(items.slice(0, 3).map(({ title, detail }) => title + " · " + detail).join("　")))
                .catch((error: unknown) => notify(errorMessage(error)))}
            >
              <RefreshCw size={19} />
              一键检查
            </button>
          </Panel>
        </div>
      </div>
      <div className="workbench-bottom">
        <Panel title="最近记录" action={<MoreHorizontal size={22} />}>
          {!sessions.length ? (
            <Empty>开始扫描或运行任务后，记录将显示在这里。</Empty>
          ) : (
            sessions.slice(0, 2).map((session) => (
              <div className="recent-record" key={session.id}>
                <RobotThumbnail />
                <div className="record-title">
                  <strong>
                    <CheckCircle2 size={18} />
                    {session.kind === "scan" ? "扫描" : session.kind === "device" ? "实机录制" : "运行"} · {session.name}
                  </strong>
                  <small>
                    {formatTime(session.created_at)}　|　v
                    {session.robot.assembly_version}
                  </small>
                </div>
                <div className="record-stat">
                  <span>采集</span>
                  <strong>{session.sample_count} 帧</strong>
                </div>
                <div className="record-stat">
                  <span>结果</span>
                  <strong className="positive">
                    {statusText[session.status]}
                  </strong>
                </div>
                <NavLink page="data">查看</NavLink>
              </div>
            ))
          )}
        </Panel>
        <Panel
          title={
            <>
              <Clock3 size={23} className="orange-icon" />
              作业进度
            </>
          }
          action={<MoreHorizontal size={22} />}
        >
          {latestJob ? (
            <div className="recent-job">
              <RobotThumbnail />
              <div>
                <h3>{latestJob.name}</h3>
                <div className="hero-badges">
                  <Pill tone="green">数据准备</Pill>
                  <Pill
                    tone={latestJob.status === "completed" ? "green" : "orange"}
                  >
                    {statusText[latestJob.status]}
                  </Pill>
                  <Pill>部署</Pill>
                </div>
                <p>
                  构型 v{latestJob.robot.assembly_version}　|　
                  {latestJob.stages[latestJob.stage]}
                </p>
                <small>开始时间　{formatTime(latestJob.created_at)}</small>
              </div>
              <a className="button primary" href="#assets">
                查看作业
                <ArrowRight size={18} />
              </a>
            </div>
          ) : (
            <Empty>暂无作业，可前往训练与部署创建。</Empty>
          )}
        </Panel>
      </div>
    </>
  );
}

function WorkbenchNetwork({ s100 }: { s100: S100Status }) {
  const [test, setTest] = useState<{ latency: number } | { error: string }>();
  const [testing, setTesting] = useState(false);
  const network = s100.snapshot?.network;
  const wifi = network?.link_type === "wifi";
  const link = wifi ? "Wi-Fi" : network?.link_type === "ethernet" ? "有线以太网" : "未识别";
  const internet = network ? (network.internet_reachable ? "可达" : "未通过检测") : "未检测";
  const boardAddress = network?.address && network.prefix != null ? network.address + "/" + network.prefix : network?.address;
  const nodes = [
    { name: "电脑", detail: network?.computer_address ?? "未检测", icon: Laptop },
    { name: "局域网", detail: network ? link : "未检测", icon: wifi ? Wifi : EthernetPort },
    { name: "S100", detail: boardAddress ?? s100.connection, icon: Cpu, connected: !!s100.snapshot },
    { name: "互联网", detail: internet, icon: Globe },
  ];

  async function testConnection() {
    setTesting(true);
    const start = performance.now();
    try {
      await request<Models["Health"]>("/health", { signal: AbortSignal.timeout(5000) });
      setTest({ latency: Math.round(performance.now() - start) });
    } catch (error) {
      setTest({ error: errorMessage(error) });
    } finally {
      setTesting(false);
    }
  }

  return (
    <Panel title={<><Network size={21} />网络拓扑</>} className="workbench-network"
      action={
        <button type="button" className="button light" disabled={testing} onClick={() => void testConnection()}>
          <RefreshCw size={15} className={testing ? "spinning" : ""} aria-hidden="true" />
          测试本地连接
        </button>
      }>
      <ol className="workbench-network-nodes">
        {nodes.map(({ name, detail, icon: Icon, connected }) => (
          <li key={name} className={connected ? "connected" : undefined}>
            <Icon size={28} aria-hidden="true" />
            <strong>{name}</strong>
            <span>{detail}</span>
          </li>
        ))}
      </ol>
      <dl className="workbench-network-details">
        <div><dt>板端接口</dt><dd>{network?.interface ?? "—"}</dd></div>
        <div><dt>默认网关</dt><dd>{network?.gateway ?? "—"}</dd></div>
        <div><dt>互联网出口</dt><dd>{network?.internet_interface ?? "—"}</dd></div>
        <div><dt>经电脑上网</dt><dd>{!network?.gateway ? "未检测" : network.via_computer ? "是" : "未使用电脑网关"}</dd></div>
      </dl>
      <p className="workbench-connection-result" role="status">
        {testing ? "正在测试浏览器和本地服务的连接…" : test && ("error" in test ?
          "本地连接失败 · " + test.error : "本地连接正常 · " + test.latency + " ms")}
      </p>
    </Panel>
  );
}

type WorkbenchSection = (typeof sections)[number]["id"];

type RuntimeDraft = Partial<{
  project_name: string;
  record_interval_ms: string;
  manual_command_ttl_ms: string;
}>;

function WorkbenchSettings({ section, data, act, busy }: Pick<PageProps, "data" | "act" | "busy"> & {
  section: WorkbenchSection;
}) {
  const [runtimeDraft, setRuntimeDraft] = useState<RuntimeDraft>({});
  const [saved, setSaved] = useState(false);
  const form = { ...data.settings, ...runtimeDraft };
  const dirty = Object.keys(runtimeDraft).length > 0;

  function updateRuntime(values: RuntimeDraft) {
    setRuntimeDraft((previous) => ({ ...previous, ...values }));
    setSaved(false);
  }

  async function save() {
    const settings: Models["Settings"] = {
      ...data.settings,
      project_name: form.project_name,
      record_interval_ms: Number(form.record_interval_ms),
      manual_command_ttl_ms: Number(form.manual_command_ttl_ms),
    };
    if (await act("/settings", settings, "PUT")) {
      setRuntimeDraft({});
      setSaved(true);
    }
  }

  if (section === "automation") {
    return <Panel title="自动化">
      <p>公开工作台提供本地模拟作业。</p>
      <NavLink page="assets">查看模拟作业</NavLink>
    </Panel>;
  }

  // 切换分区时保留设备设置草稿，运行配置只在「设备」分区显示。
  if (section !== "device") return null;

  return (
    <form className="workbench-settings-form" onSubmit={(event) => {
      event.preventDefault();
      if (dirty && !busy) void save();
    }}>
      <Panel title="运行配置">
        <fieldset disabled={busy} className="workbench-settings-fields">
          <label htmlFor="workspace-name">工作空间名称</label>
          <input id="workspace-name" required maxLength={60} value={form.project_name}
            onChange={(event) => updateRuntime({ project_name: event.target.value })} />
          <label htmlFor="record-interval">记录采样间隔（ms）</label>
          <input id="record-interval" type="number" required min={200} max={5000}
            value={form.record_interval_ms}
            onChange={(event) => updateRuntime({ record_interval_ms: event.target.value })} />
          <label htmlFor="command-ttl">手动命令有效期（ms）</label>
          <input id="command-ttl" type="number" required min={300} max={5000}
            value={form.manual_command_ttl_ms}
            onChange={(event) => updateRuntime({ manual_command_ttl_ms: event.target.value })} />
        </fieldset>
        <div className="workbench-settings-actions">
          <span role="status">{saved && "设置已保存"}</span>
          <button type="submit" className="button primary" disabled={busy || !dirty}>
            <Save size={18} aria-hidden="true" />保存设置
          </button>
        </div>
      </Panel>
    </form>
  );
}
