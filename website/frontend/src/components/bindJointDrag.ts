import * as THREE from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Robot } from "../api/client";

import { createEndpointIK } from "./endpointIK";

export type EndpointGoal = { point: THREE.Vector3; error: number };

export type JointPose = {
  positions: Record<string, number>;
  endpoint?: EndpointGoal;
};

export type JointDragOptions = {
  enabled: boolean;
  mode: "follow" | "target";
  goal?: EndpointGoal;
  select: (jointId: string) => void;
  angleAt: (jointId: string) => number;
  preview: (pose: JointPose | null) => void;
  commit: (pose: JointPose) => void;
  cancel: () => void;
  canDragJoint?: (jointId: string) => boolean;
};

type ActiveDrag = {
  pointerId: number;
  mode: JointDragOptions["mode"];
  poseAt: (point: THREE.Vector2) => JointPose | null;
};

const RADIANS_PER_PIXEL = THREE.MathUtils.degToRad(0.6);
const DRAG_THRESHOLD_PX = 4;
const JOINT_PREFIX = "joint:";

function pointerPosition(event: PointerEvent) {
  return new THREE.Vector2(event.clientX, event.clientY);
}

function rotationDirection(
  rotor: THREE.Group,
  joint: Robot["joints"][number],
  camera: THREE.Camera,
  bounds: DOMRect,
  hitPoint?: THREE.Vector3,
) {
  const pivot = rotor.getWorldPosition(new THREE.Vector3());
  const axis = new THREE.Vector3(...joint.axis).transformDirection(rotor.matrixWorld);
  const anchor = hitPoint ?? rotor.localToWorld(new THREE.Vector3(0, 0.03, 0));
  const offset = anchor.clone().sub(pivot);

  // 把接触点沿关节轴转一点，比较旋转前后的屏幕位置，得到增加角度时鼠标该往哪边走。
  const screen = (point: THREE.Vector3) => {
    const projected = point.project(camera);
    return new THREE.Vector2(projected.x * bounds.width, -projected.y * bounds.height);
  };
  const turned = offset.applyAxisAngle(axis, 0.12).add(pivot);
  const direction = screen(turned).sub(screen(anchor.clone()));
  if (direction.lengthSq() >= 1) return direction.normalize();

  // 指针靠近转轴或视角太侧时，接触点的投影位移很小，改用屏幕上更清楚的切线方向。
  const tangent = axis.cross(camera.getWorldDirection(new THREE.Vector3())).normalize();
  const fallback = screen(pivot.clone().addScaledVector(tangent, 0.05)).sub(screen(pivot));
  return fallback.lengthSq() >= 1 ? fallback.normalize() : new THREE.Vector2(1, 0);
}

