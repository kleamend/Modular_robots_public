import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { AssemblyFace, ModuleKind, ModulePlacement } from "./assemblyGeometry";
import { boxCorners, drawModuleThumbnails, moduleViewDirection, type ModuleLibrary } from "./moduleLibrary";

const matSize = 0.66;
const GRID_OFFSET_M = 0.0005;
const SHADOW_OFFSET_M = 0.001;
const DRAG_THRESHOLD_PX = 6;
const DROP_THRESHOLD_M = 0.001;
const canvasHelp = "点击模块本体选中，拖动选中的模块可移动，拖动空白处可旋转视角";

export type AssemblyMotion =
  | { type: "snap"; ids: ReadonlySet<number>; direction: THREE.Vector3 }
  | { type: "turn"; ids: ReadonlySet<number>; axis: THREE.Vector3; pivot: THREE.Vector3; radians: number }
  | { type: "move" };

type AssemblyOverlays = {
  markers: Map<string, HTMLButtonElement>;
  rotationHandles: HTMLDivElement;
  thumbnails: ReadonlyMap<ModuleKind, HTMLCanvasElement>;
};

type AssemblyEvents = {
  select: (ids: number[]) => void;
  move: (ids: number[], delta: THREE.Vector3) => void;
};

type ModuleDrag = {
  ids: number[];
  members: Array<{ model: THREE.Object3D; origin: THREE.Vector3 }>;
  center: THREE.Vector3;
  plane: THREE.Plane;
  anchor: THREE.Vector3;
  floorY: number;
  maxX: number;
  maxZ: number;
  group: boolean;
};

type ScreenPoint = { x: number; y: number };

function movedPastDragThreshold(start: ScreenPoint, event: PointerEvent) {
  return Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRAG_THRESHOLD_PX;
}

