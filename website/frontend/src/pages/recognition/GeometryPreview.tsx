import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { CAD_TO_WEB_ROTATION_X_RAD, METERS_PER_MM } from "../../components/module-models/scanTransforms";
import { loadUrdfPreview, type UrdfPreviewJoint } from "./urdfPreviewModel";

type ColoredModuleFile = { url: string; kind: string; id: string; color?: number };
const emptyModuleFiles: ColoredModuleFile[] = [];
const moduleColors: Record<string, number> = {
  connection: 0xe8a0a8,
  servo: 0x26272b,
  imu: 0x83afc8,
  camera: 0x83afc8,
};

export default function GeometryPreview({ url, format, moduleFiles = emptyModuleFiles }: {
  url: string;
  format: "STEP" | "URDF";
  moduleFiles?: ColoredModuleFile[];
}) {
  const host = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState(`正在载入 ${format} 预览`);
  const [joints, setJoints] = useState<UrdfPreviewJoint[]>([]);
  const [jointValues, setJointValues] = useState<Record<string, number>>({});
  const moduleFileKey = JSON.stringify(moduleFiles.map(({ url: fileUrl, kind, id }) => [fileUrl, kind, id]));
  useEffect(() => {
    const container = host.current;
    const canvas = surface.current;
    if (!container || !canvas) return;
    let renderer: THREE.WebGLRenderer;
    setStatus(`正在载入 ${format} 预览`);
    setJoints([]);
    setJointValues({});
    try {
      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    } catch {
      setStatus(`浏览器无法初始化三维预览。可下载 ${format} 查看。`);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 1, .5, 9000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    const material = new THREE.MeshStandardMaterial({ color: 0xc2b6ed, roughness: .65 });
    const materials = new Set<THREE.Material>([material]);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8980ab, 2));
    const key = new THREE.DirectionalLight(0xffffff, 2.5);
    key.position.set(6, 8, 5);
    scene.add(key);
    const controller = new AbortController();
    const loader = new STLLoader();
    const geometries = new Set<THREE.BufferGeometry>();
    const requests = new Map<string, Promise<THREE.BufferGeometry>>();
    function loadGeometry(source: string) {
      const existing = requests.get(source);
      if (existing) return existing;
      const loading = fetch(source, { signal: controller.signal }).then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const buffer = await response.arrayBuffer();
        controller.signal.throwIfAborted();
        const geometry = loader.parse(buffer);
        geometries.add(geometry);
        return geometry;
      });
      requests.set(source, loading);
      return loading;
    }
    let frame = 0;
    const resize = new ResizeObserver(() => {
      const width = Math.max(container.clientWidth, 1);
      const height = Math.max(container.clientHeight, 1);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    });
    resize.observe(container);
    const moduleModels = moduleFiles.length > 0 ? Promise.all(moduleFiles.map(async (item) => {
      const geometry = await loadGeometry(item.url);
      const modelMaterial = new THREE.MeshStandardMaterial({
        color: item.color ?? moduleColors[item.kind] ?? 0x83afc8,
        roughness: .68,
        metalness: item.kind === "servo" ? .12 : 0,
      });
      materials.add(modelMaterial);
      const mesh = new THREE.Mesh(geometry, modelMaterial);
      mesh.name = item.id;
      return mesh;
    })).then((models) => {
      const group = new THREE.Group();
      group.add(...models);
      return group;
    }) : undefined;
    const model = moduleModels
      ? moduleModels.then((root) => ({ root, joints: [] as UrdfPreviewJoint[] }))
      : format === "URDF"
        ? loadUrdfPreview(url, material, loadGeometry, controller.signal, (item) => materials.add(item))
        : loadGeometry(url).then((geometry) => ({ root: new THREE.Mesh(geometry, material), joints: [] as UrdfPreviewJoint[] }));
    void model.then((loadedModel) => {
      if (controller.signal.aborted) return;
      const loaded = loadedModel.root;
      // 与 STEP 共用毫米比例和 Y 向上的相机，URDF 文件与其 STL 保持米制单位。
      const preview = new THREE.Group();
      preview.add(loaded);
      preview.rotation.x = CAD_TO_WEB_ROTATION_X_RAD;
      if (format === "URDF") preview.scale.setScalar(1 / METERS_PER_MM);
      const bounds = new THREE.Box3().setFromObject(preview);
      const size = bounds.getSize(new THREE.Vector3()).length();
      if (!Number.isFinite(size) || size <= 0) throw new Error("Invalid scene bounds");
      preview.position.sub(bounds.getCenter(new THREE.Vector3()));
      const aspect = Math.max(camera.aspect, .05);
      const distance = Math.max(20, size * 2.1 / Math.min(1, aspect));
      camera.position.set(1, .75, 1.25).normalize().multiplyScalar(distance);
      camera.near = Math.max(.05, size / 1000);
      camera.far = distance * 12;
      camera.updateProjectionMatrix();
      controls.minDistance = distance * .16;
      controls.maxDistance = distance * 6;
      scene.add(preview);
      setJoints(loadedModel.joints);
      setJointValues(Object.fromEntries(loadedModel.joints.map((joint) => [joint.key, joint.value])));
      setStatus("");
      function render() {
        controls.update();
        renderer.render(scene, camera);
        frame = requestAnimationFrame(render);
      }
      render();
    }).catch(() => {
      if (!controller.signal.aborted) setStatus(`${format} 预览读取失败。可下载 ${format} 查看。`);
    });
    return () => {
      controller.abort();
      cancelAnimationFrame(frame);
      resize.disconnect();
      controls.dispose();
      for (const geometry of geometries) geometry.dispose();
      for (const item of materials) item.dispose();
      renderer.dispose();
    };
  }, [url, format, moduleFileKey]);

  function displayValue(joint: UrdfPreviewJoint, value: number) {
    return joint.type === "prismatic" ? value * 1000 : value * 180 / Math.PI;
  }

  function setDisplayedValue(joint: UrdfPreviewJoint, value: number) {
    const internalValue = joint.type === "prismatic" ? value / 1000 : value * Math.PI / 180;
    joint.setValue(internalValue);
    setJointValues((previous) => ({ ...previous, [joint.key]: internalValue }));
  }

  const degreesOfFreedom = joints.length;
  return (
    <div className={`vision-geometry-preview${format === "URDF" ? " vision-geometry-preview--urdf" : ""}`}>
      <div className="vision-geometry-stage" ref={host} aria-label={`${format} 三维预览，可拖动旋转和滚轮缩放`}>
        <canvas ref={surface} aria-hidden="true" />
        {status && <div className="vision-placeholder" role="status">{status}</div>}
      </div>
      {format === "URDF" && (
        <aside className="vision-urdf-joints" aria-label="URDF 关节自由度预览">
          <div className="vision-urdf-joints-heading">
            <strong>关节自由度</strong>
            <span>{degreesOfFreedom} 个可动关节</span>
          </div>
          {joints.length === 0 ? status ? null : <p className="vision-urdf-joints-empty">此 URDF 没有可动关节。</p> : (
            <div className="vision-urdf-joint-list">
              {joints.map((joint) => {
                const value = jointValues[joint.key] ?? joint.value;
                const angle = joint.type !== "prismatic";
                const min = angle ? joint.lower * 180 / Math.PI : joint.lower * 1000;
                const max = angle ? joint.upper * 180 / Math.PI : joint.upper * 1000;
                const shown = displayValue(joint, value);
                const unit = angle ? "°" : "mm";
                return (
                  <div className="vision-urdf-joint-control" key={joint.key}>
                    <div className="vision-urdf-joint-label">
                      <label htmlFor={`joint-${joint.key}`}>{joint.name}</label>
                      <output htmlFor={`joint-${joint.key}`}>{shown.toFixed(1)}{unit}</output>
                    </div>
                    <input
                      id={`joint-${joint.key}`}
                      type="range"
                      min={min}
                      max={max}
                      step={angle ? 1 : 0.5}
                      value={shown}
                      disabled={min === max}
                      aria-label={`${joint.name} ${angle ? "关节角度" : "直线位移"}`}
                      onChange={(event) => setDisplayedValue(joint, Number(event.target.value))}
                    />
                    <small>
                      {joint.type === "continuous" ? "连续旋转" : joint.type === "revolute" ? "旋转关节" : "移动关节"}
                      {` · 轴 ${joint.axis.map((coordinate) => coordinate.toFixed(2)).join(", ")}`}
                    </small>
                  </div>
                );
              })}
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
