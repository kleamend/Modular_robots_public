import * as THREE from "three";
import {
  defaultModuleRotation, moduleKinds, type ModuleCatalog, type ModuleFace, type ModuleKind,
} from "./assemblyGeometry";

export const moduleViewDirection = new THREE.Vector3(1.02, 0.58, 1.4).normalize();

// Arbitrary display dimensions for the public demo, in scene units.
const side = 0.07;
const half = side / 2;
const faces: ModuleFace[] = [
  { id: "+x", center_m: [half, 0, 0], normal: [1, 0, 0], up: [0, 1, 0] },
  { id: "-x", center_m: [-half, 0, 0], normal: [-1, 0, 0], up: [0, 1, 0] },
  { id: "+y", center_m: [0, half, 0], normal: [0, 1, 0], up: [0, 0, 1] },
  { id: "-y", center_m: [0, -half, 0], normal: [0, -1, 0], up: [0, 0, 1] },
  { id: "+z", center_m: [0, 0, half], normal: [0, 0, 1], up: [0, 1, 0] },
  { id: "-z", center_m: [0, 0, -half], normal: [0, 0, -1], up: [0, 1, 0] },
];
const catalog: ModuleCatalog = {
  allowed_rotations_deg: [0, 90, 180, 270],
  modules: {
    connector: { label: "连接块", file: "", interfaces: faces },
    actuator: { label: "执行模块", file: "", interfaces: faces.map((face, index) => ({
      ...face, id: ["R", "L", "U", "D", "F", "B"][index],
    })) },
    imu: { label: "IMU 模块", file: "", interfaces: faces },
    camera: { label: "摄像头模块", file: "", interfaces: faces },
  },
};
const colors: Record<ModuleKind, number> = {
  connector: 0xe8a0a8, actuator: 0x30343f, imu: 0x6da8c9, camera: 0x8e86bc,
};

export async function loadModuleCatalog(): Promise<ModuleCatalog> {
  return catalog;
}

function cube(height: number, color: number) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(side, height, side),
    new THREE.MeshStandardMaterial({ color, roughness: 0.65 }));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function demoModule(kind: ModuleKind) {
  const group = new THREE.Group();
  if (kind === "actuator") {
    const fixed = cube(half, colors.actuator);
    fixed.name = "fixed";
    fixed.position.y = -half / 2;
    const output = new THREE.Group();
    output.name = "output";
    const cover = cube(half, 0xf5f3f0);
    cover.position.y = half / 2;
    output.add(cover);
    group.add(fixed, output);
  } else {
    group.add(cube(side, colors[kind]));
    if (kind === "camera") {
      const lens = new THREE.Mesh(new THREE.CylinderGeometry(side / 5, side / 5, side / 8, 24),
        new THREE.MeshStandardMaterial({ color: 0x202633 }));
      lens.rotation.x = Math.PI / 2;
      lens.position.z = -half;
      group.add(lens);
    }
  }
  return group;
}

export async function loadModuleLibrary(modules = catalog, kinds: readonly ModuleKind[] = moduleKinds) {
  const models = new Map(kinds.map((kind) => [kind, demoModule(kind)]));
  const bounds = new Map([...models].map(([kind, model]) => [kind, new THREE.Box3().setFromObject(model)]));
  return { catalog: modules, models, bounds };
}

export type ModuleLibrary = Awaited<ReturnType<typeof loadModuleLibrary>>;

export function disposeModels(root: THREE.Object3D) {
  // 深克隆的模型通常共用网格和材质。每个资源只释放一次，并在最后一个使用方退出后调用。
  const geometry = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    geometry.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
  });
  for (const item of geometry) item.dispose();
  for (const item of materials) item.dispose();
}

export function boxCorners({ min, max }: THREE.Box3) {
  return [min.x, max.x].flatMap((x) => [min.y, max.y].flatMap((y) =>
    [min.z, max.z].map((z) => new THREE.Vector3(x, y, z))));
}

export function drawModuleThumbnails(
  renderer: THREE.WebGLRenderer,
  library: ModuleLibrary,
  thumbnails: ReadonlyMap<ModuleKind, HTMLCanvasElement>,
  ambient: THREE.HemisphereLight,
  key: THREE.DirectionalLight,
) {
  const preview = new THREE.Scene();
  const previewLight = key.clone();
  previewLight.castShadow = false;
  preview.add(ambient.clone(), previewLight);
  const view = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 1);
  const right = new THREE.Vector3().crossVectors(view.up, moduleViewDirection).normalize();
  const up = new THREE.Vector3().crossVectors(moduleViewDirection, right);
  for (const [kind, thumbnail] of thumbnails) {
    const source = library.models.get(kind);
    const output = thumbnail.getContext("2d");
    if (!source || !output) continue;
    // 临时视口只改变副本的姿态，完成后移除副本，材质和网格仍由模型库管理。
    const model = source.clone(true);
    model.quaternion.copy(defaultModuleRotation(kind));
    const bounds = new THREE.Box3().setFromObject(model);
    const center = bounds.getCenter(new THREE.Vector3());
    const aspect = thumbnail.width / thumbnail.height;
    // 同样的观察方向，按各自投影尺寸缩放，让缩略图保留一致的留白。
    const height = 1.19 * Math.max(...boxCorners(bounds).map((point) => {
      const offset = point.sub(center);
      return Math.max(Math.abs(offset.dot(up)), Math.abs(offset.dot(right)) / aspect);
    }));
    view.left = -height * aspect;
    view.right = height * aspect;
    view.top = height;
    view.bottom = -height;
    view.position.copy(center).addScaledVector(moduleViewDirection, 0.25);
    view.lookAt(center);
    view.updateProjectionMatrix();
    preview.add(model);
    renderer.setSize(thumbnail.width, thumbnail.height, false);
    renderer.render(preview, view);
    output.clearRect(0, 0, thumbnail.width, thumbnail.height);
    output.drawImage(renderer.domElement, 0, 0, thumbnail.width, thumbnail.height);
    preview.remove(model);
  }
}
