import { Camera, Compass, Cpu } from "lucide-react";
import type { Models } from "../../api/client";
import type { S100Status } from "../../app/useS100Status";
import { Panel, Pill } from "../../components/ui";

export function S100DevicePanels({ display }: { s100: S100Status; display: Models["DisplayStatus"] }) {
  return <div className="device-workbench-stack">
    <Panel title="设备状态" action={<Pill tone="neutral">本地模拟</Pill>}>
      <p>公开版使用模拟设备。在板端可独立运行仓库提供的 USB 相机和 IMU 节点。</p>
    </Panel>
    <Panel title="工作台会话">
      <p>本机在线会话 {display.local_browser_sessions}</p>
    </Panel>
  </div>;
}

export function S100PeripheralPanels() {
  return <div className="device-workbench-stack">
    <Panel title={<><Camera size={20} /> USB 摄像头</>}>
      <p>板端 ROS 2 节点发布彩色图像和相机信息。</p>
    </Panel>
    <Panel title={<><Compass size={20} /> IMU</>}>
      <p>板端 ROS 2 节点发布角速度、加速度和姿态。</p>
    </Panel>
    <Panel title={<><Cpu size={20} /> 舵机</>}>
      <p>公开工作台展示模拟关节状态。</p>
    </Panel>
  </div>;
}
