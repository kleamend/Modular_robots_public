import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { createRobotGeometry } from "./robotGeometry";
import { bindJointDrag, type JointDragOptions } from "./bindJointDrag";
import { moduleJointAxes } from "./module-models/boundAssembly";
import { ENDPOINT_TOLERANCE } from "./endpointIK";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { Models, Robot, Telemetry } from "../api/client";
import { applyCameraCalibration } from "./cameraProjection";
import "./robot-scene.css";

type Props = {
  robot: Robot;
  telemetry: Pick<Telemetry, "joints">;
  calibration?: Models["CameraCalibration"];
  highlight?: string[];
  target?: boolean;
  previewPositions?: Record<string, number>;
  showTarget?: boolean;
  showJointLabels?: boolean;
  jointLabelOffset?: number;
  jointDrag?: JointDragOptions;
  appearance?: "modules";
  assembly?: Models["ScanAssembly"];
  exploded?: boolean;
};

type GeometryFactory = typeof createRobotGeometry;
type ModelLoad = {
  build?: GeometryFactory;
  failed?: boolean;
};
const moduleSelectionTint = new THREE.Color(0x6652ff);

export default function RobotScene(props: Props) {
  const { appearance, exploded, assembly } = props;
  // 实际模块模型按实物方向旋转。URDF 的关节轴在确认构型后可能来自另一套坐标约定，
  // 显示时统一换成模块 GLB 的本地轴，避免实机逆时针而网页顺时针。
  const robot = useMemo(() => {
    if (appearance !== "modules" || !assembly) return props.robot;
    const axes = moduleJointAxes(assembly);
    if (!axes.size) return props.robot;
    return {
      ...props.robot,
      joints: props.robot.joints.map((joint) => {
        const axis = axes.get(joint.module_id);
        return axis ? { ...joint, axis } : joint;
      }),
    };
  }, [appearance, assembly, props.robot]);
  // 快照可能重新创建内容相同的对象。以构型内容识别场景，遥测刷新时继续使用已有模型。
  // 切换会话时重建对应场景，快速切回也不会复用已释放的源模型。
  const modelKey = useMemo(
    () => appearance === "modules" ? JSON.stringify([Boolean(exploded), assembly ?? null]) : "",
    [appearance, exploded, assembly],
  );
  if (appearance !== "modules") return <RobotSceneCanvas {...props} robot={robot} />;
  return <ModuleRobotScene key={modelKey} modelKey={modelKey} {...props} robot={robot} />;
}

function ModuleRobotScene({ modelKey, ...props }: Props & { modelKey: string }) {
  const [load, setLoad] = useState<ModelLoad>();
  useEffect(() => {
    const [showExploded, loadedAssembly] = JSON.parse(modelKey) as [boolean, Models["ScanAssembly"] | null];
    let active = true;
    let dispose: (() => void) | undefined;
    void import("./module-models/moduleRobotGeometry").then(({ loadModuleRobotGeometry }) =>
      loadModuleRobotGeometry(showExploded, loadedAssembly ?? undefined),
    ).then((assets) => {
      if (!active) {
        assets.dispose();
        return;
      }
      dispose = assets.dispose;
      setLoad({ build: assets.build });
    }).catch(() => {
      if (active) setLoad({ failed: true });
    });
    return () => {
      active = false;
      dispose?.();
    };
  }, [modelKey]);
  if (load?.build) return <RobotSceneCanvas {...props} createGeometry={load.build} />;
  return (
    <div className="robot-scene">
      <div className="empty" role="status">
        {load?.failed
          ? props.exploded ? "无法加载实际模块模型，请参考下方的模块连接顺序。" : "无法加载实际模块模型，可在关节列表查看数据。"
          : "正在加载实际模块模型"}
      </div>
    </div>
  );
}

