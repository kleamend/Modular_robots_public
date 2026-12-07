import type { Models, Robot } from "../../api/client";

export type BoundAssembly = { assembly: Models["ScanAssembly"]; bindings: Record<string, number> };

type Link = { id: string; face: string; parentFace: string };
type AssemblyNode = {
  module: Models["ScanModule"];
  parent?: string;
  face?: string;
  parentFace?: string;
};

export function assemblyHierarchy(assembly: BoundAssembly["assembly"]): AssemblyNode[] {
  const modulesById = new Map(assembly.modules.map((module) => [module.id, module]));
  const edges = new Map(assembly.modules.map(({ id }) => [id, [] as Link[]]));
  // 识别只给出两个接合端点。把双向关系存下来，从基座访问后才确定谁是父模块。
  for (const { module_a, module_b, face_a, face_b } of assembly.connections) {
    edges.get(module_a)?.push({ id: module_b, face: face_b, parentFace: face_a });
    edges.get(module_b)?.push({ id: module_a, face: face_a, parentFace: face_b });
  }
  const seen = new Set<string>();
  const ordered: AssemblyNode[] = [];
  // 保留识别记录的模块顺序。分离的块从各自的第一项开始，重复连边不应生成重复关节。
  for (const root of assembly.modules) {
    if (seen.has(root.id)) continue;
    seen.add(root.id);
    const branch: AssemblyNode[] = [{ module: root }];
    for (const entry of branch) {
      ordered.push(entry);
      for (const edge of edges.get(entry.module.id) ?? []) {
        const module = modulesById.get(edge.id);
        if (!module || seen.has(edge.id)) continue;
        seen.add(edge.id);
        branch.push({ module, parent: entry.module.id, face: edge.face, parentFace: edge.parentFace });
      }
    }
  }
  return ordered;
}

// 实际模块目录中，F/U 属于输出端。若输出端接向基座，固定壳体相对它反向旋转。
export function actuatorSide(face?: string) {
  return face === "F" || face === "U" ? "output" : "fixed";
}

// 实物舵机角度增大与模块 GLB 本地 +Z 的旋转方向相反。只转换模块动画的显示轴，
// 下发角度、目标输入和 IK 仍使用接口约定的弧度。
export function moduleJointAxis(face?: string): [number, number, number] {
  return [0, 0, actuatorSide(face) === "output" ? 1 : -1];
}

export function moduleJointAxes(assembly: BoundAssembly["assembly"]) {
  const axes = new Map<string, [number, number, number]>();
  for (const { module, face } of assemblyHierarchy(assembly)) {
    if (module.type === "servo") axes.set(module.id, moduleJointAxis(face));
  }
  return axes;
}

export function boundRobot(robot: Robot, { assembly, bindings }: BoundAssembly): Robot {
  const nearestJointByModule = new Map<string, string | null>();
  const joints: Robot["joints"] = [];
  for (const { module, parent, face } of assemblyHierarchy(assembly)) {
    const parentJoint = (parent && nearestJointByModule.get(parent)) || null;
    const servoId = bindings[module.id];
    // 普通连接块和未绑定执行模块仍在装配树，后代关节沿它们继续查找最近的可控祖先。
    if (module.type !== "servo" || servoId === undefined) {
      nearestJointByModule.set(module.id, parentJoint);
      continue;
    }
    nearestJointByModule.set(module.id, module.id);
    joints.push({
      id: module.id, module_id: module.id, servo_id: servoId, role: "actuator", parent_id: parentJoint,
      origin_m: [0, 0, 0], origin_rpy_rad: [0, 0, 0], axis: moduleJointAxis(face),
      length_m: 0, lower_rad: -Math.PI / 2, upper_rad: Math.PI / 2, velocity_limit_rad_s: Math.PI / 6,
    });
  }
  return { ...robot, origin: "device", joints };
}
