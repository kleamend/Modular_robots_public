import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Eye, EyeOff, FileCode2, Focus, Hand, RotateCcw, RotateCw, Scan, Trash2, Undo2 } from "lucide-react";
import { Vector3 } from "three";
import {
  floorModule, joinFaces, moduleKinds, moduleTurnFace, moveModules, openFaces, removeModules, rotateAtFace, rotateModules,
  selectionCenter, starterAssembly,
  type AssemblyFace, type ModuleKind, type ModulePlacement,
} from "../../components/module-models/assemblyGeometry";
import { createAssemblyScene, type AssemblyMotion } from "../../components/module-models/assemblyScene";
import { disposeModels, loadModuleLibrary, type ModuleLibrary } from "../../components/module-models/moduleLibrary";

const emptyAssembly: ModulePlacement[] = [];
const moduleLabels: Record<ModuleKind, string> = {
  connector: "连接块", actuator: "执行模块", imu: "IMU 模块", camera: "摄像头模块",
};
const turnLabels = { clockwise: "顺时针 90°", counterclockwise: "逆时针 90°" };

type HomeAssemblyDraft = {
  modules: Array<{
    id: number;
    kind: ModuleKind;
    position: [number, number, number];
    rotation: [number, number, number, number];
    joint?: ModulePlacement["joint"];
  }>;
};

function moduleName(piece: ModulePlacement) {
  return moduleLabels[piece.kind] + " " + piece.id;
}

