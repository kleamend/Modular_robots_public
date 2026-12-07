import { useState } from "react";
import type { PageProps } from "../../app/types";
import RobotScene from "../../components/RobotScene";
import { PageTitle, Panel, Pill } from "../../components/ui";
import "./twin.css";

export default function TwinPage(props: PageProps) {
  return <SimulatedTwin key={props.data.context_id} {...props} />;
}

function SimulatedTwin({ data, act, busy }: PageProps) {
  const { robot, telemetry } = data;
  const [targets, setTargets] = useState<Record<string, number>>({});
  const stopped = telemetry.stop_latched;
  const command = () => act("/control/targets", {
    assembly_version: robot.assembly_version, positions_rad: targets, complete_move: true,
  });

  return <>
    <PageTitle title="数字孪生" action={<Pill tone="blue">本地模拟</Pill>} />
    <Panel title="构型预览">
      <RobotScene robot={robot} telemetry={telemetry} previewPositions={targets} />
    </Panel>
    <Panel title="模拟关节目标">
      <p>调整目标角度后，应用到本地模拟机器人。</p>
      <div className="twin-joint-list">
        {robot.joints.map((joint) => {
          const measured = telemetry.joints.find((feedback) => feedback.id === joint.id)?.position_rad ?? 0;
          const angle = targets[joint.id] ?? measured;
          return <label key={joint.id} style={{ display: "block", marginBottom: 8 }}>
            {joint.id} · {Math.round(angle * 180 / Math.PI)}°
            <input type="range" aria-label={joint.id} min={joint.lower_rad} max={joint.upper_rad} step={0.01}
              disabled={stopped || busy} value={angle}
              onChange={(event) => setTargets((current) => ({ ...current, [joint.id]: Number(event.target.value) }))} />
          </label>;
        })}
      </div>
      <div className="toolbar">
        <button className="button primary"
          disabled={stopped || busy || !data.project_ready || !Object.keys(targets).length}
          onClick={() => void command()}>应用模拟目标</button>
        <button className="button light" disabled={busy}
          onClick={() => void act(stopped ? "/control/release" : "/control/stop")}>
          {stopped ? "解除模拟停止" : "停止模拟"}
        </button>
      </div>
    </Panel>
  </>;
}
