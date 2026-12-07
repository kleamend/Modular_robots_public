import { useEffect, useRef, useState } from "react";
import { Activity, Play, Power, RotateCcw, RotateCw, SlidersHorizontal, Square } from "lucide-react";
import { errorMessage, request, type Models } from "../../api/client";
import type { PageProps } from "../../app/types";
import { Empty, NavLink, Panel, Pill } from "../../components/ui";

type SnakeStatus = Models["SnakeTaskStatus"];
type ParamValues = Record<string, string>;

const actions = [
  {
    mode: "serpentine", title: "水平蜿蜒", icon: Activity,
    detail: "三个 Y 关节按行波摆动，P 关节保持伸直。",
  },
  {
    mode: "roll_left", title: "向左翻滚", icon: RotateCcw,
    detail: "Y/P 关节正交相位，弯曲平面向左翻转。",
  },
  {
    mode: "roll_right", title: "向右翻滚", icon: RotateCw,
    detail: "与左滚镜像，弯曲平面向右翻转。",
  },
] as const;

const paramFields = [
  { key: "serpentine_amplitude_deg", label: "蜿蜒幅度", unit: "°" },
  { key: "serpentine_phase_deg", label: "蜿蜒相位", unit: "°" },
  { key: "serpentine_period_s", label: "蜿蜒周期", unit: "s" },
  { key: "serpentine_direction", label: "蜿蜒方向", unit: "±1" },
  { key: "roll_amplitude_deg", label: "翻滚幅度", unit: "°" },
  { key: "roll_period_s", label: "翻滚周期", unit: "s" },
  { key: "roll_direction", label: "翻滚方向", unit: "±1" },
  { key: "init_max_time_s", label: "初始化上限", unit: "s" },
  { key: "init_tolerance_deg", label: "到位容差", unit: "°" },
] as const;

const jointFields = Array.from({ length: 5 }, (_, index) => ({
  sign: `joint${index + 1}_sign`,
  zero: `joint${index + 1}_zero_deg`,
  label: `J${index + 1}`,
}));

function stringifyParams(params: Record<string, unknown> | undefined): ParamValues {
  const values: ParamValues = {};
  for (const { key } of paramFields) values[key] = String(params?.[key] ?? "");
  for (const { sign, zero } of jointFields) {
    values[sign] = String(params?.[sign] ?? "1");
    values[zero] = String(params?.[zero] ?? "157.5");
  }
  return values;
}

function numericParams(values: ParamValues): Record<string, number> | null {
  const result: Record<string, number> = {};
  for (const [key, raw] of Object.entries(values)) {
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    result[key] = value;
  }
  return result;
}

// 运行与验证页只轮询蛇节点状态；板端离线或构型不匹配时由状态接口返回原因。
function useSnakeStatus() {
  const [status, setStatus] = useState<SnakeStatus>();
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function poll() {
      try {
        const next = await request<SnakeStatus>("/snake/status");
        if (active) setStatus(next);
      } catch {
        // 轮询失败保持上一次状态；板端恢复后下一轮会更新。
      } finally {
        if (active) timer = window.setTimeout(poll, 1000);
      }
    }
    void poll();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);
  return [status, setStatus] as const;
}