function RobotSceneCanvas({
  robot,
  telemetry,
  calibration,
  highlight,
  target = false,
  previewPositions,
  showTarget = false,
  showJointLabels = false,
  jointLabelOffset = 0,
  jointDrag,
  appearance,
  exploded = false,
  createGeometry = createRobotGeometry,
}: Props & { createGeometry?: GeometryFactory }) {
  const container = useRef<HTMLDivElement>(null);
  const rotations = useRef(new Map<string, THREE.Group>());
  const ghostRotations = useRef(new Map<string, THREE.Group>());
  const materials = useRef<ReturnType<GeometryFactory>["moduleMaterials"]>(new Map());
  const ghost = useRef<THREE.Group | null>(null);
  const labels = useRef(new Map<string, HTMLElement>());
  const [failed, setFailed] = useState(false);
  const interactive = jointDrag !== undefined;
  // 后端会重复推送内容相同的标定，按参数变化重建，避免相机叠加层随遥测闪烁。
  const projectionKey = calibration ? JSON.stringify(calibration) : "";
  const dragOptions = useRef(jointDrag);
  const dragBinding = useRef<ReturnType<typeof bindJointDrag> | null>(null);

  // 遥测会频繁刷新。让指针事件读取最新权限和回调，原有相机和场景可以继续使用。
  useLayoutEffect(() => {
    const previousMode = dragOptions.current?.mode;
    dragOptions.current = jointDrag;
    if (!jointDrag?.enabled || previousMode !== jointDrag.mode)
      dragBinding.current?.cancel();
  }, [jointDrag]);

  // 场景只在构型或标签设置变化时重建，遥测更新由下方 Effect 处理。
  useEffect(() => {
    if (!container.current) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setFailed(true);
      return;
    }
    setFailed(false);
    const host = container.current;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(33, 1, 0.001, 20);
    camera.position.set(0.75, 0.58, 1.04);
    const controls = calibration
      ? undefined
      : new OrbitControls(camera, renderer.domElement);
    if (controls) {
      controls.target.set(0, robot.profile === "arm" ? 0.32 : 0.16, 0);
      controls.enableDamping = true;
      controls.minDistance = 0.35;
      controls.maxDistance = 2.5;
    } else if (calibration) {
      applyCameraCalibration(camera, calibration);
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = !calibration;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    host.appendChild(renderer.domElement);
    const environment = new RoomEnvironment();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const environmentMap = pmrem.fromScene(environment, 0.04);
    scene.environment = environmentMap.texture;
    scene.environmentIntensity = 0.7;
    environment.dispose();
    pmrem.dispose();
    scene.add(new THREE.HemisphereLight(0xe8e8ff, 0x8a8294, 1.3));
    const key = new THREE.DirectionalLight(0xffffff, 2.5);
    key.position.set(0.8, 1.5, 0.9);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -0.8;
    key.shadow.camera.right = 0.8;
    key.shadow.camera.top = 0.8;
    key.shadow.camera.bottom = -0.8;
    key.shadow.camera.near = 0.1;
    key.shadow.camera.far = 4;
    key.shadow.bias = -0.0002;
    scene.add(key);
    // 相机叠加只绘制机械模型。地面和网格只属于可旋转的独立场景。
    if (!calibration) {
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(3, 3),
        new THREE.ShadowMaterial({ color: 0x6e628a, opacity: 0.16 }),
      );
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = -0.002;
      floor.receiveShadow = true;
      scene.add(floor);
      const grid = new THREE.GridHelper(2, 40, 0xb5acda, 0xd5cdeb);
      grid.position.y = -0.001;
      (grid.material as THREE.Material).transparent = true;
      (grid.material as THREE.Material).opacity = 0.65;
      scene.add(grid);
    }
    const { body, rotors, moduleMaterials } = createGeometry(robot);
    scene.add(body);
    if (controls && appearance === "modules") {
      const bounds = new THREE.Box3().setFromObject(body);
      const distance = Math.max(0.28, bounds.getSize(new THREE.Vector3()).length() * 2);
      bounds.getCenter(controls.target);
      camera.position.normalize().multiplyScalar(distance).add(controls.target);
      controls.minDistance = distance * 0.4;
    }

    // 目标姿态和反馈姿态共用网格几何，各自保存关节旋转。
    const targetBody = body.clone(true);
    const ghostMaterial = new THREE.MeshBasicMaterial({
      color: 0xff8519,
      wireframe: true,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });
    const targetRotors = new Map<string, THREE.Group>();
    targetBody.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.material = ghostMaterial;
        object.castShadow = false;
      }
      if (object instanceof THREE.Group && object.name.startsWith("rotor:"))
        targetRotors.set(object.name.slice(6), object);
    });
    targetBody.visible = false;
    scene.add(targetBody);
    ghost.current = targetBody;
    rotations.current = rotors;
    ghostRotations.current = targetRotors;
    materials.current = moduleMaterials;
    if (showJointLabels)
      for (const joint of robot.joints) {
        const label = document.createElement(interactive ? "button" : "span");
        label.className = "robot-joint-label";
        if (label instanceof HTMLButtonElement) {
          label.type = "button";
          label.dataset.jointId = joint.id;
          label.title = `拖动调节 ${joint.id}`;
          label.addEventListener("click", () =>
            dragOptions.current?.select(joint.id),
          );
        }
        label.textContent = exploded ? joint.module_id : joint.id;
        host.appendChild(label);
        labels.current.set(joint.id, label);
      }
    const toolTip = interactive ? body.getObjectByName("tool-tip") : undefined;
    const toolHandle = document.createElement("button");
    const goalMarker = document.createElement("span");
    if (toolTip) {
      toolHandle.type = "button";
      toolHandle.className = "robot-endpoint-handle";
      toolHandle.dataset.endEffector = toolTip.userData.jointId;
      // 透明按钮扩大夹爪的命中范围，键盘仍能定位到它并通过方向键微调。
      toolHandle.setAttribute("aria-label", appearance === "modules" ? "拖动末端模块" : "拖动夹爪");
      goalMarker.className = "robot-endpoint-goal";
      goalMarker.hidden = true;
      goalMarker.setAttribute("aria-hidden", "true");
      host.append(goalMarker, toolHandle);
    }
    if (interactive && controls) {
      dragBinding.current = bindJointDrag(
        host,
        renderer.domElement,
        body,
        rotors,
        robot.joints,
        camera,
        controls,
        () => dragOptions.current,
        toolTip,
      );
    }
    const resize = new ResizeObserver(() => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      renderer.setSize(width, height, !calibration);
      if (!calibration) {
        camera.aspect = width / Math.max(height, 1);
        camera.updateProjectionMatrix();
      }
    });
    resize.observe(host);
    let frameId = 0;
    const point = new THREE.Vector3();
    // 将世界坐标转成画布像素。关节标签、夹爪的命中区域和指针目标都使用同一个投影。
    const place = (element: HTMLElement, xOffset = 0, yOffset = 0) => {
      point.project(camera);
      const x = ((point.x + 1) * host.clientWidth) / 2 + xOffset;
      const y = ((1 - point.y) * host.clientHeight) / 2 + yOffset;
      element.style.transform = `translate(${x}px,${y}px)`;
      element.style.visibility =
        Math.abs(point.x) <= 1 && Math.abs(point.y) <= 1 ? "visible" : "hidden";
    };
    const draw = () => {
      if (controls?.enabled) controls.update();
      renderer.render(scene, camera);
      for (const [id, label] of labels.current) {
        rotors.get(id)?.getWorldPosition(point);
        place(label, 22, -12);
      }
      if (toolTip) {
        toolTip.getWorldPosition(point);
        place(toolHandle);
        const drag = dragOptions.current;
        toolHandle.setAttribute("aria-disabled", String(!drag?.enabled));
        goalMarker.hidden = !drag?.goal;
        if (drag?.goal) {
          point.copy(drag.goal.point);
          place(goalMarker);
          goalMarker.toggleAttribute(
            "data-out-of-range",
            drag.goal.error > ENDPOINT_TOLERANCE,
          );
        }
      }
      frameId = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      cancelAnimationFrame(frameId);
      resize.disconnect();
      dragBinding.current?.dispose();
      dragBinding.current = null;
      controls?.dispose();
      // 反馈模型和目标模型共享几何资源，用 Set 去重后释放 GPU 资源。
      const geometries = new Set<THREE.BufferGeometry>();
      const sceneMaterials = new Set<THREE.Material>();
      scene.traverse((object) => {
        if (
          object instanceof THREE.Mesh ||
          object instanceof THREE.LineSegments
        ) {
          geometries.add(object.geometry);
          for (const material of Array.isArray(object.material)
            ? object.material
            : [object.material])
            sceneMaterials.add(material);
        }
      });
      geometries.forEach((geometry) => geometry.dispose());
      sceneMaterials.forEach((material) => material.dispose());
      environmentMap.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      toolHandle.remove();
      goalMarker.remove();
      labels.current.forEach((label) => label.remove());
      labels.current.clear();
      rotations.current.clear();
      ghostRotations.current.clear();
      materials.current.clear();
      ghost.current = null;
    };
  }, [
    robot.id,
    robot.assembly_version,
    showJointLabels,
    interactive,
    projectionKey,
    appearance,
    exploded,
    createGeometry,
  ]);

  // 上面的 Effect 创建场景和相机，这里只更新各关节的旋转，用户拖过的观察视角会保留。
  // 反馈模型用 position_rad。目标预览优先用滑块草稿，再用后端已接收的 target_rad。
  // Three.js 按关节的旋转轴和弧度更新姿态，标签再把弧度换成度。
  useEffect(() => {
    if (ghost.current) ghost.current.visible = showTarget && !target;
    // 一次建立 ID 索引，同一帧里按关节取反馈和目标。保留重复 ID 时原先的首条取值规则。
    const jointsById = new Map<string, Telemetry["joints"][number]>();
    for (const reading of telemetry.joints) {
      if (!jointsById.has(reading.id)) jointsById.set(reading.id, reading);
    }
    for (const joint of robot.joints) {
      const value = jointsById.get(joint.id);
      const angle = exploded ? 0 : value?.position_rad ?? 0;
      const targetAngle =
        previewPositions?.[joint.id] ?? value?.target_rad ?? angle;
      const axis = new THREE.Vector3(...joint.axis).normalize();
      rotations.current
        .get(joint.id)
        ?.quaternion.setFromAxisAngle(axis, target ? targetAngle : angle);
      ghostRotations.current
        .get(joint.id)
        ?.quaternion.setFromAxisAngle(axis, targetAngle);
      const selected = highlight?.includes(joint.module_id);
      for (const { material, baseColor } of materials.current.get(joint.module_id) ?? []) {
        material.color.copy(baseColor);
        if (appearance === "modules") {
          if (selected) material.color.lerp(moduleSelectionTint, 0.55);
          material.emissive.setHex(selected ? 0x3e268b : 0);
        } else if (selected) {
          material.color.copy(moduleSelectionTint);
        }
      }
      const label = labels.current.get(joint.id);
      if (label && !exploded) {
        const displayedAngle = ((target ? targetAngle : angle) * 180) / Math.PI + jointLabelOffset;
        label.textContent = `${joint.id}  ${value?.online === false ? "离线" : displayedAngle.toFixed(1) + "°"}`;
      }
    }
  }, [
    robot,
    telemetry,
    highlight,
    target,
    previewPositions,
    showTarget,
    jointLabelOffset,
    projectionKey,
    appearance,
    exploded,
    createGeometry,
  ]);

  return (
    <div
      className="robot-scene"
      ref={container}
      data-model={appearance}
      data-exploded={exploded || undefined}
      data-joint-drag={jointDrag?.enabled ? "enabled" : undefined}
      role={interactive ? "group" : "img"}
      aria-label={
        robot.name +
        (exploded ? "拆解模型，可拖动旋转与滚轮缩放"
          : calibration
          ? "相机标定叠加模型"
          : interactive
            ? "三维关节操作区"
            : "三维关节反馈预览，可拖动旋转与滚轮缩放")
      }
    >
      {failed && (
        <div className="empty">
          {exploded ? "当前浏览器未能初始化 WebGL，请参考下方的模块连接顺序。"
            : "当前浏览器未能初始化 WebGL，可在关节列表查看数据。"}
        </div>
      )}
    </div>
  );
}
