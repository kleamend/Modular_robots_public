import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

// 浏览器先打开 index.html，React 再把 App 放进页面里的 <div id="root">。
// 开发环境的 StrictMode 会额外检查 Effect（例如连接和定时器）的启动和清理是否成对。
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
