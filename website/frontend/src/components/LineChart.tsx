import { useEffect, useRef } from "react";

export type ChartSeries = {
  name: string;
  color: string;
  values: (number | null)[];
  dashed?: boolean;
  hideFromLegend?: boolean;
};

// 回放的紧凑图表和 CSS 时间轴共享 4 px 边距，确保刻度、游标与曲线覆盖同一段时间。
const COMPACT_INSET_PX = 4;

export function LineChart({
  series,
  min = -75,
  max = 75,
  label = "角度 (°)",
  ticks = 6,
  compact = false,
  xMax = 20,
  times,
}: {
  series: ChartSeries[];
  min?: number;
  max?: number;
  label?: string;
  ticks?: number;
  compact?: boolean;
  xMax?: number;
  times?: readonly number[];
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const draw = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width < 60 || height < (compact ? 8 : 60)) return;
      // 提高 Canvas 的物理像素密度，绘图坐标仍用 CSS 像素。
      const scale = Math.min(window.devicePixelRatio, 2);
      element.width = width * scale;
      element.height = height * scale;
      const context = element.getContext("2d");
      if (!context) return;
      context.scale(scale, scale);
      const left = compact ? COMPACT_INSET_PX : 45;
      const right = width - (compact ? COMPACT_INSET_PX : 16);
      const top = compact ? COMPACT_INSET_PX : 24;
      const bottom = height - (compact ? COMPACT_INSET_PX : 26);
      const plotWidth = right - left;
      // 图表的数值越大越靠上，Canvas 的 y 坐标从顶部向下增长。
      const y = (value: number) =>
        bottom - ((value - min) / (max - min)) * (bottom - top);
      // 实机回放按真实采样时间放置点。各条曲线共用 X 坐标，示例曲线仍按样本等间隔显示。
      const samplePositions = times && xMax > 0 ? times.map((time) => left + (time / xMax) * plotWidth) : undefined;
      context.font = '11px "Inter Variable", "Microsoft YaHei", sans-serif';
      context.fillStyle = "#26245c";
      if (!compact) context.fillText(label, 0, 12);
      for (let index = 0; index <= ticks; index++) {
        const value = min + ((max - min) * index) / ticks;
        context.beginPath();
        context.strokeStyle = "#d7d8f5";
        context.lineWidth = 1;
        context.moveTo(left, y(value));
        context.lineTo(right, y(value));
        context.stroke();
        context.fillStyle = "#4f507d";
        context.textAlign = "right";
        if (!compact)
          context.fillText(
            value.toFixed(max <= 1 ? 2 : 0),
            left - 9,
            y(value) + 4,
          );
      }
      for (let index = 0; index <= 10; index++) {
        const x = left + (plotWidth * index) / 10;
        context.beginPath();
        context.moveTo(x, top);
        context.lineTo(x, bottom);
        context.stroke();
        context.textAlign = "center";
        if (!compact)
          context.fillText(
            ((index * xMax) / 10).toFixed(xMax < 20 ? 1 : 0),
            x,
            height - 6,
          );
      }
      for (const item of series) {
        if (!item.values.length) continue;
        context.beginPath();
        context.strokeStyle = item.color;
        context.lineWidth = 2;
        context.lineCap = "round";
        context.setLineDash(item.dashed ? [5, 4] : []);
        let connected = false;
        const intervals = Math.max(item.values.length - 1, 1);
        item.values.forEach((value, index) => {
          const x = samplePositions ? samplePositions[index] : left + (index / intervals) * plotWidth;
          if (value == null || !Number.isFinite(value) || !Number.isFinite(x)) {
            // 离线值或没有时间戳的样本断开路径，避免跨过采样空档画出虚假的连续反馈。
            connected = false;
            return;
          }
          if (!connected) context.moveTo(x, y(value));
          context.lineTo(x, y(value));
          connected = true;
        });
        context.stroke();
        context.lineCap = "butt";
        context.setLineDash([]);
      }
    };
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    draw();
    return () => observer.disconnect();
  }, [series, min, max, label, ticks, compact, xMax, times]);
  return (
    <div className={compact ? "line-chart compact-chart" : "line-chart"}>
      {!compact && (
        <div className="chart-legend">
          {series.filter((item) => !item.hideFromLegend).map((item) => (
            <span key={item.name}>
              <i style={{ background: item.color }} />
              {item.name}
            </span>
          ))}
        </div>
      )}
      <canvas
        ref={canvas}
        role="img"
        aria-label={`${label}曲线，${series.map((item) => item.name).join("、")}`}
      />
    </div>
  );
}
