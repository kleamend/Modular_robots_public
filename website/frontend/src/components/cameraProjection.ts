import type { PerspectiveCamera } from "three";
import type { Models } from "../api/client";

export function applyCameraCalibration(
  camera: PerspectiveCamera,
  calibration: Models["CameraCalibration"],
) {
  const { width_px, height_px, fx_px, fy_px, cx_px, cy_px } = calibration;
  const { near, far } = camera;
  // 内参对应已去畸变的画面。以主点为光轴，把像素到边缘的距离换成近裁面上的长度。
  // 像素 Y 向下，相机局部 Y 向上，所以画面顶部在正侧、底部在负侧。
  const left = (-cx_px * near) / fx_px;
  const right = ((width_px - cx_px) * near) / fx_px;
  const top = (cy_px * near) / fy_px;
  const bottom = (-(height_px - cy_px) * near) / fy_px;
  camera.projectionMatrix.makePerspective(left, right, top, bottom, near, far);
  // 正向投影用于画面叠加，逆矩阵用于把画面坐标反投影为射线。
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  // 外参已经是机器人基座坐标系下的相机位置与朝向，直接写入相机，光轴沿局部 -Z。
  camera.position.fromArray(calibration.camera_position_m);
  camera.quaternion.fromArray(calibration.camera_orientation_xyzw).normalize();
  camera.updateMatrixWorld();
}
