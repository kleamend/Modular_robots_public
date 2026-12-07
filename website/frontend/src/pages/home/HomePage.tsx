import { ArrowRight, FolderOpen, Plus, Square } from "lucide-react";
import type { Workspace } from "../../api/client";
import type { Action } from "../../app/types";
import type { S100Status } from "../../app/useS100Status";
import { BrandLogo } from "../../components/BrandLogo";
import { HomeAssembly } from "./HomeAssembly";
import "./home.css";

type Props = {
  data: Workspace | null;
  busy: boolean;
  act: Action;
  s100: S100Status;
  notify: (message: string) => void;
  showProjects: (dialog: "create" | "open") => void;
};

export default function HomePage({ data, busy, act, showProjects }: Props) {
  const controller = data?.telemetry.controller;

  return (
    <div className="project-home">
      <header className="home-masthead">
        <BrandLogo />
        {controller && controller !== "idle" && (
          <button className="stop-button" onClick={() => void act("/control/stop")}>
            <Square size={13} fill="currentColor" /> 软件停止
          </button>
        )}
      </header>
      <main className="home-main">
        <section className="home-intro">
          <h1>模块化机器人 <em>//</em></h1>
          <p>使用简化模块试拼构型，在工作台体验本地模拟。</p>
          <div className="home-actions">
            <button className="button primary" disabled={!data || busy} onClick={() => showProjects("create")}>
              <Plus size={21} /> 创建新工程
            </button>
            <button className="button light" disabled={!data || busy} onClick={() => showProjects("open")}>
              <FolderOpen size={21} /> 打开已有工程
            </button>
          </div>
          <div className="home-device-links">
            <a href="#workbench">设备工作台 <ArrowRight size={16} /></a>
            <span role="status">公开演示 · 模拟设备</span>
          </div>
        </section>
        <HomeAssembly />
      </main>
    </div>
  );
}
