import * as THREE from "three";
import type { Models, Robot } from "../../api/client";
import type { ModuleSurface } from "../robotGeometry";
import { disposeModels, loadModuleLibrary, type ModuleLibrary } from "./moduleLibrary";
import type { ModuleKind } from "./assemblyGeometry";
import { actuatorSide, assemblyHierarchy } from "./boundAssembly";
import { CAD_TO_WEB_ROTATION_X_RAD, scanPoseMatrix, stepAlignmentMatrix } from "./scanTransforms";

type Joint = Robot["joints"][number];
type ScanModule = Models["ScanModule"];

const EXPLODED_GAP_M = 0.025;

export async function loadModuleRobotGeometry(exploded = false, assembly?: Models["ScanAssembly"]) {
  const library = await loadModuleLibrary(undefined, ["actuator", "connector", "imu", "camera"]);
  const dispose = () => {
    for (const model of library.models.values()) disposeModels(model);
  };
  try {
    const parts = moduleParts(library);
    const gap = exploded ? EXPLODED_GAP_M : 0;
    return {
      build: (robot: Robot) => assembly
        ? createBoundRobotGeometry(robot.joints, assembly, parts)
        : createModuleRobotGeometry(robot, parts, gap),
      buildAssembly: (snapshot: Models["ScanAssembly"]) => createBoundRobotGeometry([], snapshot, parts).body,
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

function moduleParts(library: ModuleLibrary) {
  const port = (kind: ModuleKind, id: string) => {
    const face = library.catalog.modules[kind].interfaces.find((item) => item.id === id);
    if (!face) throw new Error(`模块接口缺失 ${kind}/${id}`);
    return new THREE.Vector3(...face.center_m);
  };
  const actuator = library.models.get("actuator");
  const connector = library.models.get("connector");
  const rotor = actuator?.getObjectByName("output");
  if (!actuator?.getObjectByName("fixed") || !rotor || !connector) {
    throw new Error("模块模型缺少固定件、输出件或连接块");
  }
  return {
    actuator, connector, imu: library.models.get("imu"), camera: library.models.get("camera"),
    rotorName: rotor.name,
    pivot: rotor.getWorldPosition(new THREE.Vector3()),
    pitchPorts: { fixed: port("actuator", "D"), output: port("actuator", "U") },
    axialPorts: { fixed: port("actuator", "B"), output: port("actuator", "F") },
    connectorHalfHeight: port("connector", "+y").y,
    connectorPitch: port("connector", "+x").x - port("connector", "-x").x,
  };
}

function modelCopies() {
  const moduleMaterials = new Map<string, ModuleSurface[]>();
  const geometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const sharedMaterials = new Map<THREE.Material, THREE.Material>();
  function clonePart(source: THREE.Object3D, moduleId?: string) {
    const model = source.clone(true);
    // 可选中的执行模块持有自己的材质副本，改色时固定件与输出件一起高亮。
    // 只作展示的零件共用副本。网格由同一棵场景树复用，独立于加载阶段的源模型。
    const materials = moduleId === undefined ? sharedMaterials : new Map<THREE.Material, THREE.Material>();
    const copyMaterial = (material: THREE.Material) => {
      if (!materials.has(material)) materials.set(material, material.clone());
      return materials.get(material)!;
    };
    model.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const geometry = object.geometry;
      if (!geometries.has(geometry)) geometries.set(geometry, geometry.clone());
      object.geometry = geometries.get(geometry)!;
      object.material = Array.isArray(object.material) ? object.material.map(copyMaterial) : copyMaterial(object.material);
    });
    if (moduleId !== undefined) {
      const surfaces = [...materials.values()]
        .filter((material) => material instanceof THREE.MeshStandardMaterial)
        .map((material) => ({ material, baseColor: material.color.clone() }));
      moduleMaterials.set(moduleId, surfaces);
    }
    return model;
  }
  return { clonePart, moduleMaterials };
}

function createModuleRobotGeometry(robot: Robot, parts: ReturnType<typeof moduleParts>, gap: number) {
  const body = new THREE.Group();
  const rotors = new Map<string, THREE.Group>();
  const outputs = new Map<string, THREE.Group>();
  const parentIds = new Set(robot.joints.map((joint) => joint.parent_id));
  const roots = robot.joints.filter((joint) => !joint.parent_id);
  const halfHeight = parts.connectorHalfHeight;
  const { clonePart, moduleMaterials } = modelCopies();

  const mounts = robot.profile === "quadruped"
    ? buildQuadrupedBase(body, roots, parts.connectorPitch, halfHeight, gap, () => clonePart(parts.connector))
    : new Map<string, THREE.Vector3>();

  for (const joint of robot.joints) {
    const frame = new THREE.Group();
    frame.name = "joint:" + joint.id;
    frame.position.copy(mounts.get(joint.id) ?? new THREE.Vector3(...joint.origin_m));
    frame.rotation.set(...joint.origin_rpy_rad);
    const parent = joint.parent_id ? outputs.get(joint.parent_id) : undefined;
    (parent ?? body).add(frame);
    if (!parent && !mounts.has(joint.id)) {
      const connector = clonePart(parts.connector);
      connector.position.y = -halfHeight - gap;
      frame.add(connector);
    }

    // GLB 的转轴是本地 Z 轴。沿安装方向选用 B/F 面，垂直安装方向选用 D/U 面。
    const axis = new THREE.Vector3(...joint.axis).normalize();
    const axial = Math.abs(axis.y) > 0.9;
    const ports = axial ? parts.axialPorts : parts.pitchPorts;
    if (axial && axis.y > 0) axis.negate();
    const up = axial ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    up.addScaledVector(axis, -up.dot(axis)).normalize();
    const side = new THREE.Vector3().crossVectors(up, axis);
    const actuator = clonePart(parts.actuator, joint.module_id);
    actuator.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, up, axis));
    actuator.position.copy(ports.fixed).applyQuaternion(actuator.quaternion).negate();
    if (parent && gap > 0) {
      // 将整个子模块从安装面移开，让后级仍按已保存的连接顺序排列。
      frame.position.add(actuator.position.clone().applyEuler(frame.rotation).setLength(gap));
    }
    frame.add(actuator);

    const rotor = new THREE.Group();
    rotor.name = "rotor:" + joint.id;
    rotor.position.copy(parts.pivot).applyQuaternion(actuator.quaternion).add(actuator.position);
    frame.add(rotor);
    // 只把输出件和后继模块挂到转子。固定壳体跟随父关节，保持当前关节的安装面。
    rotor.attach(actuator.getObjectByName(parts.rotorName)!);
    const output = new THREE.Group();
    output.position.copy(ports.output).sub(parts.pivot).applyQuaternion(actuator.quaternion);
    rotor.add(output);
    if (!parentIds.has(joint.id)) {
      const end = clonePart(parts.connector);
      end.position.y = halfHeight + gap;
      output.add(end);
      if (robot.profile === "arm") {
        end.userData.endEffector = joint.id;
        const tip = new THREE.Object3D();
        tip.name = "tool-tip";
        tip.userData.jointId = joint.id;
        tip.position.y = halfHeight;
        end.add(tip);
      }
    }
    rotors.set(joint.id, rotor);
    outputs.set(joint.id, output);
  }

  placeOnFloor(body);
  return { body, rotors, moduleMaterials };
}

