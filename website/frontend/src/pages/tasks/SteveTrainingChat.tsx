import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  ArrowRight, CheckCircle2, LoaderCircle, MessageCircle, RefreshCw, Send, X,
  Settings2,
} from "lucide-react";
import { errorMessage, request, type Models } from "../../api/client";
import type { PageProps } from "../../app/types";
import { isJobPending } from "../../app/workspaceSelectors";
import { SteveAvatar } from "../../components/SteveAvatar";
import { formatTime, Pill, statusText } from "../../components/ui";

type ToolResult = Models["AgentToolResult"];
type ChatMessage = {
  id: string;
  role: "assistant" | "user";
  text: string;
  time: string;
  tools?: ToolResult[];
  contextId?: string;
};
const pageLabels = { recognition: "识别建模", configuration: "构型与导出", twin: "数字孪生",
  data: "数据与回放", assets: "训练与部署" };

function messageTime() {
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(new Date());
}

export function SteveTrainingChat({ data, act, busy, openArtifact, openDeployment }: Pick<PageProps, "data" | "act" | "busy"> & {
  openArtifact: (id: string) => void;
  openDeployment: () => void;
}) {
  const [jobId, setJobId] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [executing, setExecuting] = useState("");
  const [executed, setExecuted] = useState<Record<string, boolean>>({});
  const messageList = useRef<HTMLDivElement>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      text: "你好，我是史蒂夫！告诉我你想让机器人学会什么？",
      time: messageTime(),
    },
  ]);
  const composer = useRef<HTMLTextAreaElement>(null);
  const job = data.jobs.find(({ id }) => id === jobId) ?? data.jobs[0];
  const running = Boolean(job && isJobPending(job));
  const completedStages = job?.status === "completed" ? job.stages.length : job?.stage ?? 0;
  const artifact = data.artifacts.find(({ id }) => id === job?.artifact_id);
  const agentConfigured = data.adapters.some(({ name, state }) => name === "Agent" && state === "configured");
  function openAgentSettings() {
    window.sessionStorage.setItem("workbench-section", "automation");
    void act("/workspace/navigation", { page: "workbench" }, "PUT");
  }
  const pushMessage = (role: ChatMessage["role"], text: string, tools?: ToolResult[], contextId?: string) =>
    setMessages((current) => [...current, {
      id: crypto.randomUUID(), role, text, time: messageTime(), tools, contextId,
    }]);

  useEffect(() => {
    const list = messageList.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, sending]);

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const prompt = draft.trim();
    if (!prompt || sending) return;

    pushMessage("user", prompt);
    setDraft("");
    setSending(true);
    try {
      const response = await request<Models["AgentChatResponse"]>("/agent/chat", {
        method: "POST",
        body: {
          message: prompt,
          history: messages.slice(-20).map(({ role, text }) => ({ role, content: text })),
        },
        contextId: data.context_id,
      });
      pushMessage("assistant", response.reply, response.tools, data.context_id);
    } catch (error) {
      pushMessage("assistant", errorMessage(error));
    } finally {
      setSending(false);
    }
  }

  function openToolPage(tool: ToolResult) {
    if (!tool.page) return;
    if (tool.page === "assets") {
      openDeployment();
      return;
    }
    const captureId = tool.details?.capture_id;
    if (tool.page === "configuration" && data.view.project_id && typeof captureId === "string") {
      sessionStorage.setItem(`configuration-capture:${data.view.project_id}`, captureId);
    }
    void act("/workspace/navigation", { page: tool.page }, "PUT");
  }

  async function executeTool(id: string, tool: ToolResult, contextId?: string) {
    if (!contextId || contextId !== data.context_id || executing || executed[id]) return;
    setExecuting(id);
    try {
      if (tool.capture) {
        const capture = await request<Models["VisionJob"]>("/agent/capture", {
          method: "POST", body: tool.capture, contextId,
        });
        pushMessage("assistant", `识别任务已提交（${capture.stage}）。可在识别建模中查看进度和结果。`, [{
          tool: "capture", title: "构型采集", summary: "打开识别建模继续核对与绑定。", state: "ready", page: "recognition",
        }], contextId);
      } else if (tool.simulation) {
        const requestId = crypto.randomUUID();
        const result = await act("/jobs", { ...tool.simulation, request_id: requestId });
        const created = result?.jobs.find((item) => item.request_id === requestId);
        if (!created) return;
        setJobId(created.id);
        pushMessage("assistant", `已提交本机模拟作业「${created.name}」。`);
      }
      setExecuted((previous) => ({ ...previous, [id]: true }));
    } catch (error) {
      pushMessage("assistant", errorMessage(error));
    } finally {
      setExecuting("");
    }
  }

  function handleComposerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      composer.current?.form?.requestSubmit();
    }
  }

  async function cancelJob() {
    if (!job) return;
    const result = await act(`/jobs/${job.id}/cancel`);
    if (result) pushMessage("assistant", `已取消「${job.name}」作业。`);
  }

  async function retryJob() {
    if (!job) return;
    const requestId = crypto.randomUUID();
    const result = await act("/jobs", {
      kind: job.kind,
      dataset_id: job.dataset_id,
      request_id: requestId,
    });
    const retry = result?.jobs.find(({ request_id }) => request_id === requestId);
    if (retry) {
      setJobId(retry.id);
      pushMessage("assistant", `已重新提交「${retry.name}」。`);
    }
  }

  return (
    <div className="steve-chat-layout">
      <section className="panel steve-conversation">
        <header className="steve-conversation-heading">
          <SteveAvatar size={44} />
          <div>
            <h2>史蒂夫</h2>
            <p>Agent 对话策略开发</p>
          </div>
          <Pill tone={agentConfigured ? "green" : "orange"}>
            {agentConfigured ? "AI 服务已配置" : "AI 服务待配置"}
          </Pill>
        </header>
        <div ref={messageList} className="steve-message-list" role="log" aria-label="与史蒂夫的对话" aria-live="polite">
          {messages.map((message) => (
            <article className={`steve-message steve-message-${message.role}`} key={message.id}>
              {message.role === "assistant" && <SteveAvatar size={36} />}
              <div className="steve-message-body">
                <strong>{message.role === "assistant" ? "史蒂夫" : "我"}</strong>
                <p>{message.text}</p>
                {Boolean(message.tools?.length) && <ul className="steve-tool-results" aria-label="工具结果">
                  {message.tools?.map((tool, index) => {
                    const id = `${message.id}:${index}`;
                    const stale = message.contextId !== data.context_id;
                    return <li key={id}>
                      <strong>{tool.title}</strong>
                      <p>{tool.summary}</p>
                      <div className="steve-tool-actions">
                        {tool.page && <button type="button" className="button light" disabled={stale}
                          onClick={() => openToolPage(tool)}>打开{pageLabels[tool.page]}</button>}
                        {tool.download_url && !stale && <a className="button light" href={tool.download_url} download>下载 URDF 训练模型</a>}
                        {(tool.capture || tool.simulation) && <button type="button" className="button primary"
                          disabled={stale || Boolean(executing) || Boolean(executed[id]) || busy}
                          onClick={() => void executeTool(id, tool, message.contextId)}>
                          {executing === id ? "正在提交" : executed[id] ? "已提交"
                            : tool.capture ? "开始构型采集" : "提交模拟作业"}
                        </button>}
                      </div>
                    </li>;
                  })}
                </ul>}
                <time>{message.time}</time>
              </div>
            </article>
          ))}
          {sending && (
            <article className="steve-message steve-message-assistant" role="status" aria-label="史蒂夫正在分析任务阶段">
              <SteveAvatar size={36} />
              <div className="steve-message-body">
                <strong>史蒂夫</strong>
                <p className="steve-thinking"><LoaderCircle className="spinning" size={16} aria-hidden="true" />正在分析任务阶段…</p>
              </div>
            </article>
          )}
        </div>
        <form className="steve-composer" onSubmit={(event) => void sendMessage(event)}>
          <label className="visually-hidden" htmlFor="steve-prompt">发送消息给史蒂夫</label>
          <textarea id="steve-prompt" ref={composer} value={draft} disabled={sending}
            onChange={(event) => setDraft(event.target.value)} onKeyDown={handleComposerKey}
            placeholder="告诉史蒂夫你想让机器人学会什么…"
            rows={2} />
          <div className="steve-composer-footer">
            {agentConfigured ? (
              <small>可查询工程、识别、孪生、训练模型和 S100 状态 · Enter 发送</small>
            ) : (
              <button className="button light" type="button" onClick={openAgentSettings}>
                <Settings2 size={17} aria-hidden="true" />配置 AI 服务
              </button>
            )}
            <button className="button primary" type="submit" disabled={!agentConfigured || !draft.trim() || sending || busy}>
              {sending ? <LoaderCircle className="spinning" size={17} aria-hidden="true" /> : <Send size={17} aria-hidden="true" />}
              发送给史蒂夫
            </button>
          </div>
        </form>
      </section>

      <aside className="panel steve-progress-panel" aria-label="作业进度">
        <div className="panel-heading">
          <div><h2>作业进度</h2><p>{job?.origin === "simulated" ? "本机模拟作业" : "提交状态由工作台实时更新"}</p></div>
          {job && <Pill tone={job.status === "completed" ? "green" : "blue"}>{statusText[job.status]}</Pill>}
        </div>
        {job ? (
          <>
            <label className="steve-job-label" htmlFor="steve-job">当前作业</label>
            <select id="steve-job" value={job.id} onChange={(event) => setJobId(event.target.value)}>
              {data.jobs.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {formatTime(item.created_at)} · {statusText[item.status]}
                </option>
              ))}
            </select>
            <div className="training-progress" role="status" aria-live="polite">
              <label htmlFor="steve-job-progress">已完成 {completedStages} / {job.stages.length} 个阶段</label>
              <progress id="steve-job-progress" max={job.stages.length} value={completedStages} />
            </div>
            <ol className="training-job-stages">
              {job.stages.map((name, index) => (
                <li key={name} aria-current={running && index === job.stage ? "step" : undefined}>
                  <span>{name}</span>
                  <small>{index < completedStages
                    ? <><CheckCircle2 size={14} aria-hidden="true" /> 已完成</>
                    : running && index === job.stage
                      ? <><LoaderCircle className="spinning" size={14} aria-hidden="true" /> 执行中</>
                      : "待执行"}</small>
                </li>
              ))}
            </ol>
            {job.error && <p className="error-note">{job.error}</p>}
            <div className="steve-progress-actions">
              {artifact && <button className="button primary full" type="button" onClick={() => openArtifact(artifact.id)}>
                校验生成版本 <ArrowRight size={16} aria-hidden="true" />
              </button>}
              {running && <button className="button light full" type="button" disabled={busy} onClick={() => void cancelJob()}>
                <X size={16} aria-hidden="true" /> 取消作业
              </button>}
              {job && ["failed", "cancelled", "interrupted"].includes(job.status) && (
                <button className="button light full" type="button" disabled={busy || !data.project_ready} onClick={() => void retryJob()}>
                  <RefreshCw size={16} aria-hidden="true" /> 重新提交
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="steve-progress-empty">
            <MessageCircle size={24} aria-hidden="true" />
            <p>提交作业后，阶段进度会显示在这里。</p>
          </div>
        )}
      </aside>

    </div>
  );
}
