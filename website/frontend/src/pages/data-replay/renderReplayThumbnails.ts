import * as THREE from "three";
import type { Models } from "../../api/client";
import { boxCorners, disposeModels, moduleViewDirection } from "../../components/module-models/moduleLibrary";
import { loadModuleRobotGeometry } from "../../components/module-models/moduleRobotGeometry";

const THUMBNAIL_SIZE_PX = 144;

export async function renderReplayThumbnails(
  assemblies: readonly string[],
  signal: AbortSignal,
  publish: (key: string, image: string) => void,
) {
  // 页面可能在动态导入完成前就已切换工程。取消时尽量避免再加载两类 GLB。
  if (signal.aborted) return;
  const assets = await loadModuleRobotGeometry();
  let renderer: THREE.WebGLRenderer | undefined;
  try {
    if (signal.aborted) return;
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(THUMBNAIL_SIZE_PX, THUMBNAIL_SIZE_PX, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const scene = new THREE.Scene();
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.5);
    keyLight.position.set(0.8, 1.5, 0.9);
    scene.add(new THREE.HemisphereLight(0xe8e8ff, 0x8a8294, 1.3), keyLight);
    const camera = new THREE.OrthographicCamera();
    const right = new THREE.Vector3().crossVectors(camera.up, moduleViewDirection).normalize();
    const up = new THREE.Vector3().crossVectors(moduleViewDirection, right);

    // 每批共用一个渲染器。帧间让出主线程，保留播放和选片交互的响应。
    for (const key of assemblies) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      if (signal.aborted) return;
      try {
        const model = assets.buildAssembly(JSON.parse(key) as Models["ScanAssembly"]);
        try {
          const bounds = new THREE.Box3().setFromObject(model);
          if (bounds.isEmpty()) continue;
          const center = bounds.getCenter(new THREE.Vector3());
          // 沿预览的上轴和右轴投影，按最长边给方形缩略图留出边距。
          const extent = Math.max(0.01, ...boxCorners(bounds).map((point) => {
            const offset = point.sub(center);
            return Math.max(Math.abs(offset.dot(up)), Math.abs(offset.dot(right)));
          })) * 1.13;
          const distance = Math.max(0.25, bounds.getSize(new THREE.Vector3()).length() * 2);
          camera.left = camera.bottom = -extent;
          camera.right = camera.top = extent;
          camera.near = 0.001;
          camera.far = distance * 2;
          camera.position.copy(center).addScaledVector(moduleViewDirection, distance);
          camera.lookAt(center);
          camera.updateProjectionMatrix();
          scene.add(model);
          renderer.render(scene, camera);
          publish(key, renderer.domElement.toDataURL());
        } finally {
          // 每个模型都由当前会话的构型快照创建，导出图片后立即归还几何与材质。
          scene.remove(model);
          disposeModels(model);
        }
      } catch {
        // 遇到单条旧记录的异常构型时，仍生成其他会话的缩略图。
      }
    }
  } finally {
    renderer?.dispose();
    renderer?.forceContextLoss();
    assets.dispose();
  }
}
