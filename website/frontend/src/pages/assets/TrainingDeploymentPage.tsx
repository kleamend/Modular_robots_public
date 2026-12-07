import { useRef, useState } from "react";
import type { PageProps } from "../../app/types";
import { NavLink, PageTitle, Panel, statusText } from "../../components/ui";
import { DeploymentAssets } from "./AssetsPage";

export default function TrainingDeploymentPage(props: PageProps) {
  const { data, act, busy } = props;
  const [artifactId, setArtifactId] = useState("");
  const latestJob = data.jobs[0];
  const generateButton = useRef<HTMLButtonElement>(null);
  return <>
    <PageTitle title="训练与部署" action={<NavLink page="data">录制与回放</NavLink>} />
    <Panel title="本地模拟作业" action={
      <button ref={generateButton} className="button primary" disabled={busy || !data.project_ready}
        onClick={() => void act("/jobs", { kind: "program", request_id: crypto.randomUUID() })}>
        生成模拟程序
      </button>
    }>
      <p>模拟作业用于体验进度和版本管理。{latestJob && statusText[latestJob.status]}</p>
    </Panel>
    <DeploymentAssets {...props} artifactId={artifactId} selectArtifact={setArtifactId}
      openTraining={() => generateButton.current?.focus()} />
  </>;
}
