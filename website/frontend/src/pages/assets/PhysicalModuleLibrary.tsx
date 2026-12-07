import { useEffect, useRef, useState } from "react";
import { DirectionalLight, HemisphereLight, WebGLRenderer } from "three";
import { moduleKinds, type ModuleCatalog, type ModuleKind } from "../../components/module-models/assemblyGeometry";
import {
  disposeModels, drawModuleThumbnails, loadModuleCatalog, loadModuleLibrary,
} from "../../components/module-models/moduleLibrary";

const descriptions: Record<ModuleKind, string> = {
  connector: "通过磁吸接口连接和扩展构型。",
  actuator: "舵机带动关节转动。",
  imu: "测量姿态、角速度和加速度。",
  camera: "采集模块安装位置的实拍画面。",
};

export function PhysicalModuleLibrary() {
  const thumbnails = useRef(new Map<ModuleKind, HTMLCanvasElement>());
  const [catalog, setCatalog] = useState<ModuleCatalog>();
  const [message, setMessage] = useState("正在加载模块目录");

  useEffect(() => {
    let active = true;
    async function load() {
      let catalogLoaded = false;
      try {
        const manifest = await loadModuleCatalog();
        if (!active) return;
        catalogLoaded = true;
        setCatalog(manifest);
        setMessage("正在渲染模块缩略图");
        const library = await loadModuleLibrary(manifest);
        let renderer: WebGLRenderer | undefined;
        try {
          // 渲染结果写入每张卡片自己的 canvas。临时渲染器与源网格仅保留到缩略图绘制结束。
          if (!active) return;
          renderer = new WebGLRenderer({ alpha: true, antialias: true });
          renderer.setClearColor(0x000000, 0);
          const key = new DirectionalLight(0xfff4e9, 2.5);
          key.position.set(-0.16, 0.32, 0.18);
          drawModuleThumbnails(
            renderer, library, thumbnails.current,
            new HemisphereLight(0xf4efff, 0x9f92c2, 2.1), key,
          );
          setMessage("");
        } finally {
          for (const model of library.models.values()) disposeModels(model);
          renderer?.dispose();
          renderer?.forceContextLoss();
        }
      } catch {
        if (active) setMessage(catalogLoaded ? "无法加载缩略图。" : "无法读取模块目录。");
      }
    }
    void load();
    return () => { active = false; };
  }, []);

  return (
    <>
      {message && <p className="module-library-message" role="status">{message}</p>}
      <div className="module-library-grid">
        {moduleKinds.map((kind) => {
          const module = catalog?.modules[kind];
          return (
            <article key={kind} className="module-library-card" hidden={!module}>
              <canvas width={360} height={240} aria-hidden="true" ref={(canvas) => {
                if (canvas) thumbnails.current.set(kind, canvas);
                else thumbnails.current.delete(kind);
              }} />
              {module && <>
                <h3>{module.label}</h3>
                <p>{descriptions[kind]}</p>
                <span>{module.interfaces.length} 个示例连接面</span>
              </>}
            </article>
          );
        })}
      </div>
    </>
  );
}
