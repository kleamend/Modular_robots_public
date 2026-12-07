import * as THREE from "three";
import type { Robot } from "../api/client";

const DAMPING = 0.012;
const ITERATIONS = 28;
const SOLVER_TOLERANCE_M = 0.0015;
const LIMIT_EPSILON_RAD = 1e-6;
const MIN_STEP_RAD = 1e-5;
const MAX_STEP_RAD = 0.22;
const MAX_STEP_ATTEMPTS = 4;
const STRAIGHT_ELBOW_RAD = 0.015;
const ELBOW_NUDGE_RAD = 0.06;
export const ENDPOINT_TOLERANCE = 0.008;

type Joint = Robot["joints"][number];

function clampJointAngle(joint: Joint, angle: number) {
  return THREE.MathUtils.clamp(angle, joint.lower_rad, joint.upper_rad);
}

function jointDeltas(columns: THREE.Vector3[], error: THREE.Vector3) {
  // 每列表示一个关节转一弧度时，末端沿 x、y、z 移动多少。
  // 阻尼最小二乘法把末端需要移动的距离分配给多个关节，在手臂接近伸直时也能限制角度跳变。
  // 三维位置只对应 3×3 系统。先累加 J·Jᵀ + λ²I，再用每列点积把修正分回各个关节。
  const system = new THREE.Matrix3().identity().multiplyScalar(DAMPING ** 2);
  const matrixElements = system.elements;
  for (const { x, y, z } of columns) {
    matrixElements[0] += x * x;
    matrixElements[1] += x * y;
    matrixElements[2] += x * z;
    matrixElements[3] += y * x;
    matrixElements[4] += y * y;
    matrixElements[5] += y * z;
    matrixElements[6] += z * x;
    matrixElements[7] += z * y;
    matrixElements[8] += z * z;
  }
  const correction = error.clone().applyMatrix3(system.invert());
  return columns.map((column) => column.dot(correction));
}

export function createEndpointIK(
  tip: THREE.Object3D,
  joints: Robot["joints"],
  angleAt: (jointId: string) => number,
) {
  // 只复制末端到基座这条链的位置和方向。求解过程中反复试转关节，场景和设备都不会被直接修改。
  const ancestors: THREE.Object3D[] = [];
  for (let node: THREE.Object3D | null = tip; node; node = node.parent) {
    ancestors.unshift(node);
  }
  const transforms = ancestors.map((node) => new THREE.Object3D().copy(node, false));
  for (let index = 1; index < transforms.length; index++) {
    transforms[index - 1].add(transforms[index]);
  }
  // 只在拖动开始时建立转子索引。分支上的关节未出现在末端祖先链中，不参与求解。
  const rotorByName = new Map<string, THREE.Object3D>();
  for (const transform of transforms) {
    if (transform.name.startsWith("rotor:") && !rotorByName.has(transform.name)) {
      rotorByName.set(transform.name, transform);
    }
  }
  const chain = joints.flatMap((joint) => {
    const rotor = rotorByName.get("rotor:" + joint.id);
    return rotor ? [{
      joint,
      rotor,
      axis: new THREE.Vector3(...joint.axis).normalize(),
    }] : [];
  });
  const elbow = chain.findIndex(({ joint }) => joint.role === "elbow_pitch");
  const initial = chain.map(({ joint }) => clampJointAngle(joint, angleAt(joint.id)));
  let angles = initial.slice();
  const simulatedTip = transforms[transforms.length - 1];
  const position = new THREE.Vector3();

  function update(candidate: number[]) {
    chain.forEach(({ rotor, axis }, index) => {
      rotor.quaternion.setFromAxisAngle(axis, candidate[index]);
    });
    transforms[0].updateMatrixWorld(true);
    return position.setFromMatrixPosition(simulatedTip.matrixWorld);
  }

  const origin = update(initial).clone();

  function solve(goal: THREE.Vector3) {
    let bestAngles = angles;
    let bestDistance = update(angles).distanceTo(goal);
    let nudged = false;
    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      const error = goal.clone().sub(update(angles));
      if (error.length() <= SOLVER_TOLERANCE_M) break;

      const columns = chain.map(({ rotor, axis }) => {
        const pivot = new THREE.Vector3().setFromMatrixPosition(rotor.matrixWorld);
        // 世界空间中的瞬时速度来自转轴方向叉乘旋转中心到末端的力臂。
        const worldAxis = axis.clone().transformDirection(rotor.matrixWorld);
        const leverArm = position.clone().sub(pivot);
        return worldAxis.cross(leverArm);
      });
      let deltas = jointDeltas(columns, error);
      // 到了限位还往外推的关节暂时退出本轮，让其余关节继续分担。
      let blocked = false;
      columns.forEach((column, index) => {
        const { lower_rad, upper_rad } = chain[index].joint;
        if ((angles[index] <= lower_rad + LIMIT_EPSILON_RAD && deltas[index] < 0) ||
            (angles[index] >= upper_rad - LIMIT_EPSILON_RAD && deltas[index] > 0)) {
          column.set(0, 0, 0);
          blocked = true;
        }
      });
      if (blocked) deltas = jointDeltas(columns, error);

      const largest = Math.max(...deltas.map(Math.abs));
      if (largest < MIN_STEP_RAD && !nudged && elbow >= 0 && Math.abs(angles[elbow]) < STRAIGHT_ELBOW_RAD) {
        // 手臂完全伸直时，往基座方向移动需要先弯起肘部，才能得到向内的位移。
        const bent = angles.slice();
        bent[elbow] = Math.min(bent[elbow] + ELBOW_NUDGE_RAD, chain[elbow].joint.upper_rad);
        angles = bent;
        nudged = true;
        continue;
      }
      if (largest < MIN_STEP_RAD) break;

      // 先限制最大单步转角，再逐次减半。只有试转让末端更接近目标，才纳入解。
      let scale = Math.min(1, MAX_STEP_RAD / largest);
      let improved = false;
      for (let attempt = 0; attempt < MAX_STEP_ATTEMPTS; attempt++, scale *= 0.5) {
        const candidate = angles.map((angle, index) =>
          clampJointAngle(chain[index].joint, angle + deltas[index] * scale),
        );
        const distance = update(candidate).distanceTo(goal);
        if (distance < bestDistance) {
          angles = candidate;
          bestAngles = candidate;
          bestDistance = distance;
          improved = true;
          break;
        }
      }
      if (!improved) break;
    }

    // 每次从上一帧角度继续求解，拖动时关节能更自然地接续上一帧的姿态。
    angles = bestAngles;
    return {
      positions: Object.fromEntries(chain.map(({ joint }, index) => [joint.id, angles[index]])),
      error: bestDistance,
    };
  }

  return { origin, solve };
}
