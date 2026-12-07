// 阶段名来自板端产物。先保留常规顺序，再补入实际归档中的额外阶段。
const STAGE_LABELS: Record<string, string> = {
  original: "采集原图",
  capture: "采集",
  loading: "载入模型",
  module_inference: "模块掩模",
  face_inference: "连接面掩模",
  module_filter: "模块去重",
  association: "面归属",
  joint_fit: "联合拟合",
  face_semantics: "面语义纠正",
  pnp: "PnP 位姿",
  pose_refinement: "多面优化",
  mask_support: "掩模与遮挡",
  relations: "连接推断",
  assembly: "装配示意",
  published: "识别结果",
  error: "处理异常",
};
const STATUS_STAGES = new Set(["capture", "loading", "published"]);

// 旧版画面右侧固定尺寸，左侧照片下方补纯色。新版左右两栏使用相同的相机尺寸。
export const LEGACY_STAGE = {
  header: 44, sceneTitle: 44, sceneWidth: 760, sceneHeight: 720,
  photoMaxWidth: 920, photoMaxHeight: 650, photoHeader: 41, photoBackground: 18,
};
export const LEGACY_STAGE_BACKGROUND = 32;
export const STAGE_LAYOUT = { header: 104, margin: 16, gap: 20, footer: 174, background: 28 };

export function isGray(pixels: Uint8ClampedArray, offset: number, shade: number) {
  return pixels[offset] === shade && pixels[offset + 1] === shade && pixels[offset + 2] === shade;
}

function stageKey(value: string) {
  return value.split("/").pop()?.replace(/^\d+_/, "").replace(/\.png$/, "") ?? value;
}

export function stageLabel(value: string) {
  const key = stageKey(value);
  // 新增或历史阶段原样显示。仅用表内的自有键翻译，避免把 JavaScript 的内置属性当作阶段名。
  return Object.prototype.hasOwnProperty.call(STAGE_LABELS, key) ? STAGE_LABELS[key] : value;
}

export function getRecognitionStageImages(artifacts: readonly string[]) {
  const images = new Map(artifacts.filter((name) => name.endsWith(".png")).map((name) => [stageKey(name), name]));
  const published = images.get("published");
  if (published && !images.has("assembly")) images.set("assembly", published);

  const ordered = new Map<string, string>();
  for (const key of new Set([...Object.keys(STAGE_LABELS), ...images.keys()])) {
    const file = images.get(key);
    if (file && !STATUS_STAGES.has(key)) ordered.set(key, file);
  }
  return ordered;
}

function samePixels(first: ImageData, second: ImageData) {
  if (first.width !== second.width || first.height !== second.height) return false;
  const a = new Uint32Array(first.data.buffer);
  const b = new Uint32Array(second.data.buffer);
  return a.every((pixel, index) => pixel === b[index]);
}

function resultPixels(context: CanvasRenderingContext2D, width: number, height: number, original?: ImageData) {
  const corner = context.getImageData(0, 0, 1, 1).data;
  const { header, margin, gap, footer, background } = STAGE_LAYOUT;
  const panelWidth = (width - 2 * margin - gap) / 2;
  const panelHeight = height - header - footer;
  if (Number.isInteger(panelWidth) && panelWidth > 0 && panelWidth <= 760 &&
      panelHeight > 0 && panelHeight <= 520 && isGray(corner, 0, background) &&
      isGray(context.getImageData(margin + panelWidth, header, 1, 1).data, 0, background)) {
    const right = context.getImageData(margin + panelWidth + gap, header, panelWidth, panelHeight);
    const left = context.getImageData(margin, header, panelWidth, panelHeight);
    return { pixels: right, raw: samePixels(left, right) };
  }

  const legacy = LEGACY_STAGE;
  const photoWidth = width - legacy.sceneWidth;
  if (height === legacy.header + legacy.sceneHeight && photoWidth > 0 && photoWidth <= legacy.photoMaxWidth &&
      isGray(corner, 0, LEGACY_STAGE_BACKGROUND) &&
      isGray(context.getImageData(photoWidth, legacy.header, 1, 1).data, 0, 245)) {
    const pixels = context.getImageData(photoWidth, legacy.header + legacy.sceneTitle,
      legacy.sceneWidth, legacy.sceneHeight - legacy.sceneTitle);
    return { pixels, raw: false };
  }

  // 更早的二维图直接在原始尺寸的照片顶端覆盖进度条。
  if (original?.width === width && original.height === height && height > legacy.photoHeader &&
      isGray(corner, 0, legacy.photoBackground) &&
      isGray(context.getImageData(width - 1, legacy.photoHeader - 1, 1, 1).data, 0, legacy.photoBackground)) {
    const pixels = context.getImageData(0, legacy.photoHeader, width, height - legacy.photoHeader);
    const photo = new ImageData(original.data.subarray(width * legacy.photoHeader * 4), width, pixels.height);
    return { pixels, raw: samePixels(pixels, photo) };
  }

  return { pixels: context.getImageData(0, 0, width, height), raw: false };
}

export async function findDistinctStages(root: string, images: ReadonlyMap<string, string>, signal: AbortSignal) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return [...images.keys()];

  // 原图与装配示意优先作为重复组的代表。下拉框仍沿用识别阶段的顺序。
  const representatives = new Map<string, ImageData>();
  const unchecked = new Set<string>();
  for (const stage of new Set(["original", "assembly", ...images.keys()])) {
    const file = images.get(stage);
    if (!file) continue;
    try {
      const response = await fetch(`${root}/${file}`, { signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const image = await createImageBitmap(await response.blob());
      try {
        if (signal.aborted) return [];
        const { width, height } = image;
        canvas.width = width;
        canvas.height = height;
        context.drawImage(image, 0, 0);
        const result = stage === "original"
          ? { pixels: context.getImageData(0, 0, width, height), raw: false }
          : resultPixels(context, width, height, representatives.get("original"));
        if (result.raw && representatives.has("original")) continue;
        if (![...representatives.values()].some((other) => samePixels(other, result.pixels))) {
          representatives.set(stage, result.pixels);
        }
      } finally {
        image.close();
      }
    } catch {
      if (signal.aborted) return [];
      // 无法读取的图仍保留入口，可以重试查看。
      unchecked.add(stage);
    }
  }
  return [...images.keys()].filter((stage) => representatives.has(stage) || unchecked.has(stage));
}
