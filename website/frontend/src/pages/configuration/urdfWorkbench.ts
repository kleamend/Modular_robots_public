import { Matrix4, Quaternion, Vector3 } from "three";
import type { ModuleCatalog, ModuleKind, ModulePlacement } from "../../components/module-models/assemblyGeometry";
import { CAD_TO_WEB_ROTATION_X_RAD, stepAlignmentMatrix } from "../../components/module-models/scanTransforms";
// @ts-expect-error The standalone URDF editor shares these ES modules with the workbench.
import { importAssemblyPayload, rankDefaultRoot } from "../../../../../urdf_generator/editor/importer.js";
// @ts-expect-error The standalone URDF editor shares these ES modules with the workbench.
import { closureResidual, worldInterfaceFrame } from "../../../../../urdf_generator/editor/geometry.js";
// @ts-expect-error The standalone URDF editor shares these ES modules with the workbench.
import { canExportProject, createProject } from "../../../../../urdf_generator/editor/project.js";
// @ts-expect-error The standalone URDF editor shares these ES modules with the workbench.
import { spanningForest } from "../../../../../urdf_generator/editor/topology.js";

const moduleTypes = { connector: "connection", actuator: "servo", imu: "imu", camera: "camera" } as const;
type ModuleType = (typeof moduleTypes)[ModuleKind];
const kinds = { connection: "connector", servo: "actuator", imu: "imu", camera: "camera" } as const;
const webUp = new Matrix4().makeRotationX(CAD_TO_WEB_ROTATION_X_RAD);
const cadUp = webUp.clone().invert();
const scale = new Vector3(1, 1, 1);
export const cadModuleAssets = new URL("/urdf-generator/modules/", window.location.origin);

type Port = { T_module_interface: number[][]; allowed_mating_twists_deg?: number[]; connectable?: boolean };
type CadConfig = {
  frames: { T_module_step: number[][] };
  interfaces: Record<string, Port>;
};
type Module = { id: string; type: ModuleType; pose: number[][]; interfaces: Record<string, Port> };
type Edge = { id: string; module_a: string; face_a: string; module_b: string; face_b: string; twist_deg: number };
type CadProject = { modules: Module[]; connections: Edge[]; rootId: string | null; rootLink: string;
  workbenchVersion?: number; originalPayload?: Observation; unplacedCount?: number };
type Placement = { module_index: number; module_id?: string; type: string; T_assembly_module: number[][] };
type Component = { placements: Placement[]; contacts?: Array<{
  relation_id: string; twist_deg?: number; endpoints: Array<{ module_index: number; interface_face: string }>;
}> };
type Assembly = { components?: Component[]; unplaced_module_indices?: number[] };
type CompactConfiguration = { modules?: Array<{ orientation?: { x_axis?: number[]; y_axis?: number[]; z_axis?: number[] } }> };
type Observation = CompactConfiguration & { configuration?: CompactConfiguration & { assembly?: Assembly };
  observation?: { configuration?: { assembly?: Assembly } }; accumulated_session?: { assembly?: Assembly }; assembly?: Assembly };
export type HomeAssemblySource = { modules: Array<{
  id: number; kind: ModuleKind; position: [number, number, number]; rotation: [number, number, number, number];
  joint?: ModulePlacement["joint"];
}> };

export function readAssembly(observation: Observation | undefined) {
  return observation?.accumulated_session?.assembly ?? observation?.observation?.configuration?.assembly
    ?? observation?.configuration?.assembly ?? observation?.assembly;
}

const configs = new Map<ModuleType, Promise<CadConfig>>();
export function configFor(type: ModuleType) {
  const cached = configs.get(type);
  if (cached) return cached;
  const pending = fetch(new URL(type + "/module.json", cadModuleAssets)).then((response) => {
    if (!response.ok) throw new Error("无法读取模块 CAD 配置");
    return response.json() as Promise<CadConfig>;
  }).catch((error: unknown) => {
    configs.delete(type);
    throw error;
  });
  configs.set(type, pending);
  return pending;
}