function scanRestPose(module: ScanModule, worldUp: THREE.Matrix4) {
  // 识别用的 STEP 和网页 GLB 原点可能不同。先转入识别模块局部系，再用单帧位姿进入装配系。
  // 执行模块的 GLB 以 STEP 原点导出，需要 step→module 对齐；IMU、摄像头和连接块的
  // GLB 根节点已烘焙同一条对齐，再乘一次会把模块整体偏移到连接面之外。
  const pose = worldUp.clone().multiply(scanPoseMatrix(module.rotation, module.position_mm));
  return module.type === "servo" ? pose.multiply(stepAlignmentMatrix(module.step_to_module)) : pose;
}

function placeOnFloor(body: THREE.Group) {
  // 仅平移渲染容器，使中位姿态的最低点落在地面。各模块在构型内的相对位姿保持不变。
  const bounds = new THREE.Box3().setFromObject(body);
  if (!bounds.isEmpty()) body.position.y -= bounds.min.y;
}

function createBoundRobotGeometry(joints: Robot["joints"], assembly: Models["ScanAssembly"], parts: ReturnType<typeof moduleParts>) {
  const body = new THREE.Group();
  const rotors = new Map<string, THREE.Group>();
  const { clonePart, moduleMaterials } = modelCopies();
  type Mount = { object: THREE.Group; rest: THREE.Matrix4 };
  const mounts = new Map<string, { frame: Mount; moving?: Mount; anchor?: string; joint?: string }>();
  const root = { object: body, rest: new THREE.Matrix4() };
  const yUp = new THREE.Matrix4().makeRotationX(CAD_TO_WEB_ROTATION_X_RAD);
  const nodes = assemblyHierarchy(assembly);
  const byModule = new Map(joints.map((joint) => [joint.module_id, joint]));
  const parents = new Set(nodes.map(({ parent }) => parent));
  const tips: { mount: Mount; id: string; offset: THREE.Vector3 }[] = [];

  for (const { module, parent, face, parentFace } of nodes) {
    const parentMount = parent ? mounts.get(parent) : undefined;
    // 下游模块跟随父模块的实际接合侧。另一侧单独挂到转子，接向基座的一侧留在关节框架。
    const mount = parentMount?.moving && actuatorSide(parentFace) !== parentMount.anchor
      ? parentMount.moving : parentMount?.frame ?? root;
    const rest = scanRestPose(module, yUp);
    const object = new THREE.Group();
    // 识别返回全局静止位姿。乘父挂点的逆矩阵后得到局部位姿，后续旋转自然沿父子链传播。
    object.applyMatrix4(mount.rest.clone().invert().multiply(rest));
    mount.object.add(object);
    const frame = { object, rest };
    const joint = byModule.get(module.id);
    if (!joint) {
      const part = module.type === "servo" ? parts.actuator
        : module.type === "imu" ? parts.imu
          : module.type === "camera" ? parts.camera : parts.connector;
      if (part) object.add(clonePart(part));
      const nearestJoint = parentMount?.joint;
      mounts.set(module.id, { frame, joint: nearestJoint });
      if (nearestJoint && !parents.has(module.id)) tips.push({ mount: frame, id: nearestJoint, offset: new THREE.Vector3() });
      continue;
    }

    object.name = "joint:" + joint.id;
    const actuator = clonePart(parts.actuator, module.id);
    object.add(actuator);
    const anchor = actuatorSide(face);
    const movingName = anchor === "fixed" ? parts.rotorName : "fixed";
    const rotor = new THREE.Group();
    rotor.name = "rotor:" + joint.id;
    rotor.position.copy(parts.pivot);
    object.add(rotor);
    rotor.attach(actuator.getObjectByName(movingName)!);
    rotors.set(joint.id, rotor);
    const moving = { object: rotor, rest: rest.clone().multiply(new THREE.Matrix4().makeTranslation(rotor.position)) };
    mounts.set(module.id, { frame, moving, anchor, joint: joint.id });
    if (!parents.has(module.id)) {
      const port = anchor === "fixed" ? parts.pitchPorts.output : parts.pitchPorts.fixed;
      tips.push({ mount: moving, id: joint.id, offset: port.clone().sub(parts.pivot) });
    }
  }

  // 有明确的单个运动末端时，沿实际运动链提供末端拖拽。
  const movingTips = tips.filter(({ mount }) => {
    for (let node: THREE.Object3D | null = mount.object; node; node = node.parent) {
      if (node.name.startsWith("rotor:")) return true;
    }
    return false;
  });
  if (movingTips.length === 1) {
    const { mount, id, offset } = movingTips[0];
    const tip = new THREE.Object3D();
    tip.name = "tool-tip";
    tip.userData.jointId = id;
    tip.position.copy(offset);
    mount.object.add(tip);
  }
  placeOnFloor(body);
  return { body, rotors, moduleMaterials };
}