export function HomeAssembly({ onCreateUrdfDraft, initialPieces, onPiecesChange, moduleNameFor = moduleName,
  occupiedFaces, renderOptions, onSelectedChange, title }: {
  onCreateUrdfDraft?: (draft: HomeAssemblyDraft) => Promise<void>;
  initialPieces?: ModulePlacement[];
  onPiecesChange?: (pieces: ModulePlacement[]) => void;
  moduleNameFor?: (piece: ModulePlacement) => string;
  occupiedFaces?: (pieces: ModulePlacement[]) => Set<string>;
  renderOptions?: (selected: ModulePlacement | undefined) => ReactNode;
  onSelectedChange?: (piece: ModulePlacement | undefined) => void;
  title?: string;
}) {
  const titleId = useId();
  const initial = useRef(initialPieces);
  const change = useRef(onPiecesChange);
  change.current = onPiecesChange;
  const viewport = useRef<HTMLDivElement>(null);
  const rotationHandles = useRef<HTMLDivElement>(null);
  const markers = useRef(new Map<string, HTMLButtonElement>());
  const thumbnails = useRef(new Map<ModuleKind, HTMLCanvasElement>());
  const scene = useRef<ReturnType<typeof createAssemblyScene>>(null);
  const nextId = useRef(1);
  const firstFit = useRef(true);
  const motion = useRef<AssemblyMotion | undefined>(undefined);

  // 历史只存在于首页组件内。离开页面就销毁，不会改动当前工程数据。
  const [history, setHistory] = useState<ModulePlacement[][]>([]);
  const [library, setLibrary] = useState<ModuleLibrary>();
  const [failed, setFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [boxMode, setBoxMode] = useState(false);
  const [showConnections, setShowConnections] = useState(true);
  const [firstFaceKey, setFirstFaceKey] = useState<string>();
  const [message, setMessage] = useState("");

  const catalog = library?.catalog;
  const pieces = history.at(-1) ?? emptyAssembly;
  const reservedFaces = useMemo(() => occupiedFaces?.(pieces), [occupiedFaces, pieces]);
  const available = useMemo(() => catalog ? openFaces(catalog, pieces).filter((face) => !reservedFaces?.has(face.key)) : [],
    [catalog, pieces, reservedFaces]);
  const selected = selectedIds.length === 1 ? pieces.find((piece) => piece.id === selectedIds[0]) : undefined;
  const selectionChanged = useRef(onSelectedChange);
  selectionChanged.current = onSelectedChange;
  useEffect(() => {
    selectionChanged.current?.(selected);
  }, [selected]);
  const turnFace = useMemo(() => catalog && selected &&
    ![...reservedFaces ?? []].some((key) => key.startsWith(selected.id + ":"))
    ? moduleTurnFace(catalog, pieces, selected) : undefined, [catalog, pieces, selected, reservedFaces]);
  const canRotate = turnFace !== undefined;
  const firstFace = available.find((face) => face.key === firstFaceKey);

  // 点选和框选都更新同一组选中 ID。连接面另有状态，避免选模块时误把两个面拼上。
  const selectPieces = useCallback((ids: number[]) => {
    setSelectedIds(ids);
    setFirstFaceKey(undefined);
    setMessage(ids.length > 1 ? "已选中 " + ids.length + " 个模块" : "");
  }, []);

  const movePieces = useCallback((ids: number[], delta: Vector3) => {
    // 只有松手才把位置和断开的连接记进历史。一次拖动只需撤销一次。
    motion.current = { type: "move" };
    setHistory((previous) => [...previous, moveModules(previous.at(-1)!, new Set(ids), delta)]);
    setMessage(ids.length > 1 ? "已整体移动构型，可撤销" : "已移动模块，可撤销");
  }, []);

  useEffect(() => {
    let cancelled = false;
    let loaded: ModuleLibrary | undefined;
    let view: ReturnType<typeof createAssemblyScene> | undefined;

    function release() {
      // 场景实例复用模块库的几何，先停止场景更新，再释放源网格。初始化失败也走这条清理路径。
      view?.dispose();
      if (scene.current === view) scene.current = null;
      view = undefined;
      if (loaded) for (const model of loaded.models.values()) disposeModels(model);
      loaded = undefined;
    }

    async function load() {
      try {
        loaded = await loadModuleLibrary();
        if (cancelled) {
          release();
          return;
        }
        const starter = initial.current ?? starterAssembly(loaded.catalog, loaded.bounds);
        view = createAssemblyScene(viewport.current!, loaded, {
          markers: markers.current,
          rotationHandles: rotationHandles.current!,
          thumbnails: thumbnails.current,
        }, { select: selectPieces, move: movePieces });
        scene.current = view;
        nextId.current = Math.max(0, ...starter.map((piece) => piece.id)) + 1;
        firstFit.current = true;
        setHistory([starter]);
        setLibrary(loaded);
      } catch {
        release();
        if (!cancelled) setFailed(true);
      }
    }
    void load();
    return () => {
      cancelled = true;
      release();
    };
  }, [loadAttempt, selectPieces, movePieces]);

  useLayoutEffect(() => {
    if (history.length) change.current?.(pieces);
  }, [history.length, pieces]);

  useLayoutEffect(() => {
    const view = scene.current;
    if (!view || !library) return;
    // 每次撤销或编辑先同步最终装配，再消费这次附带的动画指令。
    view.sync(pieces, available, motion.current);
    motion.current = undefined;
    if (firstFit.current) {
      view.fit();
      firstFit.current = false;
    }
  }, [pieces, available, library]);

  useLayoutEffect(() => {
    scene.current?.select(selectedIds, turnFace);
  }, [selectedIds, turnFace, library]);

  useLayoutEffect(() => {
    scene.current?.setBoxMode(boxMode);
  }, [boxMode, library]);

  useLayoutEffect(() => {
    scene.current?.setConnectionsVisible(showConnections);
  }, [showConnections, library]);

  function addModule(kind: ModuleKind) {
    if (!library) return;
    const piece = floorModule(library.bounds, pieces, kind, nextId.current++);
    setHistory([...history, [...pieces, piece]]);
    setMessage("已放入" + moduleLabels[kind] + (firstFace ? "，请再点一个连接面" : ""));
  }

  function pickFace(face: AssemblyFace) {
    if (!catalog) return;
    setSelectedIds([]);
    if (!firstFace || firstFace.key === face.key) {
      setFirstFaceKey(firstFace ? undefined : face.key);
      setMessage(firstFace ? "" : "已选第一个连接面，请再点另一个模块上的连接面");
      return;
    }
    const result = joinFaces(catalog, pieces, firstFace, face);
    if (!result) {
      setMessage("这两个面已在同一组，请点另一组模块的连接面");
      return;
    }
    motion.current = { type: "snap", ids: result.movedIds, direction: result.direction };
    setHistory([...history, result.pieces]);
    setFirstFaceKey(undefined);
    setMessage("已连接");
  }

  function turn(direction: keyof typeof turnLabels) {
    const view = scene.current;
    if (boxMode || !turnFace || !view) return;
    const { direction: axis, center: pivot, piece } = turnFace;
    const radians = view.turnRadians(axis, pivot, direction === "clockwise");
    motion.current = { type: "turn", ids: new Set([piece.id]), axis, pivot, radians };
    const turned = rotateAtFace(turnFace, radians);
    setHistory([...history, pieces.map((entry) => entry.id === piece.id ? turned : entry)]);
    setMessage(moduleNameFor(piece) + "已" + turnLabels[direction] + "旋转");
  }

  function turnSelection(direction: keyof typeof turnLabels) {
    const view = scene.current;
    if (boxMode !== true || selectedIds.length < 2 || !library || !view) return;
    const ids = new Set(selectedIds);
    const axis = new Vector3(0, 1, 0);
    const pivot = selectionCenter(pieces, ids, library.bounds);
    const radians = view.turnRadians(axis, pivot, direction === "clockwise");
    motion.current = { type: "turn", ids, axis, pivot, radians };
    setHistory((previous) => [...previous, rotateModules(previous.at(-1)!, ids, pivot, axis, radians)]);
    setMessage("已整体" + turnLabels[direction] + "旋转，可撤销");
  }

  function removeSelection() {
    if (!selectedIds.length) return;
    const remaining = removeModules(pieces, new Set(selectedIds));
    setHistory([...history, remaining]);
    if (!remaining.length) setBoxMode(false);
    selectPieces([]);
    setMessage("已删除" + (selected ? moduleNameFor(selected) : " " + selectedIds.length + " 个模块"));
  }

  function undo() {
    const previous = history.slice(0, -1);
    setHistory(previous);
    if (!previous.at(-1)?.length) setBoxMode(false);
    selectPieces([]);
    setMessage("已撤销");
  }

  return (
    <section className="home-assembly" aria-labelledby={titleId} onKeyDown={(event) => {
      if (event.key === "Escape") {
        setBoxMode(false);
        selectPieces([]);
      }
      if (event.key === "Delete" && event.target === viewport.current?.querySelector("canvas")) {
        removeSelection();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && history.length > 1 &&
          event.target === viewport.current?.querySelector("canvas")) {
        event.preventDefault();
        undo();
      }
    }}>
      <header className="assembly-toolbar">
        <h2 id={titleId}>{title ?? (initial.current ? "URDF 构型编辑" : "自由拼装")}</h2>
        <div className="assembly-actions">
          <button type="button" aria-pressed={boxMode} disabled={!pieces.length} onClick={() => {
            setBoxMode(!boxMode);
            setFirstFaceKey(undefined);
            setMessage("");
          }}><Scan size={16} aria-hidden="true" /> 框选</button>
          <button type="button" aria-label={showConnections ? "隐藏接点提示" : "显示接点提示"}
            onClick={() => setShowConnections(!showConnections)}>
            {showConnections ? <Eye size={16} aria-hidden="true" /> : <EyeOff size={16} aria-hidden="true" />}
            {showConnections ? "隐藏接点" : "显示接点"}
          </button>
          {boxMode && selectedIds.length > 1 && <>
            <button type="button" onClick={() => turnSelection("counterclockwise")}>
              <RotateCcw size={16} aria-hidden="true" /> 整体逆时针 90°
            </button>
            <button type="button" onClick={() => turnSelection("clockwise")}>
              <RotateCw size={16} aria-hidden="true" /> 整体顺时针 90°
            </button>
          </>}
          <button type="button" disabled={history.length < 2} onClick={undo}>
            <Undo2 size={16} aria-hidden="true" /> 撤销
          </button>
          <button type="button" disabled={!library} onClick={() => scene.current?.fit()}>
            <Focus size={16} aria-hidden="true" /> 重置视角
          </button>
          {onCreateUrdfDraft && <button type="button" className="assembly-urdf-entry" disabled={!library || !pieces.length}
            onClick={() => {
              const draft = { modules: pieces.map((piece) => ({
                id: piece.id,
                kind: piece.kind,
                position: piece.position.toArray() as [number, number, number],
                rotation: piece.rotation.toArray() as [number, number, number, number],
                joint: piece.joint,
              })) };
              void onCreateUrdfDraft?.(draft).catch((error) => setMessage(error instanceof Error ? error.message : String(error)));
            }}>
            <FileCode2 size={16} aria-hidden="true" /> STEP/URDF 编辑
          </button>}
        </div>
      </header>

      <div className="assembly-stage" data-box-mode={boxMode}>
        <div className="assembly-canvas" ref={viewport} />
        {library && <div className="assembly-guidance">
          <Hand size={15} aria-hidden="true" />
          {boxMode ? selectedIds.length > 1 ? "拖动所选模块整体移动，可用工具栏旋转 90°"
            : selectedIds.length === 1 ? "拖动框选模块，框选整组后可整体移动和旋转" : "在场景中拖动，框选模块" : selected ? canRotate
            ? "拖动选中模块移动，拖动空白处转视角" : "拖动选中模块移动，单面连接时可旋转" : pieces.length
            ? "点两个高亮面拼接，点模块本体选中" : "点托盘里的模块放入拼装台"}
        </div>}
        {available.map((entry) => (
          <button
            type="button"
            className="assembly-port"
            data-assembly-face={entry.key}
            aria-pressed={firstFaceKey === entry.key}
            disabled={boxMode}
            aria-label={moduleNameFor(entry.piece) + " 的 " + entry.face.id.toUpperCase() + " 接口"}
            key={entry.key}
            ref={(element) => {
              if (element) markers.current.set(entry.key, element);
              else markers.current.delete(entry.key);
            }}
            onClick={() => pickFace(entry)}
          ><span aria-hidden="true" /></button>
        ))}
        <div className="assembly-turn-handles" ref={rotationHandles} role="group" aria-label="旋转选中模块" hidden>
          <button type="button" onClick={() => turn("counterclockwise")}>
            <RotateCcw size={26} strokeWidth={2.6} aria-hidden="true" />
            {turnLabels.counterclockwise}
          </button>
          <button type="button" onClick={() => turn("clockwise")}>
            <RotateCw size={26} strokeWidth={2.6} aria-hidden="true" />
            {turnLabels.clockwise}
          </button>
        </div>
        {!library && (
          <div className="assembly-load">
            {failed ? <button className="button light" type="button" onClick={() => {
              setFailed(false);
              setLoadAttempt(loadAttempt + 1);
            }}>三维场景加载失败，重试</button> : <span role="status">正在加载真实模块</span>}
          </div>
        )}
        <p className="assembly-status" role="status">{message}</p>
      </div>

      {pieces.length > 0 && (
        <div className="assembly-options">
          <label>
            当前模块
            <select
              value={selected?.id ?? ""}
              onChange={(event) => selectPieces(event.target.value ? [Number(event.target.value)] : [])}
            >
              <option value="">{selectedIds.length > 1 ? "已选中 " + selectedIds.length + " 个模块" : "请选择"}</option>
              {pieces.map((piece) => <option value={piece.id} key={piece.id}>{moduleNameFor(piece)}</option>)}
            </select>
          </label>
          <button type="button" className="assembly-delete" disabled={!selectedIds.length} onClick={removeSelection}>
            <Trash2 size={15} aria-hidden="true" /> 删除
          </button>
          <button type="button" className="assembly-clear" onClick={() => {
            setHistory([...history, []]);
            setBoxMode(false);
            selectPieces([]);
          }}><RotateCcw size={15} aria-hidden="true" /> 重新拼装</button>
          {renderOptions?.(selected)}
        </div>
      )}

      <div className="assembly-tray">
        <div className="assembly-modules" aria-label="模块托盘">
          {moduleKinds.map((kind) => (
            <button
              type="button"
              className="assembly-module"
              key={kind}
              disabled={!library}
              data-module={kind}
              aria-label={"添加" + moduleLabels[kind]}
              onClick={() => addModule(kind)}
            >
              <canvas className="assembly-thumbnail" width={240} height={170} aria-hidden="true" ref={(canvas) => {
                if (canvas) thumbnails.current.set(kind, canvas);
                else thumbnails.current.delete(kind);
              }} />
              {moduleLabels[kind]}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
