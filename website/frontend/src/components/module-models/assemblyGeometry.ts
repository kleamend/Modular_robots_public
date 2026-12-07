import { Box3, MathUtils, Matrix4, Quaternion, Vector3 } from "three";

export type ModuleKind = "connector" | "actuator" | "imu" | "camera";
type Vec3 = [number, number, number];

export type ModuleFace = {
  id: string;
  center_m: Vec3;
  normal: Vec3;
  up: Vec3;
};

export type ModuleCatalog = {
  allowed_rotations_deg: number[];
  modules: Record<ModuleKind, { label: string; file: string; interfaces: ModuleFace[] }>;
};

export type ModulePlacement = {
  id: number;
  kind: ModuleKind;
  position: Vector3;
  rotation: Quaternion;
  joint?: { face: string; target: string };
};

export type AssemblyFace = {
  key: string;
  piece: ModulePlacement;
  face: ModuleFace;
  center: Vector3;
  rotation: Quaternion;
  direction: Vector3;
};

export const moduleKinds: ModuleKind[] = ["connector", "actuator", "imu", "camera"];
export type ModuleBounds = ReadonlyMap<ModuleKind, Box3>;
const unitScale = new Vector3(1, 1, 1);
const vertical = new Vector3(0, 1, 0);
const floorGap = 0.006;
const slotSpacing = 0.068;

export function defaultModuleRotation(kind: ModuleKind) {
  // STEP 中执行模块的 D 面（L 块）朝下，U 面朝上，直接使用原姿态。
  // 摄像头先绕 Z 轴转 90°，让接线侧 −X 朝下，再绕竖直轴转半圈让镜头朝向首页视角。
  const rotation = new Quaternion();
  if (kind === "camera") {
    rotation.setFromAxisAngle(vertical, Math.PI)
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2));
  }
  return rotation;
}

function faceRotation(face: ModuleFace) {
  // 目录提供外法线和向上方向，补出右轴并重新正交化，形成局部接口坐标系。
  const normal = new Vector3(...face.normal).normalize();
  const up = new Vector3(...face.up);
  const right = new Vector3().crossVectors(up, normal).normalize();
  up.crossVectors(normal, right);
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(right, up, normal));
}

function findFace(catalog: ModuleCatalog, kind: ModuleKind, id: string) {
  return catalog.modules[kind].interfaces.find((face) => face.id === id)!;
}

function faceKey(moduleId: number, faceId: string) {
  return `${moduleId}:${faceId}`;
}

function placeFace(piece: ModulePlacement, face: ModuleFace): AssemblyFace {
  return {
    key: faceKey(piece.id, face.id),
    piece,
    face,
    center: new Vector3(...face.center_m).applyQuaternion(piece.rotation).add(piece.position),
    rotation: piece.rotation.clone().multiply(faceRotation(face)),
    direction: new Vector3(...face.normal).applyQuaternion(piece.rotation).normalize(),
  };
}

export function openFaces(catalog: ModuleCatalog, pieces: ModulePlacement[]) {
  const occupied = new Set<string>();
  for (const piece of pieces) {
    if (!piece.joint) continue;
    occupied.add(faceKey(piece.id, piece.joint.face));
    occupied.add(piece.joint.target);
  }
  // 标记只显示空闲面。直接按目录 ID 过滤，再计算世界坐标，可跳过所有已连接的面。
  return pieces.flatMap((piece) => catalog.modules[piece.kind].interfaces
    .filter((face) => !occupied.has(faceKey(piece.id, face.id)))
    .map((face) => placeFace(piece, face)));
}

function snapModule(
  kind: ModuleKind, face: ModuleFace, target: AssemblyFace, degrees: number, id: number,
): ModulePlacement {
  // 两个接口先绕各自的竖轴翻到面对面，再绕承接面朝外的法线转到指定档位。
  // 用模型接口的中心求平移，因此旋转时吸附点仍固定在同一位置。
  const rotation = target.rotation.clone()
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), MathUtils.degToRad(degrees)))
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI))
    .multiply(faceRotation(face).invert());
  return {
    id,
    kind,
    rotation,
    position: target.center.clone().sub(new Vector3(...face.center_m).applyQuaternion(rotation)),
    joint: { face: face.id, target: target.key },
  };
}

function jointParentId(joint: NonNullable<ModulePlacement["joint"]>) {
  return Number(joint.target.split(":")[0]);
}

function parentOf(modulesById: ReadonlyMap<number, ModulePlacement>, piece: ModulePlacement) {
  return piece.joint ? modulesById.get(jointParentId(piece.joint)) : undefined;
}

