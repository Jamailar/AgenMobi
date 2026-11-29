import { useMemo, useState } from 'react';
import { agentProviderPresets } from '../../shared/agent-providers.mjs';
import { useApp } from '../app-context';
import type { AgentProvider } from '../types';
import { Button, Confirm, Modal, useToast } from '../ui';

type Api = AgentProvider['api'];
type Model = AgentProvider['models'][number];
type ProviderDraft = Pick<AgentProvider, 'presetId' | 'name' | 'api' | 'baseUrl' | 'modelsUrl' | 'auth' | 'models'>;

const apiNames: Record<Api, string> = {
  responses: 'OpenAI Responses', chat: 'Chat Completions', anthropic: 'Anthropic', gemini: 'Gemini',
};

function credentialText(provider: AgentProvider) {
  return provider.credential === 'saved' ? '密钥已保存' : provider.credential === 'environment' ? '使用环境变量'
    : provider.auth === 'none' ? '无需密钥' : '缺少密钥';
}

/** Default model and providers, shown inline on the AI page. */
export function ModelSettings() {
  const { state } = useApp();
  const toast = useToast();
  const providers = state.agent.providers;
  const route = state.agent.route;
  const [editing, setEditing] = useState<AgentProvider | { presetId: string } | null>(null);
  const [busy, setBusy] = useState<'route' | 'test' | null>(null);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const provider = providers.find(item => item.id === route?.providerId);

  const setRoute = async (value: string) => {
    if (!value) return;
    const [providerId, modelId] = JSON.parse(value) as [string, string];
    setBusy('route');
    setTest(null);
    try { await window.agenmobi.invoke('setAgentModel', { providerId, modelId }); }
    catch (error) { toast.error(error, '切换模型失败'); } finally { setBusy(null); }
  };
  const runTest = async () => {
    if (!route) return;
    setBusy('test');
    setTest({ ok: true, text: '正在测试看图和调用工具…' });
    try {
      await window.agenmobi.invoke('testAgentModel', route);
      setTest({ ok: true, text: '测试通过，可以看图并调用工具' });
    } catch (error) {
      setTest({ ok: false, text: error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '测试失败' });
    } finally { setBusy(null); }
  };

  return <div className="agent-model">
    <section className="block">
      <div className="row between"><h2>默认模型</h2>
        {route && <Button size="sm" variant="secondary" loading={busy === 'test'} disabled={Boolean(busy)} onClick={() => void runTest()}>测试</Button>}</div>
      {providers.some(item => item.models.length) ? <select aria-label="默认模型" className="agent-model-route"
        value={route ? JSON.stringify([route.providerId, route.modelId]) : ''} disabled={busy === 'route'}
        onChange={event => void setRoute(event.target.value)}>
        <option value="">选择模型</option>
        {providers.map(item => <optgroup key={item.id} label={item.name}>
          {item.models.map(model => <option key={model.id} value={JSON.stringify([item.id, model.id])}>{model.name || model.id}</option>)}
        </optgroup>)}
      </select> : <p className="hint">先添加一个模型供应商。</p>}
      {test ? <p className={test.ok ? 'hint' : 'tone-danger agent-small'}>{test.text}</p>
        : provider && provider.credential === 'missing' ? <p className="tone-warn agent-small">「{provider.name}」还没有 API Key，点下方的「编辑」补上。</p>
          : <p className="hint">设备 AI、定时任务和发布任务都用这个模型。它需要能看图，并支持工具调用。</p>}
    </section>

    <section className="block">
      <div className="row between"><h2>供应商</h2><Button size="sm" variant="secondary" icon="plus" onClick={() => setEditing({ presetId: agentProviderPresets[0].id })}>添加供应商</Button></div>
      {providers.length ? <ul className="list">{providers.map(item => <li key={item.id} className="list-row">
        <span className="grow agent-row-text"><strong>{item.name}{item.id === route?.providerId && <span className="agent-chip">默认</span>}</strong>
          <span className="hint">{item.models.length} 个模型 · <span className={item.credential === 'missing' && item.auth !== 'none' ? 'tone-warn' : ''}>{credentialText(item)}</span></span></span>
        <Button size="sm" variant="ghost" onClick={() => setEditing(item)}>编辑</Button>
      </li>)}</ul> : <div className="agent-presets">
        <p className="hint">选择一个平台开始：</p>
        <div className="agent-preset-grid">{agentProviderPresets.filter(item => item.id !== 'custom').slice(0, 6).map(preset =>
          <button key={preset.id} type="button" onClick={() => setEditing({ presetId: preset.id })}>{preset.name}</button>)}</div>
      </div>}
    </section>
    {editing && <ProviderEditor provider={'id' in editing ? editing : undefined} presetId={'id' in editing ? undefined : editing.presetId} onClose={() => setEditing(null)} />}
  </div>;
}

