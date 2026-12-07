import { Matrix4 } from "three";
import type { Models } from "../../api/client";

type ScanModule = Models["ScanModule"];

export const CAD_TO_WEB_ROTATION_X_RAD = -Math.PI / 2;
export const METERS_PER_MM = 0.001;
const MM_PER_METER = 1000;
const ORIGIN_MM = [0, 0, 0] as const;

export function scanPoseMatrix(
  rotation: ScanModule["rotation"],
  positionMm: readonly [number, number, number] = ORIGIN_MM,
) {
  const [x, y, z] = rotation;
  const [px, py, pz] = positionMm;
  // 服务端按矩阵行传递旋转和位移。Matrix4.set 接收同样的行顺序，平移项从毫米换成米。
  return new Matrix4().set(
    x[0], x[1], x[2], px / MM_PER_METER,
    y[0], y[1], y[2], py / MM_PER_METER,
    z[0], z[1], z[2], pz / MM_PER_METER,
    0, 0, 0, 1,
  );
}

export function stepAlignmentMatrix(alignment: ScanModule["step_to_module"]) {
  // STEP 参考原点与网页模型原点可能不同。保留右列的平移，才能让几何和连接面一起对齐。
  const [x, y, z] = alignment;
  return scanPoseMatrix(alignment, [x[3], y[3], z[3]]);
}
