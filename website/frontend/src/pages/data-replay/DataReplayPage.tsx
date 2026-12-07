import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle, ArrowRight, Box, Camera, CheckCircle2, ChevronDown, Clock3, Database, Film, Layers3, Maximize, Pause,
  Play, SkipBack, SkipForward, Square, Tag,
} from "lucide-react";
import { errorMessage, request, type Models, type Replay } from "../../api/client";
import type { PageProps } from "../../app/types";
import { LineChart } from "../../components/LineChart";
import RobotScene from "../../components/RobotScene";
import { boundRobot } from "../../components/module-models/boundAssembly";
import { degrees, duration } from "../../components/robotPresentation";
import { Empty, formatTime, PageTitle, Panel, Pill, statusText } from "../../components/ui";
import { ReplayThumbnail, thumbnailKey, useReplayThumbnails } from "./ReplayThumbnail";

const sessionKind = { scan: "构型识别", task: "运行任务", device: "手动录制" };
const sourceName = { device: "S100 实机", simulated: "模拟记录", cloud: "云端" };
const emptySamples: readonly Models["ReplaySample"][] = [];

function frameSource(sessionId: string | undefined, sample: Models["ReplaySample"] | undefined) {
  return sessionId && sample?.camera_frame != null ? `/api/v1/sessions/${sessionId}/frames/${sample.camera_frame}` : undefined;
}

function replayTime(seconds: number) {
  const milliseconds = Math.round(seconds * 1000);
  return `${duration(Math.floor(milliseconds / 1000))}.${String(milliseconds % 1000).padStart(3, "0")}`;
}

function ReplayScrubber({ label, cursor, sampleCount, seek }: {
  label: string;
  cursor: number;
  sampleCount: number;
  seek: (index: number) => void;
}) {
  return <input aria-label={label} type="range" min={0} max={Math.max(0, sampleCount - 1)}
    value={cursor} disabled={sampleCount === 0} onChange={(event) => seek(Number(event.target.value))} />;
}