function SnakeTaskCard({ data, busy, notify }: Pick<PageProps, "data" | "busy" | "notify">) {
  const [status, setStatus] = useSnakeStatus();
  const [duration, setDuration] = useState("4");
  const [params, setParams] = useState<ParamValues>(() => stringifyParams(undefined));
  const [sending, setSending] = useState(false);
  const seeded = useRef(false);

  useEffect(() => {
    if (seeded.current || !status?.settings) return;
    setDuration(String(status.settings.duration_s));
    setParams(stringifyParams(status.settings.params));
    seeded.current = true;
  }, [status]);

  // 页面改动后自动保存到当前工程；刷新或切换工程后由 /snake/status 恢复。
  useEffect(() => {
    if (!seeded.current) return;
    const value = Number(duration);
    const values = numericParams(params);
    if (!Number.isFinite(value) || value < 0.1 || value > 600 || !values) return;
    const timer = window.setTimeout(() => {
      void request("/snake/settings", {
        method: "PUT", contextId: data.context_id,
        body: { duration_s: value, params: values },
      }).catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [duration, params, data.context_id]);

  const phase = status?.phase ?? "idle";
  const moving = phase === "init" || phase === "run";
  const online = Boolean(status?.online);
  const enabled = Boolean(status?.enabled);
  const available = Boolean(status?.available);
  const ready = available && online && enabled && data.project_ready && !busy && !sending;
  const phaseText = !status ? "读取中"
    : !available ? "构型不匹配"
      : !online ? "板端离线"
        : !enabled ? "未启用"
          : !status.running ? "节点未启动"
            : phase === "init" ? "初始化"
              : phase === "run" ? `运行中 · ${status.mode ?? ""}`
                : "已保持";
  const pillTone = moving ? "orange" : ready ? "green" : "neutral";
  const mapping = status?.mapping ?? {};

  async function send(path: string, body: unknown) {
    const values = numericParams(params);
    if (!values) {
      notify("机械蛇参数必须是数字。");
      return;
    }
    setSending(true);
    try {
      const next = await request<SnakeStatus>(path, {
        method: "POST", contextId: data.context_id, body,
      });
      setStatus(next);
      if (next.message && !next.message.includes("启动") && !next.message.includes("停止")) {
        notify(next.message);
      }
    } catch (error) {
      notify(errorMessage(error));
    } finally {
      setSending(false);
    }
  }

  function run(mode: string) {
    const seconds = Number(duration);
    if (!Number.isFinite(seconds) || seconds < 0.1 || seconds > 600) {
      notify("运动时长必须在 0.1–600 秒。");
      return;
    }
    void send("/snake/command", {
      mode, duration_s: seconds, params: numericParams(params),
    });
  }

  function setParam(key: string, value: string) {
    setParams((current) => ({ ...current, [key]: value }));
  }

  if (status && !available) {
    return <Empty>{status.reason || "当前工程不是五舵机机械蛇构型。"}</Empty>;
  }

  return (
    <div className="snake-workspace">
      <Panel title="机械蛇任务" action={<Pill tone={pillTone}>{phaseText}</Pill>}>
        {!data.project_ready && (
          <p className="muted">
            请先在 <NavLink page="configuration">构型与导出</NavLink> 中确认当前绑定，再运行机械蛇任务。
          </p>
        )}
        <div className="snake-mapping">
          <span>J1–J5 舵机</span>
          {jointFields.map(({ label }, index) => (
            <Pill key={label} tone={mapping[`joint${index + 1}_servo_id`] ? "blue" : "neutral"}>
              {label} · {mapping[`joint${index + 1}_servo_id`] ?? "—"}
            </Pill>
          ))}
        </div>
        <p className="snake-topic-hint">
          MotionCommand：mode + duration_s；ServoMapping 按当前工程绑定自动生成。
        </p>
        <div className="snake-toolbar">
          <label>
            <span>运动时长</span>
            <input type="number" inputMode="decimal" min={0.1} max={600} step="any"
              value={duration} onChange={(event) => setDuration(event.target.value)} />
          </label>
          <button type="button" className="button light" disabled={!ready || moving}
            onClick={() => void send("/snake/params", { params: numericParams(params) })}>
            <SlidersHorizontal size={17} /> 应用参数
          </button>
          {status?.running ? (
            <button type="button" className="button light" disabled={sending}
              onClick={() => void send("/snake/node", { action: "stop" })}>
              <Power size={17} /> 停止节点
            </button>
          ) : (
            <button type="button" className="button light" disabled={!ready}
              onClick={() => void send("/snake/node", { action: "start", params: numericParams(params) })}>
              <Play size={17} /> 启动节点
            </button>
          )}
          {moving && (
            <button type="button" className="button danger" disabled={sending}
              onClick={() => void send("/snake/stop", {})}>
              <Square size={17} /> 停止动作
            </button>
          )}
        </div>
        {status?.message && <p className="muted">{status.message}</p>}
      </Panel>
      <div className="run-task-grid snake-actions">
        {actions.map(({ mode, title, detail, icon: Icon }) => (
          <article key={mode}>
            <h3><Icon size={19} aria-hidden="true" /> {title}</h3>
            <p>{detail}</p>
            <div className="training-actions">
              <button type="button" className="button primary" disabled={!ready || moving}
                onClick={() => run(mode)}>
                <Play size={17} aria-hidden="true" /> {moving && status?.mode === mode ? "运行中" : "执行"}
              </button>
            </div>
          </article>
        ))}
      </div>
      <details className="snake-advanced">
        <summary><SlidersHorizontal size={17} aria-hidden="true" /> 高级参数</summary>
        <div className="snake-param-grid">
          {paramFields.map(({ key, label, unit }) => (
            <label key={key}>
              <span>{label} <small>{unit}</small></span>
              <input type="number" inputMode="decimal" step="any" value={params[key]}
                onChange={(event) => setParam(key, event.target.value)} />
            </label>
          ))}
          {jointFields.map(({ sign, zero, label }) => (
            <label key={sign}>
              <span>{label} 方向</span>
              <select value={params[sign]} onChange={(event) => setParam(sign, event.target.value)}>
                <option value="1">+1</option>
                <option value="-1">-1</option>
              </select>
            </label>
          ))}
          {jointFields.map(({ zero, label }) => (
            <label key={zero}>
              <span>{label} 伸直角 °</span>
              <input type="number" inputMode="decimal" step="any" value={params[zero]}
                onChange={(event) => setParam(zero, event.target.value)} />
            </label>
          ))}
        </div>
      </details>
    </div>
  );
}

type DogStatus = Models["DogTaskStatus"];

const DOG_KEY_LINEAR = 0.12;
const DOG_KEY_YAW = 0.8;
const GESTURE_ACTIONS = ["wave", "front_stretch", "left_hind", "lie"] as const;

// Dog8 策略状态独立轮询；页面只负责速度/手势心跳。
function useDogStatus() {
  const [status, setStatus] = useState<DogStatus>();
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function poll() {
      try {
        const next = await request<DogStatus>("/dog8/status");
        if (active) setStatus(next);
      } catch {
        // 板端离线时保留上一次状态，下一轮继续尝试。
      } finally {
        if (active) timer = window.setTimeout(poll, 1000);
      }
    }
    void poll();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);
  return [status, setStatus] as const;
}

function DogTaskCard({ data, busy, notify }: Pick<PageProps, "data" | "busy" | "notify">) {
  const [status, setStatus] = useDogStatus();
  const keysRef = useRef(new Set<string>());
  const lastGestureRef = useRef(0);
  const [lastGestureAt, setLastGestureAt] = useState(0);
  const [clock, setClock] = useState(Date.now());
  const [sending, setSending] = useState(false);

  const available = Boolean(status?.available);
  const online = Boolean(status?.online);
  const enabled = Boolean(status?.enabled);
  const configured = Boolean(status?.configured);
  const running = Boolean(status?.policy_running);
  const starting = running && status?.phase === "starting";
  const blocked = status?.mapping_matches === false;
  const ready = available && online && enabled && configured && data.project_ready
    && !blocked && !busy && !sending && !running;
  const phaseText = sending ? "处理中"
    : !status ? "读取中"
    : !available ? "构型不匹配"
      : !online ? "板端离线"
        : !enabled ? "未启用"
          : !configured ? "未配置"
            : running ? (starting ? "启动中" : `运行中 · ${status.mode ?? ""}`)
              : status.fault ? "故障"
                : (status.servo_service_active || status.imu_service_active)
                  ? "可启动 · 自动停服务" : "策略未启动";
  const configuredMode = status?.configured_mode ?? "left_hind";
  const gestureCooldown = lastGestureAt
    ? Math.max(0, Math.ceil((lastGestureAt + 5_000 - clock) / 1000)) : 0;

  // 策略运行期间以 4 Hz 发送键盘速度；没有按键时持续发送零速度。
  useEffect(() => {
    if (!running || !data.project_ready) return;
    async function heartbeat() {
      const keys = keysRef.current;
      let vx = 0;
      let yaw = 0;
      if (keys.has("w")) vx += DOG_KEY_LINEAR;
      if (keys.has("s")) vx -= DOG_KEY_LINEAR;
      if (keys.has("a")) yaw += DOG_KEY_YAW;
      if (keys.has("d")) yaw -= DOG_KEY_YAW;
      try {
        await request("/dog8/cmd_vel", {
          method: "POST", contextId: data.context_id, body: { vx, yaw },
        });
      } catch {
        // 状态轮询会显示桥接/策略变化，这里不重复提示。
      }
    }
    void heartbeat();
    const timer = window.setInterval(heartbeat, 250);
    return () => window.clearInterval(timer);
  }, [running, data.context_id, data.project_ready]);

  // 运行期间用 WASD 控制；输入框聚焦时不拦截按键。
  useEffect(() => {
    if (!running) {
      keysRef.current.clear();
      return;
    }
    function editable(target: EventTarget | null) {
      const element = target as HTMLElement | null;
      return Boolean(element && (element.tagName === "INPUT" || element.tagName === "TEXTAREA"
        || element.tagName === "SELECT" || element.isContentEditable));
    }
    function keyDown(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      if (!["w", "a", "s", "d"].includes(key) || editable(event.target)) return;
      event.preventDefault();
      const idle = keysRef.current.size === 0;
      keysRef.current.add(key);
      if (idle) void command("/dog8/gesture", { event: "cancel" });
    }
    function keyUp(event: KeyboardEvent) {
      keysRef.current.delete(event.key.toLowerCase());
    }
    function clear() {
      keysRef.current.clear();
    }
    window.addEventListener("keydown", keyDown);
    window.addEventListener("keyup", keyUp);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("keyup", keyUp);
      window.removeEventListener("blur", clear);
      keysRef.current.clear();
    };
  }, [running]);

  // 冷却倒计时用于按钮提示。
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setClock(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [running]);

  // 左后腿：空闲时每 5 秒尝试触发一次；正在移动或动作进行中时跳过。
  useEffect(() => {
    if (!running || configuredMode !== "left_hind") return;
    const timer = window.setInterval(() => {
      void triggerGesture();
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [running, configuredMode, data.context_id]);

  // 手势库：空闲时每 5 秒随机触发挥手/伸懒腰/左后腿中的一个。
  useEffect(() => {
    if (!running || configuredMode !== "gesture_suite") return;
    const timer = window.setInterval(() => {
      if (keysRef.current.size > 0) return;
      if (lastGestureRef.current && Date.now() - lastGestureRef.current < 5_000) return;
      const action = GESTURE_ACTIONS[Math.floor(Math.random() * GESTURE_ACTIONS.length)];
      lastGestureRef.current = Date.now();
      setLastGestureAt(lastGestureRef.current);
      setClock(lastGestureRef.current);
      void triggerSuiteGesture(action);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [running, configuredMode, data.context_id]);

  async function send(path: string, body: unknown) {
    setSending(true);
    try {
      const next = await request<DogStatus>(path, {
        method: "POST", contextId: data.context_id, body,
      });
      setStatus(next);
      if (next.message) notify(next.message);
    } catch (error) {
      notify(errorMessage(error));
    } finally {
      setSending(false);
    }
  }

  async function command(path: string, body: unknown) {
    try {
      await request(path, { method: "POST", contextId: data.context_id, body });
      return true;
    } catch (error) {
      notify(errorMessage(error));
      return false;
    }
  }

  async function triggerGesture() {
    if (!running || keysRef.current.size > 0) return;
    if (lastGestureRef.current && Date.now() - lastGestureRef.current < 5_000) return;
    keysRef.current.clear();
    if (!(await command("/dog8/cmd_vel", { vx: 0, yaw: 0 }))) return;
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    if (keysRef.current.size > 0) return;
    const body = configuredMode === "gesture_suite"
      ? { event: "trigger", action: "left_hind" } : { event: "trigger" };
    if (!(await command("/dog8/gesture", body))) return;
    const now = Date.now();
    lastGestureRef.current = now;
    setLastGestureAt(now);
    setClock(now);
  }

  async function triggerSuiteGesture(action: "wave" | "front_stretch" | "left_hind" | "lie") {
    if (!running || keysRef.current.size > 0) return;
    keysRef.current.clear();
    if (!(await command("/dog8/cmd_vel", { vx: 0, yaw: 0 }))) return;
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    if (keysRef.current.size > 0) return;
    await command("/dog8/gesture", { event: "trigger", action });
  }

  function start() {
    keysRef.current.clear();
    lastGestureRef.current = 0;
    setLastGestureAt(0);
    setClock(Date.now());
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    void send("/dog8/start", { mode: configuredMode, seconds: 0 });
  }

  function stop() {
    keysRef.current.clear();
    void send("/dog8/stop", {});
  }

  if (status && !available) {
    return <Empty>{status.reason || "当前工程不是八舵机机械狗构型。"}</Empty>;
  }

  return (
    <div className="snake-workspace">
      <Panel title="机械狗任务" action={<Pill tone={running ? "orange" : ready ? "green" : "neutral"}>{phaseText}</Pill>}>
        <p className="snake-topic-hint">
          启动后用 WASD 控制，松开即零速度；按下移动键会打断正在进行的动作。
          {configuredMode === "left_hind"
            ? "空闲时每 5 秒自动触发一次左后腿动作；动作进行中或正在移动时会跳过，也可用下方按钮手动触发/取消。"
            : configuredMode === "gesture_suite"
              ? "空闲时每 5 秒随机触发挥手/伸懒腰/趴下/左后腿中的一个；动作进行中会忽略重复触发，也可用下方按钮手动触发。"
              : ""}
          启动后不限时，点“停止策略”结束；启动时会自动停止板端舵机/IMU 服务，停止任务时恢复。
        </p>
        {configuredMode === "gesture_suite" && (
          <p className="dog-warning">
            挥手/伸懒腰/趴下轨迹来自仿真动作库；伸懒腰快速版和趴下尚未完成实机验收，请在有人看护、可立即断电的条件下测试。
          </p>
        )}
        {!data.project_ready && (
          <p className="muted">
            请先在 <NavLink page="configuration">构型与导出</NavLink> 中确认当前绑定。
          </p>
        )}
        {status && !status.mapping_matches && (
          <p className="dog-warning">
            工程绑定与板端 Dog8 配置的舵机 ID 不一致（配置：{status.config_ids?.join(", ") || "—"}）。
          </p>
        )}
        {status?.message && <p className="muted">{status.message}</p>}
        <div className="snake-toolbar">
          {running ? (
            <button type="button" className="button danger" disabled={sending} onClick={stop}>
              <Square size={17} /> {sending ? "处理中…" : "停止策略"}
            </button>
          ) : (
            <button type="button" className="button primary" disabled={!ready} onClick={start}>
              <Play size={17} /> {sending ? "处理中…" : "启动策略"}
            </button>
          )}
        </div>
        {configuredMode === "left_hind" && (
          <div className="training-actions dog-gesture-actions">
            <button type="button" className="button light"
              disabled={!running || sending || gestureCooldown > 0}
              onClick={() => void triggerGesture()}>
              触发左后腿动作{gestureCooldown > 0 ? `（${gestureCooldown}s）` : ""}
            </button>
            <button type="button" className="button light"
              disabled={!running || sending}
              onClick={() => void command("/dog8/gesture", { event: "cancel" })}>
              取消左后腿动作
            </button>
          </div>
        )}
        {configuredMode === "gesture_suite" && (
          <div className="training-actions dog-gesture-actions">
            <button type="button" className="button light"
              disabled={!running || sending}
              onClick={() => void triggerSuiteGesture("wave")}>
              挥手
            </button>
            <button type="button" className="button light"
              disabled={!running || sending}
              onClick={() => void triggerSuiteGesture("front_stretch")}>
              伸懒腰
            </button>
            <button type="button" className="button light"
              disabled={!running || sending}
              onClick={() => void triggerSuiteGesture("lie")}>
              趴下
            </button>
            <button type="button" className="button light"
              disabled={!running || sending || gestureCooldown > 0}
              onClick={() => void triggerGesture()}>
              左后腿{gestureCooldown > 0 ? `（${gestureCooldown}s）` : ""}
            </button>
            <button type="button" className="button light"
              disabled={!running || sending}
              onClick={() => void command("/dog8/gesture", { event: "cancel" })}>
              取消动作
            </button>
          </div>
        )}
        {status?.log_tail && status?.fault && (
          <details className="snake-advanced">
            <summary>故障日志</summary>
            <pre>{status.log_tail}</pre>
          </details>
        )}
      </Panel>
    </div>
  );
}

type GimbalStatus = Models["GimbalStatus"];

const gimbalParamDefaults: ParamValues = {
  pitch_sign: "1", roll_sign: "1", yaw_sign: "1",
  pitch_zero_deg: "157.5", roll_zero_deg: "157.5", yaw_zero_deg: "157.5",
  kp: "2", kd: "0.2", max_joint_rate_deg_s: "120",
  track_gain_x_deg: "20", track_gain_y_deg: "20",
  track_deadband: "0.05", track_max_step_deg: "5",
  track_update_period_s: "0.1", track_result_timeout_s: "0.5",
  track_horizontal_joint: "yaw", track_vertical_joint: "pitch",
  track_horizontal_sign: "-1", track_vertical_sign: "1",
};

const gimbalParamFields = [
  { key: "kp", label: "姿态 Kp" },
  { key: "kd", label: "姿态 Kd" },
  { key: "max_joint_rate_deg_s", label: "关节限速 °/s" },
  { key: "pitch_zero_deg", label: "Pitch 零位 °" },
  { key: "roll_zero_deg", label: "Roll 零位 °" },
  { key: "yaw_zero_deg", label: "Yaw 零位 °" },
  { key: "track_gain_x_deg", label: "跟踪水平增益" },
  { key: "track_gain_y_deg", label: "跟踪垂直增益" },
  { key: "track_deadband", label: "跟踪死区" },
  { key: "track_max_step_deg", label: "跟踪单步上限 °" },
  { key: "track_update_period_s", label: "跟踪更新周期 s" },
  { key: "track_result_timeout_s", label: "视觉结果超时 s" },
] as const;

function stringifyGimbalParams(saved?: Record<string, unknown>): ParamValues {
  const next = { ...gimbalParamDefaults };
  if (!saved) return next;
  for (const key of Object.keys(next)) {
    if (key in saved) next[key] = String(saved[key]);
  }
  return next;
}

function gimbalParamsPayload(values: ParamValues): Record<string, unknown> | null {
  const result: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(values)) {
    if (key === "track_horizontal_joint" || key === "track_vertical_joint") {
      result[key] = raw;
      continue;
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    result[key] = value;
  }
  return result;
}

function gimbalMappingPayload(pitch: string, roll: string, yaw: string,
                              strict: boolean): Record<string, number> | null {
  const values = [Number(pitch), Number(roll), Number(yaw)];
  if (values.some((value) => !Number.isInteger(value) || value < 1 || value > 253)
      || new Set(values).size !== 3) {
    return strict ? null : {};
  }
  return {
    pitch_servo_id: values[0], roll_servo_id: values[1], yaw_servo_id: values[2],
  };
}

function useGimbalStatus() {
  const [status, setStatus] = useState<GimbalStatus>();
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function poll() {
      try {
        const next = await request<GimbalStatus>("/gimbal/status");
        if (active) setStatus(next);
      } catch {
        // 板端离线时保留上一次状态，恢复后下一轮更新。
      } finally {
        if (active) timer = window.setTimeout(poll, 1000);
      }
    }
    void poll();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);
  return [status, setStatus] as const;
}

function GimbalTaskCard({ data, act, busy, notify }: Pick<PageProps, "data" | "act" | "busy" | "notify">) {
  const [status, setStatus] = useGimbalStatus();
  const [pitch, setPitch] = useState("");
  const [roll, setRoll] = useState("");
  const [yaw, setYaw] = useState("");
  const [trackMode, setTrackMode] = useState<"hold" | "track">("hold");
  const [target, setTarget] = useState("");
  const [params, setParams] = useState<ParamValues>(gimbalParamDefaults);
  const [sending, setSending] = useState(false);
  const seededProject = useRef<string | null>(null);
  const actRef = useRef(act);
  useEffect(() => { actRef.current = act; }, [act]);

  useEffect(() => {
    if (!status) return;
    const projectId = data.view.project_id ?? "";
    if (seededProject.current === projectId) return;
    const saved = status.settings;
    const savedMapping = saved?.mapping;
    if (savedMapping && ["pitch_servo_id", "roll_servo_id", "yaw_servo_id"]
      .every((key) => Number.isInteger(savedMapping[key]))) {
      setPitch(String(savedMapping.pitch_servo_id));
      setRoll(String(savedMapping.roll_servo_id));
      setYaw(String(savedMapping.yaw_servo_id));
    } else if (status.node_mapping) {
      setPitch(String(status.node_mapping.pitch_servo_id ?? ""));
      setRoll(String(status.node_mapping.roll_servo_id ?? ""));
      setYaw(String(status.node_mapping.yaw_servo_id ?? ""));
    } else {
      const mapping = status.mapping;
      // 云台机械链从基座到末端是 yaw→roll→pitch；确认 URDF 关节顺序为 J1..J3。
      setPitch(String(mapping?.J3 ?? ""));
      setRoll(String(mapping?.J2 ?? ""));
      setYaw(String(mapping?.J1 ?? ""));
    }
    setParams(stringifyGimbalParams(saved?.params));
    setTrackMode(saved?.mode ?? "hold");
    setTarget(saved?.target ?? "");
    seededProject.current = projectId;
  }, [status, data.view.project_id]);

  // 页面参数改动后自动保存到当前工程；刷新后由 /gimbal/status 的 settings 恢复。
  useEffect(() => {
    if (seededProject.current === null
        || seededProject.current !== (data.view.project_id ?? "")) return;
    const timer = window.setTimeout(() => {
      const values = gimbalParamsPayload(params);
      if (!values) return;
      const mapping = gimbalMappingPayload(pitch, roll, yaw, false);
      void actRef.current("/gimbal/settings", {
        mapping: mapping ?? {},
        mode: trackMode,
        target,
        params: values,
      }, "PUT");
    }, 400);
    return () => window.clearTimeout(timer);
  }, [pitch, roll, yaw, trackMode, target, params, data.view.project_id]);

  const available = Boolean(status?.available);
  const online = Boolean(status?.online);
  const enabled = Boolean(status?.enabled);
  const configured = Boolean(status?.configured);
  const nodeRunning = Boolean(status?.node_running);
  const running = Boolean(status?.running);
  const servicesReady = Boolean(status?.servo_service_active && status?.imu_service_active);
  const visionReady = Boolean(status?.vision_available && status?.camera_service_active);
  const ready = available && online && enabled && configured && servicesReady && visionReady
    && data.project_ready && !busy && !sending && !nodeRunning;
  const phaseText = !status ? "读取中"
    : !available ? "构型不匹配"
      : !online ? "板端离线"
        : !enabled ? "未启用"
          : !configured ? "节点脚本缺失"
            : !status.servo_service_active ? "需启动舵机服务"
              : !status.imu_service_active ? "需启动 IMU 服务"
                : !status.vision_available ? "视觉识别不可用"
                  : !status.camera_service_active ? "相机服务未运行"
                    : nodeRunning && !status.vision_running ? "视觉识别未运行"
                      : !nodeRunning ? "节点未启动"
                        : !running ? "等待 IMU / 舵机"
                          : `运行中 · ${status.track ?? "hold"}`;
  const pillTone = running ? "green" : nodeRunning ? "orange" : ready ? "blue" : "neutral";

  async function send(path: string, body: unknown) {
    setSending(true);
    try {
      const next = await request<GimbalStatus>(path, {
        method: "POST", contextId: data.context_id, body,
      });
      setStatus(next);
      if (next.message) notify(next.message);
    } catch (error) {
      notify(errorMessage(error));
    } finally {
      setSending(false);
    }
  }

  async function command(path: string, body: unknown) {
    try {
      await request(path, { method: "POST", contextId: data.context_id, body });
    } catch (error) {
      notify(errorMessage(error));
    }
  }

  function mappingPayload() {
    const mapping = gimbalMappingPayload(pitch, roll, yaw, true);
    if (!mapping) notify("pitch/roll/yaw 必须选择工程绑定的三个不同舵机 ID。");
    return mapping;
  }

  function start() {
    const mapping = mappingPayload();
    if (!mapping) return;
    const values = gimbalParamsPayload(params);
    if (!values) {
      notify("云台高级参数必须是数字。");
      return;
    }
    void send("/gimbal/start", { mapping, params: values });
  }

  function stop() {
    void send("/gimbal/stop", {});
  }

  function applyMapping() {
    const mapping = mappingPayload();
    if (!mapping) return;
    void command("/gimbal/mapping", { mapping });
  }

  function applyTrack() {
    const dataValue = trackMode === "hold" ? "hold" : `track:${target.trim()}`;
    if (trackMode === "track" && !target.trim()) {
      notify("跟踪模式需要填写目标名称。");
      return;
    }
    void command("/gimbal/track", { data: dataValue });
  }

  function setParam(key: string, value: string) {
    setParams((current) => ({ ...current, [key]: value }));
  }

  if (status && !available) {
    return <Empty>{status.reason || "当前工程不是三舵机云台构型。"}</Empty>;
  }

  return (
    <div className="snake-workspace">
      <Panel title="三轴云台任务" action={<Pill tone={pillTone}>{phaseText}</Pill>}>
        <p className="snake-topic-hint">
          云台节点使用板端舵机服务和 IMU 服务，捕获当前 IMU 姿态后闭环保持；
          视觉跟踪需要 `vision_on_robot` 提供 `/vision_on_robot/result`。数字孪生、机械蛇、机械狗与云台不能同时控制总线。
        </p>
        {!data.project_ready && (
          <p className="muted">
            请先在 <NavLink page="configuration">构型与导出</NavLink> 中确认当前绑定。
          </p>
        )}
        {status && !status.servo_service_active && (
          <p className="dog-warning">
            舵机服务未运行：<code>sudo systemctl start s100-servo@sunrise.service</code>
          </p>
        )}
        {status && !status.imu_service_active && (
          <p className="dog-warning">
            IMU 服务未运行：<code>sudo systemctl start yahboom-imu.service</code>
          </p>
        )}
        {status && !status.vision_available && (
          <p className="dog-warning">
            视觉识别不可用：检查 `vision_on_robot` 安装、YOLOv5 HBM 模型和 COCO 标签。
          </p>
        )}
        {status && status.vision_available && !status.camera_service_active && (
          <p className="dog-warning">
            模块相机服务未运行：<code>sudo systemctl start modular-robots-module-camera.service</code>
          </p>
        )}
        {status && nodeRunning && !status.vision_running && (
          <p className="dog-warning">
            云台正在运行，但视觉识别节点未运行，跟踪不会产生识别结果。
          </p>
        )}
        <div className="snake-mapping">
          <span>pitch / roll / yaw</span>
          <label className="gimbal-mapping-select">
            <small>pitch</small>
            <select value={pitch} onChange={(event) => setPitch(event.target.value)}>
              <option value="">—</option>
              {Object.entries(status?.mapping ?? {}).map(([key, value]) => (
                <option key={key} value={value}>{key} · {value}</option>
              ))}
            </select>
          </label>
          <label className="gimbal-mapping-select">
            <small>roll</small>
            <select value={roll} onChange={(event) => setRoll(event.target.value)}>
              <option value="">—</option>
              {Object.entries(status?.mapping ?? {}).map(([key, value]) => (
                <option key={key} value={value}>{key} · {value}</option>
              ))}
            </select>
          </label>
          <label className="gimbal-mapping-select">
            <small>yaw</small>
            <select value={yaw} onChange={(event) => setYaw(event.target.value)}>
              <option value="">—</option>
              {Object.entries(status?.mapping ?? {}).map(([key, value]) => (
                <option key={key} value={value}>{key} · {value}</option>
              ))}
            </select>
          </label>
          {nodeRunning && (
            <button type="button" className="button light" disabled={sending}
              onClick={applyMapping}>应用映射</button>
          )}
        </div>
        <dl className="training-facts gimbal-facts">
          <dt>姿态误差</dt><dd>{status?.attitude_error_deg != null ? status.attitude_error_deg.toFixed(2) + "°" : "—"}</dd>
          <dt>q pitch / roll / yaw</dt>
          <dd>
            {status?.q_pitch_deg != null ? status.q_pitch_deg.toFixed(1) : "—"} /{" "}
            {status?.q_roll_deg != null ? status.q_roll_deg.toFixed(1) : "—"} /{" "}
            {status?.q_yaw_deg != null ? status.q_yaw_deg.toFixed(1) : "—"} °
          </dd>
          <dt>IMU 年龄</dt><dd>{status?.imu_age_s != null ? status.imu_age_s.toFixed(2) + " s" : "—"}</dd>
          <dt>视觉识别</dt>
          <dd>{status?.vision_running ? "运行中" : status?.vision_available ? "未启动" : "不可用"}</dd>
        </dl>
        <div className="snake-toolbar">
          <label>
            <span>指向模式</span>
            <select value={trackMode} onChange={(event) => setTrackMode(event.target.value as typeof trackMode)}>
              <option value="hold">保持当前指向</option>
              <option value="track">视觉跟踪目标</option>
            </select>
          </label>
          {trackMode === "track" && (
            <label>
              <span>目标名称</span>
              <input value={target} onChange={(event) => setTarget(event.target.value)}
                placeholder="例如 bottle" />
            </label>
          )}
          <button type="button" className="button light" disabled={!nodeRunning || sending}
            onClick={applyTrack}>应用跟踪</button>
          {nodeRunning ? (
            <button type="button" className="button danger" disabled={sending} onClick={stop}>
              <Square size={17} /> 停止云台
            </button>
          ) : (
            <button type="button" className="button primary" disabled={!ready} onClick={start}>
              <Play size={17} /> 启动云台
            </button>
          )}
        </div>
        {status?.message && <p className="muted">{status.message}</p>}
        {status?.node_log && status.phase === "stopped" && (
          <details className="snake-advanced">
            <summary>节点日志</summary>
            <pre>{status.node_log}</pre>
          </details>
        )}
        <details className="snake-advanced">
          <summary><SlidersHorizontal size={17} aria-hidden="true" /> 高级参数（启动时应用）</summary>
          <div className="snake-param-grid">
            {gimbalParamFields.map(({ key, label }) => (
              <label key={key}>
                <span>{label}</span>
                <input type="number" inputMode="decimal" step="any" value={params[key]}
                  onChange={(event) => setParam(key, event.target.value)} />
              </label>
            ))}
            {(["pitch_sign", "roll_sign", "yaw_sign"] as const).map((key) => (
              <label key={key}>
                <span>{key.replace("_sign", "").toUpperCase()} 方向</span>
                <select value={params[key]} onChange={(event) => setParam(key, event.target.value)}>
                  <option value="1">+1</option>
                  <option value="-1">-1</option>
                </select>
              </label>
            ))}
            <label>
              <span>水平关节</span>
              <select value={params.track_horizontal_joint}
                onChange={(event) => setParam("track_horizontal_joint", event.target.value)}>
                <option value="yaw">yaw</option>
                <option value="pitch">pitch</option>
              </select>
            </label>
            <label>
              <span>垂直关节</span>
              <select value={params.track_vertical_joint}
                onChange={(event) => setParam("track_vertical_joint", event.target.value)}>
                <option value="pitch">pitch</option>
                <option value="yaw">yaw</option>
              </select>
            </label>
            <label>
              <span>水平符号</span>
              <select value={params.track_horizontal_sign}
                onChange={(event) => setParam("track_horizontal_sign", event.target.value)}>
                <option value="-1">-1</option>
                <option value="1">+1</option>
              </select>
            </label>
            <label>
              <span>垂直符号</span>
              <select value={params.track_vertical_sign}
                onChange={(event) => setParam("track_vertical_sign", event.target.value)}>
                <option value="1">+1</option>
                <option value="-1">-1</option>
              </select>
            </label>
          </div>
        </details>
      </Panel>
    </div>
  );
}

export function RunTasks(props: PageProps) {
  // 切换工程时重建任务卡，避免上一工程的云端状态/本地参数短暂串到新工程。
  const projectKey = props.data.view.project_id ?? "";
  if (props.data.robot.profile === "dog") {
    return <DogTaskCard key={`dog:${projectKey}`} {...props} />;
  }
  if (props.data.robot.profile === "gimbal") {
    return <GimbalTaskCard key={`gimbal:${projectKey}`} {...props} />;
  }
  if (props.data.robot.profile === "snake") {
    return <SnakeTaskCard key={`snake:${projectKey}`} {...props} />;
  }
  return <Empty>当前工程没有对应的运行任务。</Empty>;
}
