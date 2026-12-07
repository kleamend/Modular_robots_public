import { Group, Mesh, Vector3, type BufferGeometry, type Material } from "three";

type MotionType = "revolute" | "continuous" | "prismatic";

export type UrdfPreviewJoint = {
  key: string;
  name: string;
  type: MotionType;
  axis: [number, number, number];
  lower: number;
  upper: number;
  value: number;
  setValue: (value: number) => void;
};

export type UrdfPreviewModel = {
  root: Group;
  joints: UrdfPreviewJoint[];
};

function triplet(element: Element, attribute: string, fallback: [number, number, number]): [number, number, number] {
  const value = element.getAttribute(attribute);
  if (value === null) return fallback;
  const numbers = value.trim().split(/\s+/).map(Number);
  if (numbers.length !== 3 || !numbers.every(Number.isFinite)) throw new Error("Invalid URDF vector");
  return [numbers[0], numbers[1], numbers[2]];
}

function applyOrigin(object: Group | Mesh, origin: Element | null) {
  if (!origin) return;
  object.position.set(...triplet(origin, "xyz", [0, 0, 0]));
  const [roll, pitch, yaw] = triplet(origin, "rpy", [0, 0, 0]);
  // URDF 的固定轴 roll、pitch、yaw 对应 Rz · Ry · Rx。
  object.rotation.set(roll, pitch, yaw, "ZYX");
}

function elements(parent: Element, tag: string) {
  return Array.from(parent.children).filter((element) => element.tagName === tag);
}

function jointLimits(element: Element, type: MotionType): [number, number] {
  if (type === "continuous") return [-Math.PI, Math.PI];
  const limit = elements(element, "limit")[0];
  const fallback = type === "prismatic" ? [-0.1, 0.1] : [-Math.PI, Math.PI];
  const lower = limit?.getAttribute("lower");
  const upper = limit?.getAttribute("upper");
  const values = [lower === null || lower === undefined ? fallback[0] : Number(lower),
    upper === null || upper === undefined ? fallback[1] : Number(upper)];
  if (!values.every(Number.isFinite) || values[0] > values[1]) throw new Error("Invalid URDF joint limits");
  return [values[0], values[1]];
}

export async function loadUrdfPreview(
  url: string,
  material: Material,
  loadGeometry: (url: string) => Promise<BufferGeometry>,
  signal: AbortSignal,
  trackMaterial: (material: Material) => void = () => {},
): Promise<UrdfPreviewModel> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const robot = new DOMParser().parseFromString(await response.text(), "application/xml").documentElement;
  if (robot.tagName !== "robot") throw new Error("Invalid URDF document");

  const linkElements = elements(robot, "link");
  const links = new Map<string, Group>();
  for (const element of linkElements) {
    const name = element.getAttribute("name");
    if (!name || links.has(name)) throw new Error("Invalid URDF link name");
    links.set(name, new Group());
  }

  const joints: UrdfPreviewJoint[] = [];
  const children = new Set<Group>();
  const jointElements = elements(robot, "joint");
  for (const [index, joint] of jointElements.entries()) {
    const type = joint.getAttribute("type") ?? "fixed";
    const parent = links.get(elements(joint, "parent")[0]?.getAttribute("link") ?? "");
    const child = links.get(elements(joint, "child")[0]?.getAttribute("link") ?? "");
    if (!parent || !child || parent === child || children.has(child)) throw new Error("Invalid URDF joint");

    const frame = new Group();
    applyOrigin(frame, elements(joint, "origin")[0] ?? null);
    const motion = new Group();
    frame.add(motion);
    motion.add(child);
    parent.add(frame);
    children.add(child);

    if (type !== "revolute" && type !== "continuous" && type !== "prismatic") continue;
    const axisElement = elements(joint, "axis")[0];
    const axisValues = axisElement ? triplet(axisElement, "xyz", [1, 0, 0]) : [1, 0, 0];
    const axis = new Vector3(...axisValues);
    if (axis.lengthSq() < 1e-12) throw new Error("Invalid URDF joint axis");
    axis.normalize();
    const [lower, upper] = jointLimits(joint, type);
    const value = Math.max(lower, Math.min(upper, 0));
    const jointName = joint.getAttribute("name") || `joint_${index + 1}`;
    const setValue = (next: number) => {
      const clamped = Math.max(lower, Math.min(upper, next));
      if (type === "prismatic") motion.position.copy(axis).multiplyScalar(clamped);
      else motion.quaternion.setFromAxisAngle(axis, clamped);
    };
    setValue(value);
    joints.push({ key: `${jointName}:${index}`, name: jointName, type, axis: [axis.x, axis.y, axis.z], lower, upper, value, setValue });
  }

  const roots = [...links.values()].filter((link) => !children.has(link));
  if (roots.length !== 1) throw new Error(`Invalid URDF root count: ${roots.length}`);
  const root = roots[0];
  const linkGroups = new Set(links.values());
  const reachableLinks = new Set<Group>();
  root.traverse((object) => {
    if (linkGroups.has(object as Group)) reachableLinks.add(object as Group);
  });
  if (reachableLinks.size !== links.size) throw new Error("Disconnected URDF tree");

  const visuals = linkElements.flatMap((link) => elements(link, "visual").map(async (visual) => {
    const mesh = visual.querySelector("geometry > mesh");
    const file = mesh?.getAttribute("filename");
    if (!mesh || !file || !/^meshes\/[A-Za-z0-9_]+\.stl$/i.test(file)) throw new Error("Unsupported URDF mesh");
    const scale = triplet(mesh, "scale", [1, 1, 1]);
    const modelUrl = new URL(url, window.location.origin);
    const geometry = await loadGeometry(new URL(file, modelUrl).href);
    const style = visual.querySelector("material color");
    const renderedMaterial = style ? material.clone() : material;
    if (style) {
      const values = (style.getAttribute("rgba") ?? "").trim().split(/\s+/).map(Number);
      if (values.length === 4 && values.every(Number.isFinite)) {
        const color = renderedMaterial as Material & { color?: { setRGB: (r: number, g: number, b: number) => void }; opacity?: number; transparent?: boolean };
        color.color?.setRGB(values[0], values[1], values[2]);
        if (color.opacity !== undefined) color.opacity = values[3];
        if (color.transparent !== undefined) color.transparent = values[3] < 1;
      }
      trackMaterial(renderedMaterial);
    }
    const rendered = new Mesh(geometry, renderedMaterial);
    rendered.scale.set(...scale);
    applyOrigin(rendered, elements(visual, "origin")[0] ?? null);
    links.get(link.getAttribute("name") ?? "")?.add(rendered);
  }));
  if (!visuals.length) throw new Error("URDF has no visual geometry");
  await Promise.all(visuals);
  return { root, joints };
}