function rows(matrix: Matrix4, translationScale = 1) {
  const e = matrix.elements;
  return [
    [e[0], e[4], e[8], e[12] * translationScale],
    [e[1], e[5], e[9], e[13] * translationScale],
    [e[2], e[6], e[10], e[14] * translationScale],
    [0, 0, 0, 1],
  ];
}

function pose(matrix: number[][]) {
  const [x, y, z, w] = matrix;
  return new Matrix4().set(x[0], x[1], x[2], x[3], y[0], y[1], y[2], y[3],
    z[0], z[1], z[2], z[3], w[0], w[1], w[2], w[3]);
}

function toMetres(interfaces: Record<string, Port>) {
  return Object.fromEntries(Object.entries(interfaces).filter(([, port]) => port.connectable !== false)
    .map(([face, port]) => [face, { ...port, T_module_interface: rows(stepAlignmentMatrix(port.T_module_interface)) }]));
}

function moduleType(value: string, id: string): ModuleType {
  const type = value.trim().toLowerCase();
  if (!Object.hasOwn(kinds, type)) throw new Error(`模块 ${id} 的类型「${value}」无法载入。`);
  return type as ModuleType;
}

function restoreComponents(assembly: Assembly | undefined, saved?: CadProject) {
  const modules = (saved?.modules ?? []).map((module) => ({ ...module, type: moduleType(module.type, module.id) }));
  const connections = [...saved?.connections ?? []];
  if (saved?.workbenchVersion) return { modules, connections };
  for (const [index, component] of (assembly?.components ?? []).entries()) {
    // 旧编辑器仅导入首组件。保留该组件已保存的编辑，补回后续组件。
    if (saved && index === 0) continue;
    const byIndex = new Map(component.placements.map((item) => [item.module_index, item]));
    const label = (item: Placement) => String(item.module_id ?? "module_" + item.module_index);
    for (const item of component.placements) {
      const id = label(item);
      if (modules.some((module) => module.id === id)) throw new Error("识别记录含重复模块编号，无法合并装配组件。");
      const transform = stepAlignmentMatrix(item.T_assembly_module);
      if (index > 0) transform.elements[12] += index * .16;
      modules.push({ id, type: moduleType(item.type, id), pose: rows(transform), interfaces: {} });
    }
    for (const [number, contact] of (component.contacts ?? []).entries()) {
      const [a, b] = contact.endpoints;
      const first = byIndex.get(a.module_index);
      const second = byIndex.get(b.module_index);
      if (!first || !second) throw new Error("识别记录的连接引用了缺失模块。");
      connections.push({ id: `capture_${index}_${number}`, module_a: label(first), face_a: a.interface_face,
        module_b: label(second), face_b: b.interface_face, twist_deg: contact.twist_deg ?? 0 });
    }
  }
  return { modules, connections };
}

function webFace(face: string, kind: ModuleKind, catalog: ModuleCatalog) {
  return catalog.modules[kind].interfaces.find((port) => port.id.toUpperCase() === face.toUpperCase())?.id ?? face;
}