export function bindJointDrag(
  host: HTMLDivElement,
  canvas: HTMLCanvasElement,
  body: THREE.Group,
  rotors: Map<string, THREE.Group>,
  joints: Robot["joints"],
  camera: THREE.Camera,
  controls: OrbitControls,
  options: () => JointDragOptions | undefined,
  toolTip: THREE.Object3D | undefined,
) {
  const listeners = new AbortController();
  const ray = new THREE.Raycaster();
  const definitions = new Map(joints.map((joint) => [joint.id, joint]));
  let active: ActiveDrag | null = null;

  function aimRay(point: THREE.Vector2, bounds: DOMRect) {
    ray.setFromCamera(new THREE.Vector2(
      (2 * (point.x - bounds.left)) / bounds.width - 1,
      1 - (2 * (point.y - bounds.top)) / bounds.height,
    ), camera);
  }

  function endpointPose(start: THREE.Vector2, bounds: DOMRect, settings: JointDragOptions) {
    if (!toolTip) return;
    const ik = createEndpointIK(toolTip, joints, settings.angleAt);
    // 从镜头发射的射线与经过当前末端的平面相交。保留按下时的偏移，手柄不会突然跳向指针。
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
      camera.getWorldDirection(new THREE.Vector3()), ik.origin,
    );
    aimRay(start, bounds);
    const firstHit = ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (!firstHit) return;
    const offset = ik.origin.clone().sub(firstHit);
    let moved = false;

    return (point: THREE.Vector2): JointPose | null => {
      moved ||= point.distanceTo(start) >= DRAG_THRESHOLD_PX;
      if (!moved) return null;
      aimRay(point, bounds);
      const hit = ray.ray.intersectPlane(plane, new THREE.Vector3());
      if (!hit) return null;
      const goal = hit.add(offset);
      const { positions, error } = ik.solve(goal);
      return { positions, endpoint: { point: goal, error } };
    };
  }

  function dragTarget(element: HTMLElement, origin: THREE.Vector2, bounds: DOMRect) {
    if (element !== canvas) {
      // 屏幕标签直接标记所属关节。仅末端手柄触发位置求解，末级关节标签仍可单独旋转。
      const { endEffector, jointId } = element.dataset;
      return { endEffector, jointId: jointId ?? endEffector, hitPoint: undefined };
    }

    // 取射线最先遇到的部件，从网格向上找到可拖节点，避免拖到后方被遮挡的关节。
    aimRay(origin, bounds);
    const hit = ray.intersectObject(body, true)[0];
    let part: THREE.Object3D | null | undefined = hit?.object;
    while (part && !part.userData.endEffector && !part.name.startsWith(JOINT_PREFIX)) part = part.parent;
    const endEffector: string | undefined = part?.userData.endEffector;
    return { endEffector, jointId: endEffector ?? part?.name.slice(JOINT_PREFIX.length), hitPoint: hit?.point };
  }

  const start = (event: PointerEvent) => {
    const settings = options();
    if (!settings?.enabled || active || !event.isPrimary || event.button !== 0) return;

    const bounds = canvas.getBoundingClientRect();
    const origin = pointerPosition(event);
    const { endEffector, jointId, hitPoint } = dragTarget(event.target as HTMLElement, origin, bounds);
    const joint = jointId === undefined ? undefined : definitions.get(jointId);
    if (!joint || settings.canDragJoint?.(joint.id) === false) return;
    const rotor = rotors.get(joint.id);
    if (!rotor) return;

    const poseAt = endEffector
      ? endpointPose(origin, bounds, settings)
      : jointPose(origin, rotationDirection(rotor, joint, camera, bounds, hitPoint), joint, settings.angleAt(joint.id));
    if (!poseAt) return;

    // 在事件抵达 OrbitControls 前接管拖拽。拖画布空白时仍由它处理相机旋转。
    event.stopPropagation();
    event.preventDefault();
    settings.select(joint.id);
    active = { pointerId: event.pointerId, mode: settings.mode, poseAt };
    controls.enabled = false;
    host.dataset.draggingJoint = joint.id;
    host.setPointerCapture(event.pointerId);
  };

  function jointPose(
    start: THREE.Vector2,
    direction: THREE.Vector2,
    joint: Robot["joints"][number],
    initial: number,
  ) {
    let moved = false;
    return (point: THREE.Vector2): JointPose | null => {
      const pixels = point.clone().sub(start).dot(direction);
      moved ||= Math.abs(pixels) >= DRAG_THRESHOLD_PX;
      if (!moved) return null;
      const angle = THREE.MathUtils.clamp(
        initial + pixels * RADIANS_PER_PIXEL, joint.lower_rad, joint.upper_rad,
      );
      return { positions: { [joint.id]: angle } };
    };
  }

  const finish = (pose: JointPose | null) => {
    if (!active) return;
    const { pointerId, mode } = active;
    active = null;
    controls.enabled = true;
    delete host.dataset.draggingJoint;
    if (host.hasPointerCapture(pointerId)) host.releasePointerCapture(pointerId);
    const settings = options();
    settings?.preview(null);
    // 拖动开始时记住模式。释放指针前若改成另一模式或权限收回，这次手势只会取消。
    if (pose && settings?.enabled && settings.mode === mode) settings.commit(pose);
    else settings?.cancel();
  };

  const { signal } = listeners;
  host.addEventListener("pointerdown", start, { capture: true, signal });
  host.addEventListener("pointermove", (event) => {
    if (active?.pointerId === event.pointerId) {
      options()?.preview(active.poseAt(pointerPosition(event)));
    }
  }, { signal });
  host.addEventListener("pointerup", (event) => {
    if (active?.pointerId === event.pointerId) {
      finish(active.poseAt(pointerPosition(event)));
    }
  }, { signal });
  const cancelPointer = (event: PointerEvent) => {
    if (active?.pointerId === event.pointerId) finish(null);
  };
  host.addEventListener("pointercancel", cancelPointer, { signal });
  host.addEventListener("lostpointercapture", cancelPointer, { signal });
  const arrowSteps: Record<string, [number, number]> = {
    ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12],
  };
  host.addEventListener("keydown", (event) => {
    const settings = options();
    const handle = event.target as HTMLElement;
    const step = arrowSteps[event.key];
    if (active || !settings?.enabled || !handle.dataset.endEffector || !step ||
        settings.canDragJoint?.(handle.dataset.endEffector) === false) return;
    event.preventDefault();
    if (event.repeat) return;
    const rect = handle.getBoundingClientRect();
    const start = new THREE.Vector2(rect.x + rect.width / 2, rect.y + rect.height / 2);
    const poseAt = endpointPose(start, canvas.getBoundingClientRect(), settings);
    const pose = poseAt?.(start.clone().add(new THREE.Vector2(...step)));
    if (pose) {
      settings.select(handle.dataset.endEffector);
      settings.commit(pose);
    }
  }, { signal });

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") finish(null);
  }, { signal });
  window.addEventListener("blur", () => finish(null), { signal });

  return {
    cancel: () => finish(null),
    dispose() {
      listeners.abort();
      finish(null);
    },
  };
}