export function createAssemblyScene(
  host: HTMLDivElement, library: ModuleLibrary, { markers, rotationHandles, thumbnails }: AssemblyOverlays,
  { select: onSelect, move: onMove }: AssemblyEvents,
) {
  const scene = new THREE.Scene();
  const stage = new THREE.Group();
  scene.add(stage);
  const camera = new THREE.PerspectiveCamera(34, 1, 0.002, 8);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", canvasHelp);
  const rectangle = document.createElement("div");
  rectangle.className = "assembly-selection-rectangle";
  rectangle.hidden = true;
  host.append(canvas, rectangle);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = true;
  controls.minDistance = 0.065;
  controls.maxDistance = 1.15;
  controls.maxPolarAngle = Math.PI * 0.94;

  const grid = new THREE.GridHelper(matSize, 33, 0x9a8cdb, 0xc8c4ef);
  grid.material.transparent = true;
  grid.material.opacity = 0.45;
  grid.position.y = -GRID_OFFSET_M;
  scene.add(grid);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(matSize, matSize),
    new THREE.ShadowMaterial({ color: 0x635597, opacity: 0.21 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -SHADOW_OFFSET_M;
  floor.receiveShadow = true;
  scene.add(floor);
  const ambient = new THREE.HemisphereLight(0xf4efff, 0x9f92c2, 2.1);
  const key = new THREE.DirectionalLight(0xfff4e9, 2.5);
  key.position.set(-0.16, 0.32, 0.18);
  key.castShadow = true;
  key.shadow.camera.left = key.shadow.camera.bottom = -0.23;
  key.shadow.camera.right = key.shadow.camera.top = 0.23;
  key.shadow.camera.near = 0.03;
  key.shadow.camera.far = 0.8;
  key.shadow.normalBias = 0.0006;
  key.shadow.mapSize.set(1024, 1024);
  scene.add(ambient, key);

  const instances = new Map<number, THREE.Object3D>();
  const ray = new THREE.Raycaster();
  const selectionBoxes = new Map<number, THREE.BoxHelper>();
  let visibleFaces: AssemblyFace[] = [];
  let turnFace: AssemblyFace | undefined;
  let boxMode = false;
  let connectionsVisible = true;
  let framed = false;
  let frame = 0;
  let movingIds: ReadonlySet<number> | undefined;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const projected = new THREE.Vector3();

  let pointerDown: { id: number; x: number; y: number; dragged: boolean; drag?: ModuleDrag } | undefined;

  function setPointerRay(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      (event.clientX - rect.left) / rect.width * 2 - 1,
      1 - (event.clientY - rect.top) / rect.height * 2,
    );
    ray.far = Infinity;
    ray.setFromCamera(pointer, camera);
  }

  function pickModule(event: PointerEvent) {
    setPointerRay(event);
    const hit = ray.intersectObjects(stage.children, true)[0];
    let model = hit?.object as THREE.Object3D | null | undefined;
    while (model && model.userData.pieceId === undefined) model = model.parent;
    return model ? { id: model.userData.pieceId as number, model, point: hit.point } : undefined;
  }

  function startModuleDrag(event: PointerEvent) {
    if (!boxMode && selectionBoxes.size !== 1) return;
    const hit = pickModule(event);
    if (!hit || !selectionBoxes.has(hit.id) || movingIds?.has(hit.id)) return;
    const ids = boxMode ? Array.from(selectionBoxes.keys()) : [hit.id];
    const members = ids.flatMap((id) => {
      const model = instances.get(id);
      return model ? [{ model, origin: model.position.clone() }] : [];
    });
    if (members.length !== ids.length) return;
    const selectionBounds = new THREE.Box3();
    for (const { model } of members) selectionBounds.expandByObject(model);
    const center = selectionBounds.getCenter(new THREE.Vector3());
    const { point } = hit;
    const origin = hit.model.position.clone();
    const bounds = new THREE.Box3().setFromObject(hit.model);
    // 渲染时把网格和阴影略微下移。拖动仍贴到装配的实际最低平面。
    const floorY = origin.y + grid.position.y + GRID_OFFSET_M - bounds.min.y;
    const planeY = boxMode ? point.y : point.y + floorY - origin.y;
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -planeY);
    const anchor = ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (anchor) return {
      ids,
      members,
      center,
      plane,
      anchor,
      floorY,
      maxX: Math.max(matSize / 2, Math.abs(selectionBounds.min.x), Math.abs(selectionBounds.max.x)),
      maxZ: Math.max(matSize / 2, Math.abs(selectionBounds.min.z), Math.abs(selectionBounds.max.z)),
      group: boxMode,
    } satisfies ModuleDrag;
  }

  function moveDraggedModule(drag: ModuleDrag, event: PointerEvent) {
    setPointerRay(event);
    const point = ray.ray.intersectPlane(drag.plane, new THREE.Vector3());
    if (!point) return;
    const { model, origin } = drag.members[0];
    const clamp = THREE.MathUtils.clamp;
    // 视角贴近平面时，射线交点可能很远。把可拖范围限制在拼装垫内。
    const maxX = Math.max(matSize / 2, Math.abs(origin.x));
    const maxZ = Math.max(matSize / 2, Math.abs(origin.z));
    model.position.set(
      clamp(origin.x + point.x - drag.anchor.x, -maxX, maxX),
      drag.floorY,
      clamp(origin.z + point.z - drag.anchor.z, -maxZ, maxZ),
    );
  }

  function moveDraggedGroup(drag: ModuleDrag, event: PointerEvent) {
    setPointerRay(event);
    const point = ray.ray.intersectPlane(drag.plane, new THREE.Vector3());
    if (!point) return;
    const clamp = THREE.MathUtils.clamp;
    const x = clamp(drag.center.x + point.x - drag.anchor.x, -drag.maxX, drag.maxX);
    const z = clamp(drag.center.z + point.z - drag.anchor.z, -drag.maxZ, drag.maxZ);
    const delta = new THREE.Vector3(x - drag.center.x, 0, z - drag.center.z);
    for (const member of drag.members) member.model.position.copy(member.origin).add(delta);
  }

  function focusFromPointer() {
    canvas.dataset.pointerFocus = "true";
    canvas.focus({ preventScroll: true });
  }

  function clearPointerFocus() {
    delete canvas.dataset.pointerFocus;
  }

  function selectFromPointer(ids: number[]) {
    if (ids.length) focusFromPointer();
    else if (document.activeElement === canvas) canvas.blur();
    onSelect(ids);
  }

  function startPress(event: PointerEvent) {
    if (!event.isPrimary) {
      if (!boxMode) cancelPress();
      return;
    }
    if (event.button !== 0) return;
    const drag = startModuleDrag(event);
    pointerDown = { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false, drag };
    // 空白画布保留拖动事件，取消浏览器默认的点击聚焦。
    event.preventDefault();
    if (drag) {
      focusFromPointer();
      controls.enabled = false;
    }
    // 指针离开画布后仍接收拖动和松开事件，框的范围则始终限制在画布内。
    if (boxMode || drag) canvas.setPointerCapture(event.pointerId);
  }

  function cancelPress() {
    const drag = pointerDown?.drag;
    pointerDown = undefined;
    rectangle.hidden = true;
    if (!drag) return;
    delete canvas.dataset.dragging;
    controls.enabled = !boxMode;
    for (const member of drag.members) member.model.position.copy(member.origin);
    draw();
  }

  function selectionArea(start: ScreenPoint, event: PointerEvent, rect: DOMRect) {
    const clamp = THREE.MathUtils.clamp;
    // 浏览器给出页面视口坐标，减去画布左上角，转成与选框样式一致的画布像素坐标。
    const point = (x: number, y: number) => new THREE.Vector2(
      clamp(x - rect.left, 0, rect.width), clamp(y - rect.top, 0, rect.height),
    );
    return new THREE.Box2().setFromPoints([point(start.x, start.y), point(event.clientX, event.clientY)]);
  }

  function movePress(event: PointerEvent) {
    if (pointerDown?.id !== event.pointerId) return;
    // 保留拖动状态，避免拖了一圈回到原点时又被当成点击。
    pointerDown.dragged ||= movedPastDragThreshold(pointerDown, event);
    if (!pointerDown.dragged) return;
    if (pointerDown.drag) {
      if (pointerDown.drag.group) moveDraggedGroup(pointerDown.drag, event);
      else moveDraggedModule(pointerDown.drag, event);
      canvas.dataset.dragging = "true";
      draw();
      return;
    }
    if (!boxMode) return;
    const { min, max } = selectionArea(pointerDown, event, canvas.getBoundingClientRect());
    rectangle.style.left = min.x + "px";
    rectangle.style.top = min.y + "px";
    rectangle.style.width = (max.x - min.x) + "px";
    rectangle.style.height = (max.y - min.y) + "px";
    rectangle.hidden = false;
  }

  function projectModel(model: THREE.Object3D, width: number, height: number) {
    const projection = new THREE.Box2();
    // 将三维包围盒的角点投影到画布，用于判断模块的屏幕范围。
    for (const point of boxCorners(new THREE.Box3().setFromObject(model))) {
      point.project(camera);
      if (point.z < -1 || point.z > 1) continue;
      projection.expandByPoint(new THREE.Vector2((point.x + 1) * width / 2, (1 - point.y) * height / 2));
    }
    return projection;
  }

  function modulesInArea(area: THREE.Box2, rect: DOMRect) {
    const ids: number[] = [];
    for (const [id, model] of instances) {
      if (area.intersectsBox(projectModel(model, rect.width, rect.height))) ids.push(id);
    }
    return ids;
  }

  function endPress(event: PointerEvent) {
    const start = pointerDown;
    if (start?.id !== event.pointerId) return;
    const rect = canvas.getBoundingClientRect();
    const dragged = start.dragged || movedPastDragThreshold(start, event);
    if (start.drag && dragged) {
      const drag = start.drag;
      if (drag.group) moveDraggedGroup(drag, event);
      else moveDraggedModule(drag, event);
      const delta = drag.members[0].model.position.clone().sub(drag.members[0].origin);
      cancelPress();
      // 回到原来的平面位置按取消处理，避免小幅误触导致已拼接的模块分离。
      if (Math.hypot(delta.x, delta.z) > DROP_THRESHOLD_M) {
        onMove(drag.ids, delta);
      }
      return;
    }
    cancelPress();
    if (dragged) {
      if (boxMode) selectFromPointer(modulesInArea(selectionArea(start, event, rect), rect));
      return;
    }
    const hit = pickModule(event);
    selectFromPointer(hit ? [hit.id] : []);
  }

  function cancelPointer(event: PointerEvent) {
    if (pointerDown?.id === event.pointerId) cancelPress();
  }
  // 先于 OrbitControls 决定本次拖动是移动模块还是转视角。
  canvas.addEventListener("pointerdown", startPress, true);
  canvas.addEventListener("pointerup", endPress);
  canvas.addEventListener("pointermove", movePress);
  canvas.addEventListener("pointercancel", cancelPointer);
  canvas.addEventListener("lostpointercapture", cancelPointer);
  canvas.addEventListener("blur", clearPointerFocus);

  function placeRotationHandles() {
    const model = turnFace && instances.get(turnFace.piece.id);
    if (!turnFace || !model || boxMode || canvas.dataset.dragging) {
      rotationHandles.hidden = true;
      return;
    }
    const { clientWidth: width, clientHeight: height } = host;
    const view = new THREE.Box2(new THREE.Vector2(0, 0), new THREE.Vector2(width, height));
    const { min, max } = projectModel(model, width, height).intersect(view);
    rotationHandles.hidden = min.x > max.x || min.y > max.y;
    if (rotationHandles.hidden) return;
    // 宽屏把按钮放在模块两侧。边缘或窄屏留不出两侧空间时，把两个按钮并排放到同一侧。
    const button = rotationHandles.querySelector("button")!;
    const halfWidth = button.offsetWidth / 2;
    const halfHeight = button.offsetHeight / 2;
    const gap = 8;
    const top = 46 + halfHeight;
    const bottom = height - halfHeight - 12;
    const clamp = THREE.MathUtils.clamp;
    let left = min.x - halfWidth - gap;
    let right = max.x + halfWidth + gap;
    let y = (min.y + max.y) / 2;
    if (left < halfWidth + gap || right > width - halfWidth - gap) {
      const side = halfWidth * 2 + gap * 1.5;
      const center = clamp((min.x + max.x) / 2, side, width - side);
      left = center - halfWidth - gap / 2;
      right = center + halfWidth + gap / 2;
      y = min.y - halfHeight - gap >= top ? min.y - halfHeight - gap : max.y + halfHeight + gap;
    }
    rotationHandles.style.setProperty("--turn-left", left + "px");
    rotationHandles.style.setProperty("--turn-right", right + "px");
    rotationHandles.style.setProperty("--turn-y", clamp(y, top, bottom) + "px");
  }

  function draw() {
    // 接口按钮仍是网页按钮。每次相机变化后，把接口的三维坐标投到按钮所在的画布平面。
    camera.updateMatrixWorld();
    stage.updateMatrixWorld(true);
    for (const [id, outline] of selectionBoxes) {
      const model = instances.get(id);
      outline.visible = Boolean(model);
      if (model) outline.setFromObject(model);
    }
    placeRotationHandles();
    const draggingIds = pointerDown?.dragged && pointerDown.drag ? new Set(pointerDown.drag.ids) : undefined;
    for (const face of visibleFaces) {
      const element = markers.get(face.key);
      if (!element) continue;
      const point = face.center.clone().addScaledVector(face.direction, 0.004);
      const towardCamera = camera.position.clone().sub(point);
      const distance = towardCamera.length();
      projected.copy(point).project(camera);
      const visible = connectionsVisible && !draggingIds?.has(face.piece.id) && !movingIds?.has(face.piece.id)
        && projected.z < 1 && Math.abs(projected.x) < 0.97 && Math.abs(projected.y) < 0.96
        && face.direction.dot(towardCamera.normalize()) > 0.14;
      if (visible) {
        ray.set(camera.position, towardCamera.negate());
        ray.far = distance - 0.001;
      }
      // 用模型本体挡住背面和被相邻模块遮住的按钮，避免用户点到看不见的接口。
      element.hidden = !visible || ray.intersectObjects(stage.children, true).length > 0;
      element.style.left = (projected.x * 50 + 50) + "%";
      element.style.top = (50 - projected.y * 50) + "%";
    }
    renderer.render(scene, camera);
  }

  function resizeCanvas() {
    camera.aspect = host.clientWidth / Math.max(1, host.clientHeight);
    camera.updateProjectionMatrix();
    renderer.setSize(host.clientWidth, host.clientHeight);
    draw();
  }

  drawModuleThumbnails(renderer, library, thumbnails, ambient, key);
  const resize = new ResizeObserver(resizeCanvas);
  resize.observe(host);
  resizeCanvas();
  controls.addEventListener("change", draw);

  function fit(keepDirection = false) {
    // 各零件的外框分别计算能减少折臂构型周围的无效留白。
    const boxes = stage.children.map((model) => new THREE.Box3().setFromObject(model));
    const bounds = boxes.reduce((result, box) => result.union(box), new THREE.Box3());
    const center = bounds.isEmpty() ? new THREE.Vector3(0, 0.042, 0) : bounds.getCenter(new THREE.Vector3());
    const direction = keepDirection ? camera.position.clone().sub(controls.target).normalize() : moduleViewDirection;
    const right = new THREE.Vector3().crossVectors(camera.up, direction).normalize();
    const up = new THREE.Vector3().crossVectors(direction, right);
    const halfHeight = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 0.91;
    const halfWidth = halfHeight * Math.max(0.1, camera.aspect);
    // 用视锥计算构型需要的距离，窄屏和拼装后变宽的构型都能完整放入视图。
    let distance = 0.15;
    if (!bounds.isEmpty()) {
      for (const point of boxes.flatMap(boxCorners)) {
        const offset = point.sub(center);
        const depth = offset.dot(direction);
        distance = Math.max(distance, depth + Math.abs(offset.dot(right)) / halfWidth,
          depth + Math.abs(offset.dot(up)) / halfHeight);
      }
    }
    framed = true;
    controls.target.copy(center);
    camera.position.copy(center).addScaledVector(direction, distance);
    controls.update();
    draw();
  }

  function sync(pieces: ModulePlacement[], faces: AssemblyFace[], motion?: AssemblyMotion) {
    if (pointerDown?.drag) cancelPress();
    cancelAnimationFrame(frame);
    movingIds = undefined;
    const ids = new Set(pieces.map((piece) => piece.id));
    for (const [id, instance] of instances) {
      if (ids.has(id)) continue;
      stage.remove(instance);
      instances.delete(id);
    }
    for (const piece of pieces) {
      let model = instances.get(piece.id);
      if (!model) {
        model = library.models.get(piece.kind)!.clone(true);
        model.userData.pieceId = piece.id;
        instances.set(piece.id, model);
        stage.add(model);
      }
      model.position.copy(piece.position);
      model.quaternion.copy(piece.rotation);
    }
    const bounds = new THREE.Box3().setFromObject(stage);
    const ground = bounds.isEmpty() ? 0 : bounds.min.y;
    grid.position.y = ground - GRID_OFFSET_M;
    floor.position.y = ground - SHADOW_OFFSET_M;
    visibleFaces = faces;
    // 松手后保留拖动时的视角，让模块留在用户刚选定的屏幕位置。
    if (framed && motion?.type !== "move" && !bounds.isEmpty() && boxCorners(bounds).some((point) => {
      point.project(camera);
      return Math.abs(point.x) > 0.94 || Math.abs(point.y) > 0.94;
    })) fit(true);
    else draw();
    if (!motion || motion.type === "move" || reducedMotion.matches) return;
    const command = motion;
    const started = performance.now();
    const duration = command.type === "turn" ? 330 : 230;
    const rotation = new THREE.Quaternion();
    movingIds = command.ids;
    // 动画只更新本次选中的实例。下一份装配快照会先取消当前动画，再建立自己的移动列表。
    const movingPieces = pieces.filter((piece) => command.ids.has(piece.id));
    // 用最终姿态倒推每一帧。吸附沿接合面法线移入，旋转沿实际拼装轴走过完整的 90°。
    // 模块在运动时暂时隐藏它的接口按钮，避免误点还没到位的面。
    function animate(now: number) {
      const progress = Math.min(1, (now - started) / duration);
      const remaining = (1 - progress) ** 3;
      if (command.type === "turn") rotation.setFromAxisAngle(command.axis, -command.radians * remaining);
      for (const piece of movingPieces) {
        const model = instances.get(piece.id)!;
        model.position.copy(piece.position);
        if (command.type === "snap") model.position.addScaledVector(command.direction, 0.016 * remaining);
        else {
          model.position.sub(command.pivot).applyQuaternion(rotation).add(command.pivot);
          model.quaternion.copy(piece.rotation).premultiply(rotation);
        }
      }
      if (progress === 1) movingIds = undefined;
      draw();
      if (progress < 1) frame = requestAnimationFrame(animate);
    }
    animate(started);
  }

  function select(ids: number[], rotationFace?: AssemblyFace) {
    if (pointerDown?.drag && (ids.length !== pointerDown.drag.ids.length
      || ids.some((id) => !pointerDown!.drag!.ids.includes(id)))) cancelPress();
    turnFace = rotationFace;
    const selected = new Set(ids);
    for (const [id, outline] of selectionBoxes) {
      if (selected.has(id)) continue;
      scene.remove(outline);
      outline.dispose();
      selectionBoxes.delete(id);
    }
    for (const id of selected) {
      const model = instances.get(id);
      if (!model || selectionBoxes.has(id)) continue;
      const outline = new THREE.BoxHelper(model, 0x7651f3);
      outline.material.transparent = true;
      outline.material.opacity = 0.72;
      selectionBoxes.set(id, outline);
      scene.add(outline);
    }
    canvas.setAttribute("aria-label", boxMode
      ? selected.size ? "拖动选中模块整体移动" : "拖动框选模块"
      : canvasHelp);
    draw();
  }

  function setBoxMode(enabled: boolean) {
    cancelPress();
    boxMode = enabled;
    // 普通拖动由视角控制器处理，框选期间固定视角，让拖出的矩形对应当前画面。
    controls.enabled = !enabled;
    canvas.setAttribute("aria-label", enabled
      ? selectionBoxes.size ? "拖动选中模块整体移动" : "拖动框选模块"
      : canvasHelp);
    placeRotationHandles();
  }

  function setConnectionsVisible(visible: boolean) {
    connectionsVisible = visible;
    draw();
  }

  function turnRadians(axis: THREE.Vector3, pivot: THREE.Vector3, clockwise: boolean) {
    // 当相机移到转轴另一侧，同一个三维转动的视觉方向会反过来。以当前观察位置给旋转定号。
    const facing = camera.position.clone().sub(pivot).dot(axis) >= 0 ? 1 : -1;
    return (clockwise ? -1 : 1) * facing * Math.PI / 2;
  }

  return { fit, sync, select, setBoxMode, setConnectionsVisible, turnRadians, dispose() {
    cancelAnimationFrame(frame);
    canvas.removeEventListener("pointerdown", startPress, true);
    canvas.removeEventListener("pointerup", endPress);
    canvas.removeEventListener("pointermove", movePress);
    canvas.removeEventListener("pointercancel", cancelPointer);
    canvas.removeEventListener("lostpointercapture", cancelPointer);
    canvas.removeEventListener("blur", clearPointerFocus);
    resize.disconnect();
    controls.removeEventListener("change", draw);
    controls.dispose();
    // 实例复用模块库的网格。这里释放场景自身创建的资源，模块库由页面卸载逻辑统一释放。
    for (const outline of selectionBoxes.values()) outline.dispose();
    grid.dispose();
    floor.geometry.dispose();
    floor.material.dispose();
    key.shadow.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
    rectangle.remove();
  } };
}
