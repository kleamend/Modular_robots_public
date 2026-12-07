import { useEffect, useRef, useState } from "react";
import { Box } from "lucide-react";
import type { Models } from "../../api/client";

export function thumbnailKey(session?: Models["Session"]) {
  // 旧会话可能只有遥测，只有保存了构型的会话才可以生成 3D 缩略图。
  return session?.assembly?.modules.length ? JSON.stringify(session.assembly) : "";
}

export function useReplayThumbnails(sessions: Models["Session"][], selected?: Models["Session"]) {
  // 当前片段排在首位。多条录制保存同一构型时，共用一次渲染和缓存。
  const assemblyKeys = [thumbnailKey(selected), ...sessions.map(thumbnailKey)].filter(Boolean);
  const requested = JSON.stringify([...new Set(assemblyKeys)]);
  const cache = useRef(new Map<string, string>());
  const [images, setImages] = useState(() => new Map<string, string>());

  useEffect(() => {
    const missing = (JSON.parse(requested) as string[]).filter((key) => !cache.current.has(key));
    if (!missing.length) return;
    const controller = new AbortController();
    void import("./renderReplayThumbnails").then(({ renderReplayThumbnails }) =>
      renderReplayThumbnails(missing, controller.signal, (key, image) => {
        if (controller.signal.aborted) return;
        cache.current.set(key, image);
        setImages(new Map(cache.current));
      }),
    ).catch(() => {
      // 浏览器无法绘制模型时保留构型占位图标。
    });
    return () => controller.abort();
  }, [requested]);

  return images;
}

export function ReplayThumbnail({ session, image }: { session?: Models["Session"]; image?: string }) {
  const description = image ? "会话构型缩略图" :
    session?.assembly?.modules.length ? "暂无构型缩略图" :
    session ? "会话未保存构型快照" : "待选择会话";
  return (
    <div className={`robot-thumbnail replay-thumbnail${image ? "" : " replay-thumbnail--empty"}`}
      title={description}>
      {image ? <img src={image} alt={description} /> : <Box size={21} role="img" aria-label={description} />}
    </div>
  );
}
