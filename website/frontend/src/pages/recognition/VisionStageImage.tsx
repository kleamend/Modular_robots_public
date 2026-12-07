import { useState, type CSSProperties } from "react";
import { isGray, LEGACY_STAGE, LEGACY_STAGE_BACKGROUND, STAGE_LAYOUT } from "./visionStages";

type StagePanel = { src: string; width: number; height: number };

function stagePanels(image: HTMLImageElement): [StagePanel, StagePanel] | undefined {
  const { naturalWidth: width, naturalHeight: height } = image;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const source = canvas.getContext("2d", { willReadFrequently: true });
  if (!source || !width || !height) return;
  source.drawImage(image, 0, 0);

  function crop(x: number, y: number, w: number, h: number) {
    const output = document.createElement("canvas");
    output.width = w;
    output.height = h;
    output.getContext("2d")!.drawImage(canvas, x, y, w, h, 0, 0, w, h);
    return { src: output.toDataURL("image/png"), width: w, height: h };
  }

  const corner = source.getImageData(0, 0, 1, 1).data;
  const { header, margin, gap, footer, background } = STAGE_LAYOUT;
  const panelWidth = (width - 2 * margin - gap) / 2;
  const panelHeight = height - header - footer;
  if (Number.isInteger(panelWidth) && panelWidth > 0 && panelWidth <= 760 &&
      panelHeight > 0 && panelHeight <= 520 && isGray(corner, 0, background) &&
      isGray(source.getImageData(margin + panelWidth, header, 1, 1).data, 0, background)) {
    return [
      crop(margin, header, panelWidth, panelHeight),
      crop(margin + panelWidth + gap, header, panelWidth, panelHeight),
    ];
  }

  const legacy = LEGACY_STAGE;
  const photoWidth = width - legacy.sceneWidth;
  if (height !== legacy.header + legacy.sceneHeight || photoWidth <= 0 || photoWidth > legacy.photoMaxWidth ||
      !isGray(corner, 0, LEGACY_STAGE_BACKGROUND) ||
      !isGray(source.getImageData(photoWidth, legacy.header, 1, 1).data, 0, 245)) return;

  // 按旧归档的已知面板边界分开，并移除照片下方的纯色填充。
  const photo = source.getImageData(0, legacy.header, photoWidth, legacy.photoMaxHeight).data;
  const rowSize = photoWidth * 4;
  let photoHeight = legacy.photoMaxHeight;
  while (photoHeight > 0) {
    const start = (photoHeight - 1) * rowSize;
    let offset = start;
    while (offset < start + rowSize && isGray(photo, offset, LEGACY_STAGE_BACKGROUND)) offset += 4;
    if (offset < start + rowSize) break;
    photoHeight--;
  }
  if (photoHeight === 0) return;
  return [
    crop(0, legacy.header, photoWidth, photoHeight),
    crop(photoWidth, legacy.header, legacy.sceneWidth, legacy.sceneHeight),
  ];
}

export function VisionStageImage({ source, label, original }: { source: string; label: string; original: boolean }) {
  const [panels, setPanels] = useState<[StagePanel, StagePanel]>();
  const columns = panels && {
    "--vision-stage-columns": panels.map(({ width, height }) => `minmax(0, ${width / height}fr)`).join(" "),
  } as CSSProperties | undefined;
  return (
    <div className="vision-stage-panels" style={columns}>
      {panels ? <>
        <img {...panels[0]} alt={label + " · 采集画面"} />
        <img {...panels[1]} alt={label + " · 阶段结果"} />
        <a href={source} target="_blank" rel="noopener">查看完整阶段图</a>
      </> : (
        <img src={source} alt={label} onLoad={original ? undefined : (event) => {
          try { setPanels(stagePanels(event.currentTarget)); } catch { /* 保留完整归档图。 */ }
        }} />
      )}
    </div>
  );
}