function buildQuadrupedBase(
  body: THREE.Group, roots: Joint[], pitch: number, halfHeight: number, gap: number, connector: () => THREE.Object3D,
) {
  const mounts = new Map<string, THREE.Vector3>();
  if (roots.length !== 4 || roots.some((joint) => joint.origin_m[1] !== roots[0].origin_m[1])) return mounts;
  // 两端的连接块横梁和中间纵梁共用接口间距。髋关节安装到最近的块中心。
  const grid = (axis: 0 | 2) => {
    const coordinates = roots.map((joint) => joint.origin_m[axis]);
    const low = Math.min(...coordinates);
    const high = Math.max(...coordinates);
    const count = Math.max(1, Math.round((high - low) / pitch));
    const center = (low + high) / 2;
    return { count, start: center - count * pitch / 2 };
  };
  const x = grid(0);
  const z = grid(2);
  const y = roots[0].origin_m[1];
  const position = (column: number, row: number, height: number) =>
    new THREE.Vector3(
      x.start + column * pitch + (column - x.count / 2) * gap,
      height,
      z.start + row * pitch + (row - z.count / 2) * gap,
    );
  const add = (column: number, row: number) => {
    const block = connector();
    block.position.copy(position(column, row, y + halfHeight));
    body.add(block);
  };
  for (let column = 0; column <= x.count; column++) {
    add(column, 0);
    add(column, z.count);
  }
  for (let row = 1; row < z.count; row++) add(Math.floor(x.count / 2), row);
  for (const joint of roots) {
    const column = Math.round((joint.origin_m[0] - x.start) / pitch);
    const row = Math.round((joint.origin_m[2] - z.start) / pitch);
    mounts.set(joint.id, position(column, row, y - gap));
  }
  return mounts;
}
