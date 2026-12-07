import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { Robot } from "../api/client";

export type ModuleSurface = { material: THREE.MeshStandardMaterial; baseColor: THREE.Color };

// 按构型生成示意几何。渲染器、相机和遥测更新在 RobotScene 中管理。
export function createRobotGeometry(robot: Robot) {
  const cream = new THREE.MeshStandardMaterial({
    color: 0xf5f1e7,
    roughness: 0.32,
    metalness: 0.18,
  });
  const silver = new THREE.MeshStandardMaterial({
    color: 0xc3c8d0,
    roughness: 0.23,
    metalness: 0.85,
  });
  const dark = new THREE.MeshStandardMaterial({
    color: 0x22252e,
    roughness: 0.4,
    metalness: 0.3,
  });
  const wireRed = new THREE.MeshStandardMaterial({
    color: 0xb91c2d,
    roughness: 0.45,
  });
  const body = new THREE.Group();
  const rotors = new Map<string, THREE.Group>();
  const outputs = new Map<string, THREE.Group>();
  const moduleMaterials = new Map<string, ModuleSurface[]>();
  const addBlock = (
    parent: THREE.Object3D,
    size: [number, number, number],
    position: [number, number, number],
    material: THREE.Material,
    radius = 0.003,
  ) => {
    const mesh = new THREE.Mesh(
      new RoundedBoxGeometry(...size, 3, radius),
      material,
    );
    mesh.position.fromArray(position);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
  };
  const addCylinder = (
    parent: THREE.Object3D,
    radius: number,
    depth: number,
    position: THREE.Vector3,
    axis: THREE.Vector3,
    material: THREE.Material,
  ) => {
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, depth, 32),
      material,
    );
    mesh.position.copy(position);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    mesh.castShadow = true;
    parent.add(mesh);
  };
  if (robot.profile === "quadruped") {
    addBlock(body, [0.2, 0.045, 0.32], [0, 0.3, 0], cream, 0.007);
    addBlock(body, [0.15, 0.012, 0.23], [0, 0.329, 0], dark);
  } else {
    addBlock(body, [0.17, 0.026, 0.16], [0, 0.013, 0], cream, 0.008);
    addBlock(body, [0.13, 0.007, 0.12], [0, 0.029, 0], silver);
    for (const x of [-0.065, 0.065])
      for (const z of [-0.058, 0.058])
        addCylinder(
          body,
          0.004,
          0.003,
          new THREE.Vector3(x, 0.029, z),
          new THREE.Vector3(0, 1, 0),
          dark,
        );
  }
  // 父关节先构建，子关节挂到它的输出端。比如机械臂转动肩关节时，肘和手腕会跟着移动。
  // origin_m 是安装位置，单位为米。origin_rpy_rad 是安装方向，单位为弧度。
  const parentIds = new Set(robot.joints.map((joint) => joint.parent_id));
  for (const joint of robot.joints) {
    const frame = new THREE.Group();
    // 射线碰到模块外壳后，通过这层父节点找到对应关节。
    frame.name = "joint:" + joint.id;
    frame.position.fromArray(joint.origin_m);
    frame.rotation.set(...joint.origin_rpy_rad);
    (joint.parent_id ? (outputs.get(joint.parent_id) ?? body) : body).add(
      frame,
    );
    const shell = new THREE.MeshStandardMaterial({
      color: 0xba2930,
      roughness: 0.32,
      metalness: 0.45,
    });
    moduleMaterials.set(joint.module_id, [{ material: shell, baseColor: shell.color.clone() }]);
    const halfLength = joint.length_m / 2;
    addBlock(frame, [0.052, 0.021, 0.061], [0, 0.01, 0], cream);
    for (const z of [-0.027, 0.027])
      addBlock(
        frame,
        [0.049, halfLength, 0.009],
        [0, halfLength / 2, z],
        cream,
      );
    // frame 表示安装座，rotor 围绕关节轴转动，output 是下一个模块的连接位置。
    const rotor = new THREE.Group();
    rotor.position.y = halfLength;
    rotor.name = "rotor:" + joint.id;
    frame.add(rotor);
    addBlock(rotor, [0.044, 0.046, 0.045], [0, 0.009, 0], shell, 0.004);
    for (const z of [-0.024, 0.024]) {
      addBlock(
        rotor,
        [0.045, halfLength - 0.018, 0.006],
        [0, (halfLength + 0.018) / 2, z],
        cream,
      );
    }
    addBlock(rotor, [0.047, 0.014, 0.048], [0, halfLength - 0.007, 0], cream);
    const axis = new THREE.Vector3(...joint.axis).normalize();
    addCylinder(rotor, 0.023, 0.067, new THREE.Vector3(), axis, silver);
    const basis = new THREE.Vector3(
      Math.abs(axis.y) > 0.9 ? 1 : 0,
      Math.abs(axis.y) > 0.9 ? 0 : 1,
      0,
    );
    const tangent = new THREE.Vector3().crossVectors(axis, basis).normalize();
    for (const side of [-1, 1]) {
      const face = axis.clone().multiplyScalar(side * 0.035);
      addCylinder(rotor, 0.018, 0.003, face, axis, cream);
      addCylinder(
        rotor,
        0.009,
        0.004,
        face.clone().addScaledVector(axis, side * 0.002),
        axis,
        silver,
      );
      for (let index = 0; index < 6; index++) {
        const angle = (index * Math.PI) / 3;
        const position = face
          .clone()
          .addScaledVector(basis, Math.cos(angle) * 0.014)
          .addScaledVector(tangent, Math.sin(angle) * 0.014)
          .addScaledVector(axis, side * 0.003);
        addCylinder(rotor, 0.0017, 0.002, position, axis, dark);
      }
    }
    for (const [offset, material] of [
      [-0.002, dark],
      [0.002, wireRed],
    ] as const) {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.026, -0.025, -0.027 + offset),
        new THREE.Vector3(0.038, -0.003, -0.038 + offset),
        new THREE.Vector3(0.03, 0.035, -0.03 + offset),
      ]);
      rotor.add(
        new THREE.Mesh(
          new THREE.TubeGeometry(curve, 14, 0.0014, 5, false),
          material,
        ),
      );
    }
    const output = new THREE.Group();
    output.position.y = halfLength;
    rotor.add(output);
    const isTip = !parentIds.has(joint.id);
    if (robot.profile === "arm" && isTip) {
      output.userData.endEffector = joint.id;
      // 把末端控制点放在两根夹指之间，屏幕上的拖拽区域也以这里为中心。
      const tip = new THREE.Object3D();
      tip.name = "tool-tip";
      tip.userData.jointId = joint.id;
      tip.position.y = 0.0615;
      output.add(tip);
      addBlock(output, [0.042, 0.022, 0.037], [0, 0.011, 0], dark);
      for (const x of [-0.019, 0.019])
        addBlock(output, [0.009, 0.045, 0.015], [x, 0.039, 0], dark);
    }
    if (robot.profile === "quadruped" && isTip) {
      addBlock(output, [0.045, 0.02, 0.065], [0, 0.01, 0], dark);
    }
    rotors.set(joint.id, rotor);
    outputs.set(joint.id, output);
  }

  return { body, rotors, moduleMaterials };
}
