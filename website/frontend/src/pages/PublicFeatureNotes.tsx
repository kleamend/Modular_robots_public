import { NavLink, PageTitle, Panel } from "../components/ui";

export function PublicRecognition() {
  return <>
    <PageTitle title="识别建模" />
    <Panel title="构型识别流程" action={<NavLink page="home">返回自由拼装</NavLink>}>
      <p>项目工作台将相机观测转成候选装配，供操作者核对模块与连接。公开版可体验简化模块拼装和本地模拟。</p>
    </Panel>
  </>;
}

export function PublicExport() {
  return <>
    <PageTitle title="构型与导出" />
    <Panel title="构型导出流程" action={<NavLink page="home">返回自由拼装</NavLink>}>
      <p>完整工作台可从确认构型生成 STEP 和 URDF。公开版使用简化几何进行浏览器预览。</p>
    </Panel>
  </>;
}
