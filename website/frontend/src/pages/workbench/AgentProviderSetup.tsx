import { useEffect, useState, type FormEvent } from "react";
import { Check, Circle, LoaderCircle, Plus, Save, ServerCog, Trash2, Wifi } from "lucide-react";
import { errorMessage, request, type Models } from "../../api/client";
import { Empty, Pill } from "../../components/ui";

type ProviderSummary = Models["AgentProviderSummary"];
type ProviderCatalog = Models["AgentProviderCatalog"];
type ProviderDraft = {
  id?: string;
  name: string;
  base_url: string;
  model: string;
  api_key: string;
};

const deepSeekDraft: ProviderDraft = {
  name: "DeepSeek",
  base_url: "https://api.deepseek.com",
  model: "deepseek-flash",
  api_key: "",
};

function normalizeBaseUrl(value: string) {
  return value.trim().replace(/\/+$/, "");
}

export function AgentProviderSetup({ agentState }: { agentState: string }) {
  const [catalog, setCatalog] = useState<ProviderCatalog>({ providers: [], active_provider_id: null });
  const [draft, setDraft] = useState<ProviderDraft>(deepSeekDraft);
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState("");
  const configured = agentState === "configured";
  const selectedProvider = catalog.providers.find(({ id }) => id === draft.id);
  const addressChanged = Boolean(selectedProvider && normalizeBaseUrl(draft.base_url) !== selectedProvider.base_url);
  const requiresKey = !selectedProvider || addressChanged;
  const missingKey = requiresKey && !draft.api_key.trim();

  useEffect(() => {
    void loadProviders();
  }, []);

  async function loadProviders() {
    setLoading(true);
    try {
      const result = await request<ProviderCatalog>("/agent/providers");
      setCatalog(result);
      const active = result.providers.find(({ id }) => id === result.active_provider_id);
      if (active) setDraft({ ...active, api_key: "" });
    } catch (error) {
      setFeedback(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }

  function updateDraft(values: Partial<ProviderDraft>) {
    setDraft((current) => ({ ...current, ...values }));
    setFeedback("");
  }

  function selectProvider(provider: ProviderSummary) {
    setDraft({ ...provider, api_key: "" });
    setModels([]);
    setFeedback("");
  }

  function addDeepSeek() {
    setDraft({ ...deepSeekDraft });
    setModels([]);
    setFeedback("");
  }

  function addCustomProvider() {
    setDraft({ name: "", base_url: "", model: "", api_key: "" });
    setModels([]);
    setFeedback("");
  }

  async function saveProvider(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (missingKey) return;
    setSaving(true);
    setFeedback("");
    try {
      const result = await request<ProviderCatalog>("/agent/providers", {
        method: "POST",
        body: draft,
      });
      setCatalog(result);
      const saved = result.providers.find(({ id }) => id === result.active_provider_id);
      if (saved) setDraft({ ...saved, api_key: "" });
      setFeedback("AI 服务已保存并设为史蒂夫当前使用的服务。");
    } catch (error) {
      setFeedback(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  async function testProvider() {
    if (missingKey) return;
    setTesting(true);
    setFeedback("");
    try {
      const result = await request<Models["AgentModelsResponse"]>("/agent/providers/test", {
        method: "POST",
        body: { provider_id: draft.id, base_url: draft.base_url, api_key: draft.api_key },
        signal: AbortSignal.timeout(45000),
      });
      setModels(result.models);
      setFeedback(result.detail);
    } catch (error) {
      setFeedback(errorMessage(error));
    } finally {
      setTesting(false);
    }
  }

  async function activateProvider(providerId: string) {
    try {
      setCatalog(await request<ProviderCatalog>("/agent/providers/active", {
        method: "PUT",
        body: { provider_id: providerId },
      }));
      setFeedback("当前 AI 服务已切换。");
    } catch (error) {
      setFeedback(errorMessage(error));
    }
  }

  async function deleteProvider(provider: ProviderSummary) {
    if (!window.confirm(`删除「${provider.name}」配置？`)) return;
    try {
      const result = await request<ProviderCatalog>(`/agent/providers/${provider.id}`, { method: "DELETE" });
      setCatalog(result);
      if (draft.id === provider.id) setDraft({ ...deepSeekDraft });
      setFeedback(`已删除「${provider.name}」配置。`);
    } catch (error) {
      setFeedback(errorMessage(error));
    }
  }

  return (
    <section className="panel agent-provider-settings">
      <div className="agent-provider-list-panel">
        <div className="panel-heading">
          <div><h2>AI 服务</h2><p>保存多个服务并切换史蒂夫当前使用的模型。</p></div>
          <Pill tone={configured ? "green" : "orange"}>{configured ? "已接入" : "待配置"}</Pill>
        </div>
        {loading ? (
          <div className="agent-provider-loading"><LoaderCircle className="spinning" size={20} />正在读取服务配置</div>
        ) : catalog.providers.length ? (
          <ul className="agent-provider-list">
            {catalog.providers.map((provider) => {
              const active = provider.id === catalog.active_provider_id;
              const selected = provider.id === draft.id;
              return (
                <li key={provider.id}>
                  <button type="button" className={`agent-provider-option ${selected ? "selected" : ""}`}
                    onClick={() => selectProvider(provider)}>
                    <span className="agent-provider-mark"><ServerCog size={18} aria-hidden="true" /></span>
                    <span className="agent-provider-name"><strong>{provider.name}</strong><small>{provider.model}</small></span>
                    <span className="agent-provider-state">
                      {active ? <Pill tone="green">当前使用</Pill> : <Pill>已保存</Pill>}
                      {provider.api_key_configured && <span className="agent-key-saved"><Check size={13} /> Key 已保存</span>}
                    </span>
                  </button>
                  {!active && <button type="button" className="text-link agent-provider-activate"
                    onClick={() => void activateProvider(provider.id)}>切换到此服务</button>}
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty>还没有 AI 服务。可以从 DeepSeek 开始，也可以添加其他兼容服务。</Empty>
        )}
        <div className="agent-provider-add-actions">
          <button type="button" className="button light" onClick={addDeepSeek}><Plus size={16} />添加 DeepSeek</button>
          <button type="button" className="button light" onClick={addCustomProvider}><Plus size={16} />自定义服务</button>
        </div>
      </div>

      <form className="agent-provider-form" onSubmit={(event) => void saveProvider(event)}>
        <div className="panel-heading">
          <div><h2>{draft.id ? "编辑服务" : "接入 AI 服务"}</h2><p>支持 OpenAI 兼容的 Chat Completions 接口。</p></div>
          {draft.id && <button type="button" className="button light agent-provider-delete"
            onClick={() => {
              const provider = catalog.providers.find(({ id }) => id === draft.id);
              if (provider) void deleteProvider(provider);
            }} aria-label="删除当前 AI 服务"><Trash2 size={16} />删除</button>}
        </div>
        <div className="agent-provider-fields">
          <label htmlFor="agent-provider-name">厂商名称</label>
          <input id="agent-provider-name" required maxLength={80} value={draft.name}
            onChange={(event) => updateDraft({ name: event.target.value })} placeholder="例如 DeepSeek、硅基流动" />
          <label htmlFor="agent-provider-url">API 基础地址</label>
          <input id="agent-provider-url" required type="url" maxLength={500} value={draft.base_url}
            onChange={(event) => updateDraft({ base_url: event.target.value })} placeholder="https://api.example.com/v1" />
          <label htmlFor="agent-provider-model">模型 ID</label>
          <input id="agent-provider-model" required list="agent-provider-models" maxLength={160} value={draft.model}
            onChange={(event) => updateDraft({ model: event.target.value })} placeholder="填写模型 ID 或先获取模型列表" />
          <datalist id="agent-provider-models">
            {models.map((model) => <option key={model} value={model} />)}
          </datalist>
          <label htmlFor="agent-provider-key">API Key</label>
          <input id="agent-provider-key" required={requiresKey} type="password" autoComplete="new-password"
            maxLength={4096} value={draft.api_key} onChange={(event) => updateDraft({ api_key: event.target.value })}
            placeholder={requiresKey ? "粘贴该厂商的 API Key" : "留空可保留当前地址的密钥"} />
        </div>
        <p className="agent-provider-hint">{addressChanged
          ? "API 基础地址已变更，请重新填写 API Key。"
          : "密钥保存在运行工作台的电脑上。"}</p>
        <div className="agent-provider-actions">
          <button type="button" className="button light" disabled={testing || !draft.base_url.trim() || missingKey}
            onClick={() => void testProvider()}>
            {testing ? <LoaderCircle className="spinning" size={16} /> : <Wifi size={16} />}
            {testing ? "正在连接" : "测试连接并获取模型"}
          </button>
          <button type="submit" className="button primary"
            disabled={saving || loading || missingKey || !draft.name.trim() || !draft.base_url.trim() || !draft.model.trim()}>
            {saving ? <LoaderCircle className="spinning" size={16} /> : <Save size={16} />}
            保存并启用
          </button>
        </div>
        <p className="agent-provider-feedback" role="status" aria-live="polite">
          {feedback || (models.length ? `已获取 ${models.length} 个模型，可在模型 ID 输入框中选择。` : "")}
        </p>
        {catalog.providers.length > 0 && !catalog.active_provider_id && (
          <p className="agent-provider-not-active"><Circle size={14} /> 已保存的服务还未启用，训练页暂不可发送对话。</p>
        )}
      </form>
    </section>
  );
}
