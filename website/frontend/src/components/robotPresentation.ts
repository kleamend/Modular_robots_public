export const jointNames: Record<string, string> = {
  base_yaw: "基座旋转",
  shoulder_pitch: "肩部俯仰",
  elbow_pitch: "肘部俯仰",
  wrist_pitch: "腕部俯仰",
  tool_roll: "末端旋转",
  front_left_hip: "左前髋关节",
  front_left_knee: "左前膝关节",
  front_right_hip: "右前髋关节",
  front_right_knee: "右前膝关节",
  rear_left_hip: "左后髋关节",
  rear_left_knee: "左后膝关节",
  rear_right_hip: "右后髋关节",
  rear_right_knee: "右后膝关节",
};

export function degrees(radians: number) {
  return (radians * 180) / Math.PI;
}

export function duration(seconds: number) {
  const value = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

export function visionModuleLabel(id: string) {
  return id.replace(/^N0*/, "M");
}