function rootOf(modulesById: ReadonlyMap<number, ModulePlacement>, piece: ModulePlacement) {
  let root = piece;
  for (let parent = parentOf(modulesById, root); parent; parent = parentOf(modulesById, root)) {
    root = parent;
  }
  return root;
}

function subtree(pieces: ModulePlacement[], rootId: number) {
  const children = new Map<number, number[]>();
  for (const piece of pieces) {
    if (!piece.joint) continue;
    const parentId = jointParentId(piece.joint);
    const list = children.get(parentId);
    if (list) list.push(piece.id);
    else children.set(parentId, [piece.id]);
  }

  const ids = [rootId];
  // 拼装时禁止同一棵树内再连边，因此这里每个后代只会出现一次。
  for (const id of ids) ids.push(...(children.get(id) ?? []));
  return new Set(ids);
}

function transform(piece: ModulePlacement, pivot: Vector3, delta: Quaternion, destination = pivot) {
  return {
    ...piece,
    position: piece.position.clone().sub(pivot).applyQuaternion(delta).add(destination),
    rotation: delta.clone().multiply(piece.rotation),
  };
}

function releaseBoundaryJoints(pieces: ModulePlacement[], ids: ReadonlySet<number>) {
  return pieces.map((piece) => piece.joint && ids.has(piece.id) !== ids.has(jointParentId(piece.joint))
    ? { ...piece, joint: undefined } : piece);
}

export function selectionCenter(pieces: ModulePlacement[], ids: ReadonlySet<number>, bounds: ModuleBounds) {
  const combined = new Box3();
  for (const piece of pieces) {
    if (!ids.has(piece.id)) continue;
    const placement = new Matrix4().compose(piece.position, piece.rotation, unitScale);
    combined.union(bounds.get(piece.kind)!.clone().applyMatrix4(placement));
  }
  return combined.getCenter(new Vector3());
}

export function moveModules(pieces: ModulePlacement[], ids: ReadonlySet<number>, delta: Vector3) {
  const moved = pieces.map((piece) => ids.has(piece.id)
    ? { ...piece, position: piece.position.clone().add(delta) } : piece);
  return releaseBoundaryJoints(moved, ids);
}

export function rotateModules(
  pieces: ModulePlacement[], ids: ReadonlySet<number>, pivot: Vector3, axis: Vector3, radians: number,
) {
  const delta = new Quaternion().setFromAxisAngle(axis, radians);
  const rotated = pieces.map((piece) => ids.has(piece.id) ? transform(piece, pivot, delta) : piece);
  return releaseBoundaryJoints(rotated, ids);
}

export function joinFaces(catalog: ModuleCatalog, pieces: ModulePlacement[], anchor: AssemblyFace, moving: AssemblyFace) {
  const modulesById = new Map(pieces.map((piece) => [piece.id, piece]));
  const anchorRoot = rootOf(modulesById, anchor.piece);
  const movingRoot = rootOf(modulesById, moving.piece);
  if (anchorRoot.id === movingRoot.id) return undefined;

  // 四个方向都能插合。取最接近移动模块原来朝向的一档，减少吸附时意外的大幅翻转。
  const choices = catalog.allowed_rotations_deg.map((angle) =>
    snapModule(moving.piece.kind, moving.face, anchor, angle, moving.piece.id));
  const snapped = choices.reduce((best, next) =>
    next.rotation.angleTo(moving.piece.rotation) < best.rotation.angleTo(moving.piece.rotation) ? next : best);
  const delta = snapped.rotation.clone().multiply(moving.piece.rotation.clone().invert());
  const movedIds = subtree(pieces, movingRoot.id);

  // 整组跟随第二个面移动。若该面在子模块上，沿原路径反转父子关系，
  // 这样新的连接仍组成一棵树，之后可从选中模块找到它的转动支点。
  const newJoints = new Map<number, ModulePlacement["joint"]>();
  let nextJoint = snapped.joint;
  let current: ModulePlacement | undefined = moving.piece;
  while (current) {
    newJoints.set(current.id, nextJoint);
    nextJoint = current.joint && {
      face: current.joint.target.split(":")[1],
      target: faceKey(current.id, current.joint.face),
    };
    current = parentOf(modulesById, current);
  }

  return {
    pieces: pieces.map((piece) => {
      if (!movedIds.has(piece.id)) return piece;
      const placed = transform(piece, moving.piece.position, delta, snapped.position);
      return newJoints.has(piece.id) ? { ...placed, joint: newJoints.get(piece.id) } : placed;
    }),
    movedIds,
    direction: anchor.direction,
  };
}

