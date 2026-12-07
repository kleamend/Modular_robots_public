import { useEffect, useRef, useState } from "react";

export function useLocalVisionInput() {
  const video = useRef<HTMLVideoElement>(null);
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<string>();
  const [camera, setCamera] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    if (!camera || !video.current) return;
    const element = video.current;
    let stopped = false;
    let stream: MediaStream | undefined;
    async function open() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false, video: { width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        if (stopped) stream.getTracks().forEach((track) => track.stop());
        else element.srcObject = stream;
      } catch {
        if (!stopped) {
          setCamera(false);
          setError("无法打开电脑相机，请检查浏览器权限或选择本机图片。");
        }
      }
    }
    void open();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((track) => track.stop());
      element.srcObject = null;
    };
  }, [camera]);

  function selectFile(next: File) {
    setCamera(false);
    setReady(false);
    setError("");
    setFile(next);
  }

  function toggleCamera() {
    setFile(undefined);
    setPreview(undefined);
    setReady(false);
    setError("");
    setCamera(!camera);
  }

  async function image() {
    if (file) return file;
    const element = video.current;
    if (!element?.videoWidth || !element.videoHeight) throw new Error("请等待电脑相机出帧。");
    const canvas = document.createElement("canvas");
    canvas.width = element.videoWidth;
    canvas.height = element.videoHeight;
    canvas.getContext("2d")?.drawImage(element, 0, 0);
    const frame = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.95));
    if (!frame) throw new Error("无法读取电脑相机画面。");
    return frame;
  }

  return { video, file, preview, camera, ready, error, setReady, selectFile, toggleCamera, image };
}