export default function DataReplayPage({ data, act, busy, notify }: PageProps) {
  const {
    selected,
    setSelected,
    replay,
    cursor,
    setCursor,
    playing,
    setPlaying,
    loading,
    openReplay,
    sample,
    speed,
    setSpeed,
  } = useReplay(notify);
  const [filter, setFilter] = useState<"all" | "scan" | "task" | "device">("all");
  const [showTarget, setShowTarget] = useState(true);
  const [showFeedback, setShowFeedback] = useState(true);
  const [jointId, setJointId] = useState("");
  // 首次进入时默认读取最近的会话。快照里的会话列表只有摘要，详细采样通过回放接口另取。
  const firstSessionId = data.sessions[0]?.id;
  useEffect(() => {
    if (firstSessionId && !replay) void openReplay(firstSessionId);
  }, [firstSessionId]);
  const sessions = data.sessions.filter(
    (session) => filter === "all" || session.kind === filter,
  );
  // 历史遥测的关节 ID 按录制当时的构型解释，切换当前设备不会改变回放模型。
  const selectedSession = replay?.session;
  const thumbnails = useReplayThumbnails(sessions, selectedSession);
  const robot = useMemo(() => selectedSession?.assembly ? boundRobot(selectedSession.robot, {
    assembly: selectedSession.assembly, bindings: selectedSession.bindings ?? {},
  }) : selectedSession?.robot, [selectedSession]);
  const real = selectedSession?.origin === "device";
  const joints = robot?.joints ?? [];
  const joint =
    joints.find((item) => item.id === jointId) ?? joints[0];
  const samples = replay?.samples ?? emptySamples;
  const total = samples.at(-1)?.time_s ?? 0;
  const elapsed = sample?.time_s ?? 0;
  const currentInfo = data.sessions.find(({ id }) => id === selectedSession?.id) ?? selectedSession;
  const frame = frameSource(selectedSession?.id, sample);
  const marked = sample?.camera_frame != null && Boolean(currentInfo?.occluded_samples?.includes(sample.camera_frame));
  const record = data.sessions.find((session) => session.kind === "device" && session.status === "recording");
  const inputs = data.telemetry.s100;
  const canRecord = Boolean(inputs?.servo?.count || inputs?.imu?.reading || inputs?.vision?.camera) &&
    !data.sessions.some((session) => session.status === "recording");
  const imu = sample?.telemetry.s100?.imu?.reading;
  const trackedJointId = joint?.id;
  const { anomalies, targetSeries, feedbackSeries, recordedTimes } = useMemo(() => {
    const anomalies = samples.filter(({ telemetry }) => telemetry.joints.some(
      ({ target_rad, position_rad }) => target_rad != null && position_rad != null &&
        Math.abs(target_rad - position_rad) > 0.15,
    )).slice(0, 2);
    const jointSamples = samples.map(({ telemetry }) =>
      telemetry.joints.find(({ id }) => id === trackedJointId),
    );
    // 板端遥测以直立为 0 rad。实机回放用工作台的 90° 中位显示；模拟角度保持原坐标。
    const angle = (value?: number | null) => value == null ? null : degrees(value) + (real ? 90 : 0);
    return {
      anomalies,
      recordedTimes: samples.map(({ time_s }) => time_s),
      targetSeries: [{ name: "目标角度", color: "#ff7a00", values: jointSamples.map((joint) => angle(joint?.target_rad)) }],
      feedbackSeries: [{ name: "实际反馈", color: "#3d2bff", values: jointSamples.map((joint) => angle(joint?.position_rad)) }],
    };
  }, [samples, trackedJointId, real]);
  const targetAngle = targetSeries[0].values[cursor];
  const feedbackAngle = feedbackSeries[0].values[cursor];
  // 位置来自采样时间，而不是帧下标，间隔不均匀的实机记录仍可对齐曲线和标记。
  const timelineDuration = total || 1;
  const timelinePosition = (seconds: number) => `${(seconds / timelineDuration) * 100}%`;
  const frameCount = Math.min(samples.length, 8);
  const frameIndices = Array.from({ length: frameCount }, (_, index) =>
    Math.round(((samples.length - 1) * index) / Math.max(frameCount - 1, 1)),
  );
  const activeFrame = Math.round((cursor / Math.max(samples.length - 1, 1)) * (frameCount - 1));
  const ticks = total ? Array.from({ length: 5 }, (_, index) => (total * index) / 4) : [0];
  const seek = (index: number) => {
    setCursor(index);
    setPlaying(false);
  };
  const play = () => {
    if (cursor === samples.length - 1) setCursor(0);
    setPlaying(!playing);
  };
  const toggleSelection = (id: string, checked: boolean) =>
    setSelected(
      checked ? [...selected, id] : selected.filter((value) => value !== id),
    );
  // 勾选的是会话 ID。后端用它们生成数据集记录，并检查会话是否结束且已有采样。
  // 可以同时勾选多个会话建数据集，正在回放的会话由单独的选择决定。
  const createDataset = async () => {
    const result = await act("/datasets", { session_ids: selected });
    if (result) setSelected([]);
  };

  async function toggleRecording() {
    if (record) {
      if (await act(`/sessions/${record.id}/stop`)) void openReplay(record.id);
    } else if (await act("/sessions/start")) {
      setFilter("all");
    }
  }
  return (
    <>
      <PageTitle
        title="数据与回放"
        detail={record ? "正在录制模拟关节。可以切到数字孪生操作，完成后回到这里停止。" : "录制并回放本地模拟遥测。"}
        action={<button type="button" className="button primary" disabled={busy || (!record && !canRecord)}
          onClick={() => void toggleRecording()}>
          {record ? <Square size={17} aria-hidden="true" /> : <Film size={17} aria-hidden="true" />}
          {record ? "停止模拟录制" : "开始模拟录制"}
        </button>}
      />
      <div className="replay-workspace">
        <Panel
          title="会话列表"
          action={
            <span className="session-total">{data.sessions.length} 条</span>
          }
          className="replay-session-panel"
        >
          <div className="session-tabs">
            {(
              [
                { kind: "all", name: "全部", icon: Box },
                { kind: "scan", name: "扫描", icon: Box },
                { kind: "task", name: "运行", icon: Play },
                { kind: "device", name: "手动录制", icon: Film },
              ] as const
            ).map((item) => (
              <button
                key={item.kind}
                className={filter === item.kind ? "selected" : ""}
                onClick={() => setFilter(item.kind)}
              >
                <item.icon size={20} />
                {item.name}（
                {item.kind === "all"
                  ? data.sessions.length
                  : data.sessions.filter(
                      (session) => session.kind === item.kind,
                    ).length}
                ）
              </button>
            ))}
          </div>
          <div className="session-filter">
            <span>
              全部设备 <ChevronDown size={13} />
            </span>
            <span>
              最近更新 <ChevronDown size={13} />
            </span>
          </div>
          <div className="replay-sessions">
            {sessions.length ? (
              sessions.map((session) => (
                <div
                  key={session.id}
                  className={
                    selectedSession?.id === session.id
                      ? "replay-session selected"
                      : "replay-session"
                  }
                >
                  <ReplayThumbnail session={session} image={thumbnails.get(thumbnailKey(session))} />
                  <button
                    disabled={loading}
                    onClick={() => void openReplay(session.id)}
                  >
                    <strong>{session.name}</strong>
                    <small>{formatTime(session.created_at)}</small>
                    <span>
                      <Clock3 size={13} />
                      {session.sample_count} 帧 · {statusText[session.status]} · {sourceName[session.origin]}
                    </span>
                  </button>
                  <input
                    type="checkbox"
                    aria-label={"选择" + session.name + "创建数据集"}
                    checked={selected.includes(session.id)}
                    disabled={
                      session.status === "recording" || !session.sample_count
                    }
                    onChange={(event) =>
                      toggleSelection(session.id, event.target.checked)
                    }
                  />
                </div>
              ))
            ) : (
              <Empty>暂无此类记录</Empty>
            )}
          </div>
        </Panel>
        <div className="replay-center">
          <div className="replay-actionbar">
            <button
              className="button light"
              disabled={
                !selectedSession || selectedSession.status === "recording"
              }
              onClick={() =>
                selectedSession &&
                toggleSelection(
                  selectedSession.id,
                  !selected.includes(selectedSession.id),
                )
              }
            >
              <Play size={18} />
              选择会话
            </button>
            <button className="button light" disabled={busy || !frame || !selectedSession || currentInfo?.status === "recording"}
              aria-pressed={marked} onClick={() => selectedSession && sample?.camera_frame != null &&
                void act(`/sessions/${selectedSession.id}/occlusion`, {index: sample.camera_frame, occluded: !marked}, "PUT")}>
              <Tag size={18} />
              {marked ? "取消遮挡标记" : "标记遮挡"}
            </button>
            <button
              className="button light"
              disabled={busy || !selected.length}
              onClick={() => void createDataset()}
            >
              <Layers3 size={18} />
              加入数据集
            </button>
            <span>
              配置 <b>{robot ? "v" + robot.assembly_version : "—"}</b>
            </span>
            {selectedSession && <Pill tone={real ? "green" : "neutral"}>{sourceName[selectedSession.origin]}</Pill>}
          </div>
          <div className="dual-replay">
            <Panel
              title={
                <>
                  <Camera size={18} />
                  相机画面回放
                </>
              }
              action={<Pill tone={frame ? "green" : "neutral"}>{frame ? "实拍采样" : "无画面"}</Pill>}
              className="replay-view-panel"
            >
              <div className="replay-video">
                {frame ? <img src={frame} alt="已录制的构型相机画面" /> :
                  <div className="replay-video-empty"><Camera size={20} aria-hidden="true" />当前采样无相机画面</div>}
                <span>{replayTime(elapsed)}</span>
                {marked && <small>已标记遮挡</small>}
              </div>
              <div className="video-progress">
                <ReplayScrubber label="相机回放时间轴" cursor={cursor} sampleCount={samples.length} seek={seek} />
              </div>
              <div className="video-controls">
                <button
                  aria-label={playing ? "暂停回放" : "播放回放"}
                  disabled={!samples.length}
                  onClick={play}
                >
                  {playing ? (
                    <Pause size={19} fill="currentColor" />
                  ) : (
                    <Play size={19} fill="currentColor" />
                  )}
                </button>
                <span>
                  {replayTime(elapsed)} / {replayTime(total)}
                </span>
                <select
                  aria-label="播放速度"
                  value={speed}
                  onChange={(event) => setSpeed(Number(event.target.value))}
                >
                  <option value={0.5}>0.5×</option>
                  <option value={1}>1.0×</option>
                  <option value={2}>2.0×</option>
                </select>
                {frame && <button type="button" aria-label="全屏显示录制画面" onClick={(event) =>
                  void event.currentTarget.closest(".replay-view-panel")?.requestFullscreen().catch(() => notify("浏览器未能进入全屏。"))}>
                  <Maximize size={16} />
                </button>}
              </div>
            </Panel>
            <Panel
              title={
                <>
                  <Box size={18} />
                  3D 机器人回放
                </>
              }
              action={<span className="replay-view-note">同步视角</span>}
              className="replay-view-panel"
            >
              <div className="replay-robot">
                {sample && robot && (!real || (selectedSession?.assembly && sample.telemetry.joints.some(({ online }) => online))) ? (
                  <RobotScene key={selectedSession?.id} robot={robot} telemetry={sample.telemetry}
                    appearance={real ? "modules" : undefined} assembly={selectedSession?.assembly ?? undefined} />
                ) : (
                  <Empty>{sample && real ? (selectedSession?.assembly ? "当前采样无关节反馈。" : "此会话只保存了外设读数。") : "选择记录开始回放"}</Empty>
                )}
                <span className="replay-view-time">{replayTime(elapsed)}</span>
              </div>
              <div className="video-progress">
                <ReplayScrubber label="三维回放时间轴" cursor={cursor} sampleCount={samples.length} seek={seek} />
              </div>
              <div className="video-controls">
                <button
                  aria-label={playing ? "暂停三维回放" : "播放三维回放"}
                  disabled={!samples.length}
                  onClick={play}
                >
                  {playing ? (
                    <Pause size={19} fill="currentColor" />
                  ) : (
                    <Play size={19} fill="currentColor" />
                  )}
                </button>
                <span>
                  {replayTime(elapsed)} / {replayTime(total)}
                </span>
                {robot && <Pill tone="blue">构型 v{robot.assembly_version}</Pill>}
                <Box size={16} />
              </div>
            </Panel>
          </div>
        </div>
        <div className="replay-details">
          <Panel title="当前片段信息">
            <div className="clip-summary">
              <ReplayThumbnail session={selectedSession} image={thumbnails.get(thumbnailKey(selectedSession))} />
              <strong>{selectedSession?.name ?? "待选择会话"}</strong>
            </div>
            <dl>
              {[
                [
                  "任务类型",
                  selectedSession ? sessionKind[selectedSession.kind] : "—",
                ],
                ["时长", replayTime(total)],
                [
                  "采集时间",
                  selectedSession
                    ? formatTime(selectedSession.created_at)
                    : "—",
                ],
                ["数据源", selectedSession ? sourceName[selectedSession.origin] : "—"],
                ["配置", robot ? "v" + robot.assembly_version : "—"],
                ["记录帧数", String(samples.length)],
                [
                  "采样率",
                  total ? (samples.length / total).toFixed(1) + " Hz" : "—",
                ],
              ].map(([key, value]) => (
                <div key={key}>
                  <dt>{key}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </Panel>
          {real && <Panel title="本帧 IMU">
            {imu ? <dl>
              <div><dt>板端采样</dt><dd>{formatTime(imu.sampled_at)}</dd></div>
              <div><dt>姿态角（°）</dt><dd>{imu.euler_rad?.map((value) => degrees(value).toFixed(1)).join(" / ") ?? "—"}</dd></div>
              <div><dt>加速度（m/s²）</dt><dd>{imu.linear_acceleration_m_s2.map((value) => value.toFixed(2)).join(" / ")}</dd></div>
              <div><dt>角速度（rad/s）</dt><dd>{imu.angular_velocity_rad_s.map((value) => value.toFixed(2)).join(" / ")}</dd></div>
            </dl> : <p>当前采样无 IMU 读数。</p>}
          </Panel>}
          <Panel title={"跟踪偏差（" + anomalies.length + "）"}>
            <div className="anomaly-list">
              {anomalies.length ? (
                anomalies.map((item, index) => (
                  <button
                    key={index}
                    onClick={() => seek(samples.indexOf(item))}
                  >
                    <AlertCircle size={15} />
                    <strong>{replayTime(item.time_s)}</strong>
                    <span>目标与反馈偏差</span>
                    <ArrowRight size={13} />
                  </button>
                ))
              ) : (
                <p>
                  <CheckCircle2 size={16} />
                  未发现超过 0.15 rad 的偏差
                </p>
              )}
            </div>
          </Panel>
          <Panel title="数据集版本">
            <div className="replay-datasets">
              {data.datasets.length ? (
                data.datasets.slice(0, 2).map((dataset) => (
                  <span key={dataset.id}>
                    <Database size={17} />
                    {dataset.name} · {sourceName[dataset.origin]}
                    <b>{dataset.sample_count} 帧</b>
                  </span>
                ))
              ) : (
                <p>选择会话后可创建数据集。</p>
              )}
            </div>
          </Panel>
        </div>
      </div>
      <Panel
        title={
          <>
            <Clock3 size={21} />
            同步时间轴
          </>
        }
        action={
          <div className="timeline-options">
            <label>
              <input
                type="checkbox"
                checked={showTarget}
                onChange={(event) => setShowTarget(event.target.checked)}
              />
              目标角度
            </label>
            <label>
              <input
                type="checkbox"
                checked={showFeedback}
                onChange={(event) => setShowFeedback(event.target.checked)}
              />
              实际反馈
            </label>
          </div>
        }
        className="timeline-panel"
      >
        <div className="timeline-transport">
          <strong>
            {replayTime(elapsed)} <small>/ {replayTime(total)}</small>
          </strong>
          <div>
            <button
              aria-label="上一帧"
              disabled={!samples.length}
              onClick={() => seek(Math.max(0, cursor - 1))}
            >
              <SkipBack size={19} />
            </button>
            <button
              aria-label={playing ? "暂停同步回放" : "开始同步回放"}
              disabled={!samples.length}
              onClick={play}
            >
              {playing ? (
                <Pause size={21} fill="currentColor" />
              ) : (
                <Play size={21} fill="currentColor" />
              )}
            </button>
            <button
              aria-label="下一帧"
              disabled={!samples.length}
              onClick={() => seek(Math.min(samples.length - 1, cursor + 1))}
            >
              <SkipForward size={19} />
            </button>
          </div>
          <ReplayScrubber label="回放时间轴" cursor={cursor} sampleCount={samples.length} seek={seek} />
        </div>
        <div className="timeline-tracks">
          <div className="timeline-scale">
            <div className="timeline-scale-axis" aria-hidden="true">
              {ticks.map((time) => <span key={time} style={{ left: timelinePosition(time) }}>{replayTime(time)}</span>)}
            </div>
          </div>
          {sample && <div className="timeline-playhead" aria-hidden="true">
            <i style={{ left: timelinePosition(elapsed) }} />
          </div>}
          <div className="track-name">
            <Film size={19} />
            观测采样
          </div>
          <div className="timeline-frames">
            {!frameCount && <span className="timeline-empty">暂无采样</span>}
            {frameIndices.map((sampleIndex, index) => {
              const entry = samples[sampleIndex];
              const thumbnail = frameSource(selectedSession?.id, entry);
              const stamp = replayTime(entry.time_s);
              const label = `跳到 ${stamp}（第 ${sampleIndex + 1} 帧）`;
              return <button type="button" key={sampleIndex} className={activeFrame === index ? "current" : ""}
                aria-label={label} title={label} onClick={() => seek(sampleIndex)}>
                {thumbnail ? <img src={thumbnail} alt="" /> : <span>{stamp}</span>}
              </button>;
            })}
          </div>
          <div className="track-name">
            <Box size={18} />
            控制状态
          </div>
          <div className="event-track">
            <span>
              {sample ? statusText[sample.telemetry.controller] : "等待数据"}
            </span>
          </div>
          {showTarget && (
            <>
              <div className="track-name">
                <Clock3 size={18} className="orange-icon" />
                目标角度
                <select
                  aria-label="回放关节"
                  value={joint?.id ?? ""}
                  disabled={!joints.length}
                  onChange={(event) => setJointId(event.target.value)}
                >
                  {joints.map((item) => (
                    <option key={item.id} value={item.id}>
                      {real ? `舵机 ID ${item.servo_id}` : item.id}
                    </option>
                  ))}
                </select>
              </div>
              <div className="angle-track">
                <LineChart
                  compact
                  series={targetSeries}
                  min={real ? 0 : -75}
                  max={real ? 180 : 75}
                  times={recordedTimes}
                  xMax={timelineDuration}
                />
                <output>{targetAngle == null ? "—" : targetAngle.toFixed(1) + "°"}</output>
              </div>
            </>
          )}
          {showFeedback && (
            <>
              <div className="track-name">
                <Box size={18} />
                实际反馈
              </div>
              <div className="angle-track angle-track--feedback">
                <LineChart
                  compact
                  series={feedbackSeries}
                  min={real ? 0 : -75}
                  max={real ? 180 : 75}
                  times={recordedTimes}
                  xMax={timelineDuration}
                />
                <output>{feedbackAngle == null ? "—" : feedbackAngle.toFixed(1) + "°"}</output>
              </div>
            </>
          )}
          <div className="track-name">
            <AlertCircle size={18} className="orange-icon" />
            异常标记
          </div>
          <div className="anomaly-track">
            <div className="anomaly-track-axis">
              {anomalies.map((item, index) => (
                <i key={index} style={{ left: timelinePosition(item.time_s) }}>
                  <AlertCircle size={16} />
                </i>
              ))}
            </div>
          </div>
        </div>
      </Panel>
    </>
  );
}

// 回放读取与播放时钟归本页面管理，离开页面时清理播放定时器。
function useReplay(notify: PageProps["notify"]) {
  const [selected, setSelected] = useState<string[]>([]);
  const [replay, setReplay] = useState<Replay | null>(null);
  // cursor 是 samples 数组的下标。拖动进度条或播放到下一帧，都通过改下标来更新显示姿态。
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [speed, setSpeed] = useState(1);
  const pendingRequest = useRef<AbortController | null>(null);

  useEffect(() => () => pendingRequest.current?.abort(), []);

  const openReplay = async (id: string) => {
    // 快速切换会话时取消上一次读取，避免慢响应把新会话覆盖。
    pendingRequest.current?.abort();
    const controller = new AbortController();
    pendingRequest.current = controller;
    setLoading(true);
    setPlaying(false);
    try {
      const result = await request<Replay>(`/sessions/${id}/replay`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setReplay(result);
      setCursor(0);
    } catch (error) {
      if (!controller.signal.aborted) notify(errorMessage(error));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  useEffect(() => {
    if (!playing || !replay) return;
    if (cursor >= replay.samples.length - 1) {
      setPlaying(false);
      return;
    }
    // 按相邻采样的真实时间差播放，采样间隔有抖动时也能保留原始节奏。
    const delay = Math.max(
      30,
      ((replay.samples[cursor + 1].time_s - replay.samples[cursor].time_s) *
        1000) /
        speed,
    );
    const timer = window.setTimeout(
      () => setCursor((value) => value + 1),
      delay,
    );
    return () => window.clearTimeout(timer);
  }, [playing, cursor, replay, speed]);

  return {
    selected,
    setSelected,
    replay,
    cursor,
    setCursor,
    playing,
    setPlaying,
    loading,
    openReplay,
    sample: replay?.samples[cursor],
    speed,
    setSpeed,
  };
}