function draftFor(provider?: AgentProvider, presetId?: string): ProviderDraft {
  if (provider) return {
    presetId: provider.presetId, name: provider.name, api: provider.api, baseUrl: provider.baseUrl,
    modelsUrl: provider.modelsUrl, auth: provider.auth, models: [...provider.models],
  };
  const preset = agentProviderPresets.find(item => item.id === presetId) ?? agentProviderPresets[0];
  return { presetId: preset.id, name: preset.name, api: preset.api, baseUrl: preset.baseUrl, modelsUrl: '', auth: preset.auth, models: [] };
}

export function ProviderEditor({ provider, presetId, onClose }: { provider?: AgentProvider; presetId?: string; onClose: () => void }) {
  const toast = useToast();
  const [draft, setDraft] = useState<ProviderDraft>(() => draftFor(provider, presetId));
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [advanced, setAdvanced] = useState(draft.presetId === 'custom');
  const [busy, setBusy] = useState<'save' | 'fetch' | null>(null);
  const [catalog, setCatalog] = useState<Model[]>([]);
  const [query, setQuery] = useState('');
  const [manual, setManual] = useState('');
  const [deleting, setDeleting] = useState(false);
  const update = (patch: Partial<ProviderDraft>) => setDraft(current => ({ ...current, ...patch }));
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (term ? catalog.filter(model => `${model.name} ${model.id}`.toLowerCase().includes(term)) : catalog).slice(0, 150);
  }, [catalog, query]);
  const local = draft.auth === 'none';
  const selectPreset = (id: string) => {
    const preset = agentProviderPresets.find(item => item.id === id);
    if (!preset) return;
    update({ presetId: preset.id, name: preset.id === 'custom' ? '' : preset.name, api: preset.api, baseUrl: preset.baseUrl, modelsUrl: '', auth: preset.auth, models: [] });
    setCatalog([]); setQuery(''); setApiKey(''); setClearKey(false);
    setAdvanced(preset.id === 'custom');
  };
  const credentials = () => draft.auth === 'none' ? {} : apiKey.trim() ? { apiKey: apiKey.trim() } : clearKey ? { apiKey: null } : {};
  const fetchModels = async () => {
    if (!draft.baseUrl.trim()) { setAdvanced(true); return; }
    setBusy('fetch');
    try {
      const models = await window.agenmobi.invoke<Model[]>('fetchAgentModels', {
        ...(provider ? { providerId: provider.id } : {}), presetId: draft.presetId, api: draft.api, baseUrl: draft.baseUrl.trim(),
        modelsUrl: draft.modelsUrl.trim(), auth: draft.auth, ...credentials(),
      });
      setCatalog(models);
      setQuery('');
      if (!draft.models.length && models.length <= 8) update({ models });
      if (!models.length) toast.push({ tone: 'warn', title: '没有读到模型', detail: '可以在下方手动填写模型 ID' });
    } catch (error) { toast.error(error, '读取模型失败'); } finally { setBusy(null); }
  };
  const toggle = (model: Model) => update({ models: draft.models.some(item => item.id === model.id)
    ? draft.models.filter(item => item.id !== model.id) : [...draft.models, model] });
  const addManual = () => {
    const id = manual.trim();
    if (!id || draft.models.length >= 500 || draft.models.some(model => model.id === id)) return;
    update({ models: [...draft.models, { id, name: id }] });
    setManual('');
  };
  const valid = Boolean(draft.name.trim() && draft.baseUrl.trim() && draft.models.length);
  const save = async () => {
    if (!valid) return;
    setBusy('save');
    try {
      await window.agenmobi.invoke('saveAgentProvider', {
        ...(provider ? { id: provider.id } : {}), presetId: draft.presetId, name: draft.name.trim(),
        api: draft.api, baseUrl: draft.baseUrl.trim(), modelsUrl: draft.modelsUrl.trim(), auth: draft.auth, ...credentials(), models: draft.models,
      });
      toast.success(provider ? '供应商已更新' : '供应商已添加');
      onClose();
    } catch (error) { toast.error(error, '保存失败'); } finally { setBusy(null); }
  };

  if (deleting && provider) return <Confirm title={`移除「${provider.name}」？`} danger confirmLabel="移除"
    body={<p>这会移除该供应商的模型和已保存的密钥。</p>} onClose={() => setDeleting(false)}
    onConfirm={async () => {
      try { await window.agenmobi.invoke('deleteAgentProvider', { providerId: provider.id }); toast.success('供应商已移除'); onClose(); }
      catch (error) { toast.error(error, '移除失败'); }
    }} />;

  const extra = draft.models.filter(model => !catalog.some(item => item.id === model.id));
  return <Modal title={provider ? `编辑 ${provider.name}` : '添加供应商'} onClose={onClose} width={560}
    footer={<>
      {provider && <Button variant="ghost" className="danger-text" disabled={Boolean(busy)} onClick={() => setDeleting(true)}>移除</Button>}
      <span className="grow" />
      <Button variant="ghost" onClick={onClose}>取消</Button>
      <Button variant="primary" loading={busy === 'save'} disabled={Boolean(busy) || !valid} onClick={() => void save()}>保存</Button>
    </>}>
    <div className="agent-form">
      {!provider && <div className="agent-field-block"><span className="agent-label">平台</span>
        <div className="agent-preset-grid">{agentProviderPresets.map(preset => <button key={preset.id} type="button"
          className={draft.presetId === preset.id ? 'on' : ''} aria-pressed={draft.presetId === preset.id} onClick={() => selectPreset(preset.id)}>{preset.name}</button>)}</div>
      </div>}

      {!local && <label>API Key
        <input type="password" value={apiKey} autoComplete="off" spellCheck={false}
          onChange={event => { setApiKey(event.target.value); setClearKey(false); }}
          placeholder={provider?.credential === 'saved' ? '已保存，留空表示不修改' : provider?.credential === 'environment' ? '正在使用环境变量，留空表示不修改' : '粘贴 API Key'} />
        {provider && draft.baseUrl.trim() !== provider.baseUrl && <span className="hint">更换地址后需要重新输入 API Key。</span>}
        {provider?.credential === 'saved' && <span className="agent-inline-check"><input type="checkbox" checked={clearKey}
          onChange={event => { setClearKey(event.target.checked); if (event.target.checked) setApiKey(''); }} />清除已保存的密钥</span>}
      </label>}
      {local && <p className="hint">本机模型无需密钥。请先在这台 Mac 上启动 {draft.name || '模型服务'}。</p>}

      <div className="agent-field-block">
        <div className="row between"><span className="agent-label">模型 <span className="hint">已选 {draft.models.length} 个</span></span>
          <Button size="sm" variant="secondary" loading={busy === 'fetch'} disabled={Boolean(busy)} onClick={() => void fetchModels()}>读取模型列表</Button></div>
        <div className="agent-models-box">
          {catalog.length > 10 && <input className="agent-models-search" aria-label="搜索模型" value={query} onChange={event => setQuery(event.target.value)} placeholder={`搜索 ${catalog.length} 个模型`} />}
          {catalog.length > 0 && <div className="agent-models-catalog">
            {visible.map(model => <label key={model.id}><input type="checkbox" checked={draft.models.some(item => item.id === model.id)} onChange={() => toggle(model)} />
              <span className="grow">{model.name || model.id}</span>{model.name !== model.id && <small>{model.id}</small>}</label>)}
            {!visible.length && <p className="hint">没有匹配的模型</p>}
          </div>}
          {extra.map(model => <div key={model.id} className="agent-models-picked"><span className="grow">{model.name || model.id}</span>
            <Button size="sm" variant="ghost" icon="close" aria-label={`移除 ${model.id}`} onClick={() => toggle(model)} /></div>)}
          {!catalog.length && !draft.models.length && <p className="hint">填好密钥后点「读取模型列表」，或在下面手动填写模型 ID。</p>}
          <div className="agent-models-manual"><input aria-label="模型 ID" value={manual} maxLength={250} onChange={event => setManual(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addManual(); } }} placeholder="手动添加模型 ID" />
            <Button size="sm" variant="secondary" disabled={!manual.trim()} onClick={addManual}>添加</Button></div>
        </div>
      </div>

      <button type="button" className="agent-disclosure" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>{advanced ? '▾' : '▸'} 高级设置</button>
      {advanced && <div className="agent-advanced">
        <label>名称<input value={draft.name} maxLength={120} onChange={event => update({ name: event.target.value })} placeholder="供应商名称" /></label>
        <label>Base URL<input value={draft.baseUrl} onChange={event => update({ baseUrl: event.target.value })} placeholder="https://api.example.com/v1" spellCheck={false} /></label>
        <div className="agent-form-row">
          <label>API 协议<select value={draft.api} onChange={event => update({ api: event.target.value as Api })}>
            {Object.entries(apiNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>鉴权<select value={draft.auth} onChange={event => { update({ auth: event.target.value as AgentProvider['auth'] }); setApiKey(''); setClearKey(false); }}>
            <option value="key">API Key</option><option value="none">无需密钥</option>
          </select></label>
        </div>
        <label><span>模型列表地址 <span className="hint">选填</span></span><input value={draft.modelsUrl} onChange={event => update({ modelsUrl: event.target.value })} placeholder="留空使用 Base URL/models" spellCheck={false} /></label>
      </div>}
    </div>
  </Modal>;
}