export function moduleTurnFace(catalog: ModuleCatalog, pieces: ModulePlacement[], piece: ModulePlacement) {
  // 拼装树把连接记在子模块上。选中模块连向父模块的面、承接子模块的面都要计数。
  let faceId = piece.joint?.face;
  for (const other of pieces) {
    if (!other.joint || jointParentId(other.joint) !== piece.id) continue;
    if (faceId !== undefined) return undefined;
    faceId = other.joint.target.split(":")[1];
  }
  if (faceId === undefined) return undefined;
  return placeFace(piece, findFace(catalog, piece.kind, faceId));
}

export function rotateAtFace(face: AssemblyFace, radians: number) {
  // 绕接合面的中心和法线转动，让接口中心保持在原位。
  const delta = new Quaternion().setFromAxisAngle(face.direction, radians);
  return transform(face.piece, face.center, delta);
}

function releaseChildJoints(pieces: ModulePlacement[], ids: ReadonlySet<number>) {
  // 被移除或拖走的模块，其下一级从断口成为独立构型。位置和内部连接都保留。
  // openFaces 只从现有连接计算占用情况，所以断口两边的剩余接口会自动释放。
  return pieces.map((piece) => (
    piece.joint && ids.has(jointParentId(piece.joint)) ? { ...piece, joint: undefined } : piece
  ));
}

export function removeModules(pieces: ModulePlacement[], ids: ReadonlySet<number>) {
  return releaseChildJoints(pieces.filter((piece) => !ids.has(piece.id)), ids);
}

export function moveModule(pieces: ModulePlacement[], id: number, position: Vector3) {
  const piece = pieces.find((entry) => entry.id === id);
  if (!piece) return pieces;
  return moveModules(pieces, new Set([id]), position.clone().sub(piece.position));
}

export function floorModule(bounds: ModuleBounds, pieces: ModulePlacement[], kind: ModuleKind, id: number) {
  const footprints = pieces.map((piece) => bounds.get(piece.kind)!.clone()
    .applyMatrix4(new Matrix4().compose(piece.position, piece.rotation, unitScale)));
  const ground = footprints.length ? Math.min(...footprints.map((box) => box.min.y)) : 0;
  const rotation = defaultModuleRotation(kind);
  // 用旋转后的尺寸找空位和贴地高度。摄像头接线面朝下后，原始包围盒的底面已经变了。
  const local = bounds.get(kind)!.clone()
    .applyMatrix4(new Matrix4().makeRotationFromQuaternion(rotation));
  const height = ground - local.min.y;

  // 按离中心的距离搜索网格空位。比较落在地面上的投影，留出模块之间的可点击间隔。
  for (let ring = 0; ; ring++) {
    const offsets = [0];
    for (let distance = 1; distance <= ring; distance++) offsets.push(distance, -distance);
    for (const z of offsets) {
      for (const x of offsets) {
        if (Math.max(Math.abs(x), Math.abs(z)) !== ring) continue;
        const worldX = x * slotSpacing;
        const worldZ = z * slotSpacing;
        // 空位判定只需要 XZ 平面的边界。选中空位后再生成三维位置。
        const minX = local.min.x + worldX - floorGap;
        const maxX = local.max.x + worldX + floorGap;
        const minZ = local.min.z + worldZ - floorGap;
        const maxZ = local.max.z + worldZ + floorGap;
        if (footprints.some((other) => minX < other.max.x && maxX > other.min.x
          && minZ < other.max.z && maxZ > other.min.z)) continue;
        const position = new Vector3(worldX, height, worldZ);
        return { id, kind, position, rotation } satisfies ModulePlacement;
      }
    }
  }
}

export function starterAssembly(catalog: ModuleCatalog, bounds: ModuleBounds) {
  const base = floorModule(bounds, [], "connector", 1);
  const foot = findFace(catalog, "actuator", "D");
  const arm = snapModule("actuator", foot, placeFace(base, findFace(catalog, "connector", "+y")), 0, 2);
  // 示例从两个竖放的执行模块侧向拼接开始，两块都保持 L 块朝下、U 块朝上。
  const elbow = snapModule("actuator", findFace(catalog, "actuator", "B"),
    placeFace(arm, findFace(catalog, "actuator", "F")), 0, 3);
  const sample = [base, arm, elbow];
  return [...sample, floorModule(bounds, sample, "actuator", 4)];
}