export async function createWorkbench(catalog: ModuleCatalog, savedValue: unknown, sourceValue: unknown,
  home?: HomeAssemblySource) {
  let saved = savedValue as CadProject | undefined;
  const observation = (sourceValue ?? saved?.originalPayload) as Observation | undefined;
  const assembly = readAssembly(observation);
  const compactModules = observation?.configuration?.modules ?? observation?.modules;
  if (!saved && !home && !assembly?.components?.some((component) => component.placements?.length)
      && Array.isArray(compactModules) && compactModules.length && compactModules.every(({ orientation }) =>
        orientation?.x_axis && orientation.y_axis && orientation.z_axis)) {
    saved = (await importAssemblyPayload(sourceValue, configFor)).project;
  }
  const missing = assembly?.unplaced_module_indices?.length ?? saved?.unplacedCount ?? 0;
  const imported = restoreComponents(assembly, saved);
  const data = await Promise.all(Object.entries(moduleTypes).map(async ([kind, type]) => {
    const config = await configFor(type);
    const interfaces = toMetres(config.interfaces);
    const align = stepAlignmentMatrix(config.frames.T_module_step);
    // 网页网格的原点可能经居中，以双方同一连接面的中心校准坐标原点。
    const datum = catalog.modules[kind as ModuleKind].interfaces.find((face) => interfaces[face.id.toUpperCase()]);
    if (!datum) throw new Error("CAD 模块与网页模块没有共用连接面。");
    const center = interfaces[datum.id.toUpperCase()].T_module_interface;
    const rotated = new Vector3(...datum.center_m).applyMatrix4(align.clone().setPosition(0, 0, 0));
    align.setPosition(new Vector3(center[0][3], center[1][3], center[2][3]).sub(rotated));
    return [type, { align, interfaces }] as const;
  }));
  const byType = new Map(data);
  const ids = new Map(imported.modules.map((module, index) => [module.id, index + 1]));
  const display = new Map(imported.modules.map((module) => [ids.get(module.id)!, module.id]));
  function moduleId(piece: ModulePlacement) {
    const existing = display.get(piece.id);
    if (existing) return existing;
    let label = home ? String(piece.id) : "manual_" + piece.id;
    while (ids.has(label)) label = "manual_" + label;
    return label;
  }
  const startRoot = saved?.rootId ?? (imported.modules.length ? rankDefaultRoot(imported.modules, imported.connections).moduleId : null);
  const { treeEdgeIds } = spanningForest(imported.modules, imported.connections, startRoot);
  const tree = imported.connections.filter((edge) => treeEdgeIds.includes(edge.id));
  const loops = imported.connections.filter((edge) => !treeEdgeIds.includes(edge.id));
  const adjacency = new Map(imported.modules.map((module) => [module.id, [] as Edge[]]));
  for (const edge of tree) {
    adjacency.get(edge.module_a)?.push(edge);
    adjacency.get(edge.module_b)?.push(edge);
  }
  const joints = new Map<string, ModulePlacement["joint"]>();
  const visited = new Set<string>();
  for (const root of [...(startRoot ? [startRoot] : []), ...ids.keys()]) {
    if (visited.has(root) || !ids.has(root)) continue;
    visited.add(root);
    const descendants = [root];
    for (const parent of descendants) {
      for (const edge of adjacency.get(parent) ?? []) {
        const forward = edge.module_a === parent;
        const child = forward ? edge.module_b : edge.module_a;
        if (visited.has(child)) continue;
        visited.add(child);
        descendants.push(child);
        const parentKind = kinds[imported.modules[ids.get(parent)! - 1].type];
        const childKind = kinds[imported.modules[ids.get(child)! - 1].type];
        joints.set(child, { face: webFace(forward ? edge.face_b : edge.face_a, childKind, catalog),
          target: ids.get(parent) + ":" + webFace(forward ? edge.face_a : edge.face_b, parentKind, catalog) });
      }
    }
  }
  const initialPieces = saved || !home ? imported.modules.map((module): ModulePlacement => {
    const model = webUp.clone().multiply(pose(module.pose)).multiply(byType.get(module.type)!.align);
    const position = new Vector3();
    const rotation = new Quaternion();
    model.decompose(position, rotation, new Vector3());
    return { id: ids.get(module.id)!, kind: kinds[module.type], position, rotation, joint: joints.get(module.id) };
  }) : home.modules.map((module) => ({ ...module, position: new Vector3(...module.position),
    rotation: new Quaternion(...module.rotation) }));

  function cadModule(piece: ModulePlacement): Module {
    const type = moduleTypes[piece.kind];
    const { align, interfaces } = byType.get(type)!;
    const matrix = cadUp.clone().multiply(new Matrix4().compose(piece.position, piece.rotation, scale))
      .multiply(align.clone().invert());
    return { id: moduleId(piece), type, pose: rows(matrix), interfaces };
  }

  function mating(a: Module, faceA: string, b: Module, faceB: string) {
    const first = a.interfaces[faceA];
    const second = b.interfaces[faceB];
    if (!first || !second) throw new Error("连接面不属于当前 CAD 模块。");
    return closureResidual(worldInterfaceFrame(a.pose, first.T_module_interface),
      worldInterfaceFrame(b.pose, second.T_module_interface),
      first.allowed_mating_twists_deg?.filter((angle) => second.allowed_mating_twists_deg?.includes(angle) ?? true),
      { centerEpsilonMeters: .00012, angleEpsilonDegrees: .2 });
  }

  function loopEdges(modules: Module[]) {
    const byId = new Map(modules.map((module) => [module.id, module]));
    return loops.filter((edge) => {
      const a = byId.get(edge.module_a);
      const b = byId.get(edge.module_b);
      return a && b && mating(a, edge.face_a.toUpperCase(), b, edge.face_b.toUpperCase()).aligned;
    });
  }

  function project(pieces: ModulePlacement[], selectedRoot: number | undefined, preferredLink: string): CadProject {
    const modules = pieces.map(cadModule);
    const connections = pieces.flatMap((piece, index) => {
      if (!piece.joint) return [];
      const [parentId, faceA] = piece.joint.target.split(":");
      const parent = pieces.findIndex((item) => item.id === Number(parentId));
      if (parent < 0) return [];
      const face_a = faceA.toUpperCase();
      const face_b = piece.joint.face.toUpperCase();
      const a = modules[parent];
      const b = modules[index];
      return [{ id: "joint_" + piece.id, module_a: a.id, face_a, module_b: b.id, face_b,
        twist_deg: mating(a, face_a, b, face_b).nearestAllowedTwist ?? 0 }];
    }).concat(loopEdges(modules));
    const explicitRoot = pieces.find((piece) => piece.id === selectedRoot);
    const root = explicitRoot ? { moduleId: moduleId(explicitRoot), link: preferredLink }
      : modules.length ? rankDefaultRoot(modules, connections) : { moduleId: null, link: "root" };
    const rootModule = modules.find((module) => module.id === root.moduleId);
    const rootLink = rootModule?.type === "servo"
      ? root.link === "output_link" ? "output_link" : "base_link"
      : "root";
    return { ...createProject({ source: home ? "home" : "vision", modules, connections, rootId: root.moduleId }),
      rootPose: rootModule?.pose ?? null, rootLink, workbenchVersion: 1, unplacedCount: missing };
  }

  return { initialPieces, project, moduleId, missing,
    initialRoot: startRoot ? ids.get(startRoot) : undefined, initialLink: saved?.rootLink ?? "base_link",
    occupiedFaces(pieces: ModulePlacement[]) {
      const fromId = new Map(pieces.map((piece) => [moduleId(piece), piece]));
      return new Set(loopEdges(pieces.map(cadModule)).flatMap((edge) =>
        [[edge.module_a, edge.face_a], [edge.module_b, edge.face_b]].map(([id, face]) => {
          const piece = fromId.get(id)!;
          return piece.id + ":" + webFace(face, piece.kind, catalog);
        })));
    } };
}

export function makeExportPayload(project: CadProject) {
  const index = new Map(project.modules.map((module, number) => [module.id, number]));
  const { treeEdgeIds } = spanningForest(project.modules, project.connections, project.rootId);
  return {
    assembly: { linear_units: "mm", status: "candidate_assembly_connected", confirmed: false,
      components: [{ id: "editor_current_project", module_indices: [...index.values()],
        reference: { module_index: index.get(project.rootId!) },
        placements: project.modules.map((module, module_index) => ({ module_index, module_id: module.id,
          type: module.type, T_assembly_module: rows(pose(module.pose), 1000) })),
        contacts: project.connections.filter((edge) => treeEdgeIds.includes(edge.id)).map((edge) => ({
          relation_id: edge.id, twist_deg: edge.twist_deg,
          endpoints: [{ module_index: index.get(edge.module_a), interface_face: edge.face_a },
            { module_index: index.get(edge.module_b), interface_face: edge.face_b }],
        })),
      }],
    },
    component_index: 0, root_module_index: index.get(project.rootId!), root_link: project.rootLink,
    display_transform_m: rows(new Matrix4()),
  };
}

export { canExportProject };
