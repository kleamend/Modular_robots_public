import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Models } from "../../api/client";
import { disposeModels, loadModuleLibrary, type ModuleLibrary } from "../../components/module-models/moduleLibrary";
import { CAD_TO_WEB_ROTATION_X_RAD, METERS_PER_MM, scanPoseMatrix, stepAlignmentMatrix } from "../../components/module-models/scanTransforms";
import { visionModuleLabel } from "../../components/robotPresentation";

type Assembly = Models["ScanAssembly"];

export default function RecognizedAssembly({ assembly, exploded = false, selected, onSelect }: {
  assembly: Assembly;
  exploded?: boolean;
  selected?: string;
  onSelect?: (id: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const labelLayer = useRef<HTMLDivElement>(null);
  const selection = useRef(selected);
  const choose = useRef(onSelect);
  const [message, setMessage] = useState("");
  const key = JSON.stringify(assembly.modules);
  selection.current = selected;
  choose.current = onSelect;

  useEffect(() => {
    const surface = canvas.current;
    const labelsHost = labelLayer.current;
    if (!surface) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas: surface, antialias: true, alpha: true });
    } catch {
      setMessage("三维预览不可用，请查看模块和连接列表。");
      return;
    }
    setMessage("正在载入实拍构型");
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    const scene = new THREE.Scene();
    const group = new THREE.Group();
    group.rotation.x = CAD_TO_WEB_ROTATION_X_RAD;
    scene.add(group, new THREE.HemisphereLight(0xfff9ff, 0x8f85ad, 2.2));
    const light = new THREE.DirectionalLight(0xffffff, 2.5);
    light.position.set(2, 4, 3);
    scene.add(light);
    const camera = new THREE.PerspectiveCamera(34, 1, .001, 8);
    const controls = new OrbitControls(camera, surface);
    controls.enableDamping = true;
    const highlight = new THREE.BoxHelper(new THREE.Object3D(), 0x7148d3);
    highlight.visible = false;
    scene.add(highlight);
    const objects = new Map<string, THREE.Object3D>();
    const labels: { element: HTMLSpanElement; pose: THREE.Object3D }[] = [];
    let highlighted: string | undefined;
    let library: ModuleLibrary | undefined;
    let active = true;
    let frame = 0;
    const resize = new ResizeObserver(() => {
      const width = Math.max(surface.clientWidth, 1);
      const height = Math.max(surface.clientHeight, 1);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    });
    resize.observe(surface);

    const ray = new THREE.Raycaster();
    const press = new THREE.Vector2();
    function pointerDown(event: PointerEvent) {
      press.set(event.clientX, event.clientY);
    }
    function pointerUp(event: PointerEvent) {
      if (!choose.current || event.button !== 0 || !surface || press.distanceTo(new THREE.Vector2(event.clientX, event.clientY)) > 6) return;
      const box = surface.getBoundingClientRect();
      const point = new THREE.Vector2(2 * (event.clientX - box.left) / box.width - 1,
        1 - 2 * (event.clientY - box.top) / box.height);
      ray.setFromCamera(point, camera);
      const first = ray.intersectObjects(group.children, true)[0]?.object;
      for (let object: THREE.Object3D | null = first ?? null; object; object = object.parent) {
        if (object.userData.servoId) { choose.current(object.userData.servoId as string); return; }
      }
    }
    surface.addEventListener("pointerdown", pointerDown);
    surface.addEventListener("pointerup", pointerUp);

    async function renderAssembly() {
      const modules: Assembly["modules"] = JSON.parse(key);
      const loaded = await loadModuleLibrary(undefined, ["actuator", "connector", "imu", "camera"]);
      if (!active) {
        for (const model of loaded.models.values()) disposeModels(model);
        return;
      }
      library = loaded;
      const center = new THREE.Vector3();
      const centers = modules.map((module) => new THREE.Vector3(...module.position_mm).multiplyScalar(METERS_PER_MM));
      for (const position of centers) center.add(position);
      center.divideScalar(Math.max(centers.length, 1));
      for (const [index, module] of modules.entries()) {
        const pose = new THREE.Group();
        pose.quaternion.setFromRotationMatrix(scanPoseMatrix(module.rotation));
        // 拆解只扩大模块中心到构型中心的距离，模块自身的朝向和局部对齐与原构型一致。
        pose.position.copy(centers[index]).sub(center).multiplyScalar(exploded ? 2.25 : 1);
        const kind = module.type === "servo" ? "actuator"
          : module.type === "imu" ? "imu"
            : module.type === "camera" ? "camera" : "connector";
        const visual = loaded.models.get(kind)!.clone(true);
        // 只有执行模块的 GLB 仍以 STEP 原点导出；其余模块的根节点已包含对齐，不能重复应用。
        if (module.type === "servo") visual.applyMatrix4(stepAlignmentMatrix(module.step_to_module));
        pose.add(visual);
        if (module.type === "servo") {
          pose.userData.servoId = module.id;
          objects.set(module.id, pose);
        }
        group.add(pose);
        if (exploded && labelsHost) {
          const element = document.createElement("span");
          element.textContent = visionModuleLabel(module.id);
          labelsHost.appendChild(element);
          labels.push({ element, pose });
        }
      }
      const bounds = new THREE.Box3().setFromObject(group);
      const distance = Math.max(.18, bounds.getSize(new THREE.Vector3()).length() * 1.65);
      bounds.getCenter(controls.target);
      const direction = new THREE.Vector3(1, .7, 1.3);
      if (exploded) {
        const span = centers.map((position) => position.clone().sub(center))
          .reduce((longest, offset) => offset.lengthSq() > longest.lengthSq() ? offset : longest, new THREE.Vector3());
        span.applyQuaternion(group.quaternion).normalize();
        direction.addScaledVector(span, -.88 * direction.dot(span));
      }
      camera.position.copy(direction.normalize().multiplyScalar(distance).add(controls.target));
      controls.minDistance = distance * .4;
      controls.maxDistance = distance * 4;
      setMessage("");
      const projected = new THREE.Vector3();
      function draw() {
        const current = selection.current;
        if (highlighted !== current) {
          highlighted = current;
          const target = current ? objects.get(current) : undefined;
          highlight.visible = Boolean(target);
          if (target) highlight.setFromObject(target);
        }
        controls.update();
        renderer.render(scene, camera);
        for (const { element, pose } of labels) {
          pose.getWorldPosition(projected);
          projected.y += .025;
          projected.project(camera);
          element.hidden = Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1 || Math.abs(projected.z) > 1;
          element.style.left = (1 + projected.x) * 50 + "%";
          element.style.top = (1 - projected.y) * 50 + "%";
        }
        frame = requestAnimationFrame(draw);
      }
      draw();
    }
    void renderAssembly().catch(() => {
      if (active) setMessage("无法载入实拍构型的模型，请查看模块和连接列表。");
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      resize.disconnect();
      surface.removeEventListener("pointerdown", pointerDown);
      surface.removeEventListener("pointerup", pointerUp);
      for (const { element } of labels) element.remove();
      controls.dispose();
      highlight.dispose();
      if (library) for (const model of library.models.values()) disposeModels(model);
      renderer.dispose();
    };
  }, [key, exploded]);

  return (
    <div className="recognized-assembly-canvas">
      <canvas ref={canvas} aria-label={exploded ? "已保存构型的三维拆解图" : "已识别构型，可旋转并点选舵机模块"} />
      {exploded && <div className="recognized-assembly-labels" aria-hidden="true" ref={labelLayer} />}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
