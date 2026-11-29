import { useMemo, useState } from 'react';
import { agentProviderPresets } from '../../shared/agent-providers.mjs';
import { useApp } from '../app-context';
import { translateProviderName, useLocale } from '../i18n';
import type { AgentProvider } from '../types';
import { Button, Confirm, Modal, useToast } from '../ui';

type Api = AgentProvider['api'];
type Model = AgentProvider['models'][number];
type ProviderDraft = Pick<AgentProvider, 'presetId' | 'name' | 'api' | 'baseUrl' | 'modelsUrl' | 'auth' | 'models'>;

const apiNames: Record<Api, string> = {
  responses: 'OpenAI Responses', chat: 'Chat Completions', anthropic: 'Anthropic', gemini: 'Gemini',
};

/** Default model and providers, shown inline on the AI page. */
export function ModelSettings() {
  const { t } = useLocale();
  const { state } = useApp();
  const toast = useToast();
  const providers = state.agent.providers;
  const route = state.agent.route;
  const [editing, setEditing] = useState<AgentProvider | { presetId: string } | null>(null);
  const [busy, setBusy] = useState<'route' | 'test' | null>(null);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const provider = providers.find(item => item.id === route?.providerId);

  const credentialText = (item: AgentProvider) =>
    item.credential === 'saved' ? t('model.credSaved') : item.credential === 'environment' ? t('model.credEnv')
      : item.auth === 'none' ? t('model.credNone') : t('model.credMissing');

  const setRoute = async (value: string) => {
    if (!value) return;
    const [providerId, modelId] = JSON.parse(value) as [string, string];
    setBusy('route');
    setTest(null);
    try { await window.agenmobi.invoke('setAgentModel', { providerId, modelId }); }
    catch (error) { toast.error(error, t('model.switchFailed')); } finally { setBusy(null); }
  };
  const runTest = async () => {
    if (!route) return;
    setBusy('test');
    setTest({ ok: true, text: t('model.testing') });
    try {
      await window.agenmobi.invoke('testAgentModel', route);
      setTest({ ok: true, text: t('model.testPassed') });
    } catch (error) {
      setTest({ ok: false, text: error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : t('model.testFailed') });
    } finally { setBusy(null); }
  };

  return <div className="agent-model">
    <section className="block">
      <div className="row between"><h2>{t('model.defaultTitle')}</h2>
        {route && <Button size="sm" variant="secondary" loading={busy === 'test'} disabled={Boolean(busy)} onClick={() => void runTest()}>{t('model.testBtn')}</Button>}</div>
      {providers.some(item => item.models.length) ? <select aria-label={t('model.defaultAria')} className="agent-model-route"
        value={route ? JSON.stringify([route.providerId, route.modelId]) : ''} disabled={busy === 'route'}
        onChange={event => void setRoute(event.target.value)}>
        <option value="">{t('model.selectModel')}</option>
        {providers.map(item => <optgroup key={item.id} label={translateProviderName(item.presetId, item.name)}>
          {item.models.map(model => <option key={model.id} value={JSON.stringify([item.id, model.id])}>{model.name || model.id}</option>)}
        </optgroup>)}
      </select> : <p className="hint">{t('model.addProviderFirst')}</p>}
      {test ? <p className={test.ok ? 'hint' : 'tone-danger agent-small'}>{test.text}</p>
        : provider && provider.credential === 'missing' ? <p className="tone-warn agent-small">{t('model.missingKeyWarn', { name: translateProviderName(provider.presetId, provider.name) })}</p>
          : <p className="hint">{t('model.defaultDesc')}</p>}
    </section>

    <section className="block">
      <div className="row between"><h2>{t('model.providersTitle')}</h2><Button size="sm" variant="secondary" icon="plus" onClick={() => setEditing({ presetId: agentProviderPresets[0].id })}>{t('model.addProvider')}</Button></div>
      {providers.length ? <ul className="list">{providers.map(item => <li key={item.id} className="list-row">
        <span className="grow agent-row-text"><strong>{translateProviderName(item.presetId, item.name)}{item.id === route?.providerId && <span className="agent-chip">{t('model.defaultChip')}</span>}</strong>
          <span className="hint">{t('model.modelCount', { count: item.models.length })} · <span className={item.credential === 'missing' && item.auth !== 'none' ? 'tone-warn' : ''}>{credentialText(item)}</span></span></span>
        <Button size="sm" variant="ghost" onClick={() => setEditing(item)}>{t('common.edit')}</Button>
      </li>)}</ul> : <div className="agent-presets">
        <p className="hint">{t('model.choosePlatformStart')}</p>
        <div className="agent-preset-grid">{agentProviderPresets.filter(item => item.id !== 'custom').slice(0, 6).map(preset =>
          <button key={preset.id} type="button" onClick={() => setEditing({ presetId: preset.id })}>{translateProviderName(preset.id, preset.name)}</button>)}</div>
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
  return { presetId: preset.id, name: translateProviderName(preset.id, preset.name), api: preset.api, baseUrl: preset.baseUrl, modelsUrl: '', auth: preset.auth, models: [] };
}

export function ProviderEditor({ provider, presetId, onClose }: { provider?: AgentProvider; presetId?: string; onClose: () => void }) {
  const { t } = useLocale();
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
    update({ presetId: preset.id, name: preset.id === 'custom' ? '' : translateProviderName(preset.id, preset.name), api: preset.api, baseUrl: preset.baseUrl, modelsUrl: '', auth: preset.auth, models: [] });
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
      if (!models.length) toast.push({ tone: 'warn', title: t('model.noModelsFound'), detail: t('model.noModelsDetail') });
    } catch (error) { toast.error(error, t('model.fetchFailed')); } finally { setBusy(null); }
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
      toast.success(provider ? t('model.providerUpdated') : t('model.providerAdded'));
      onClose();
    } catch (error) { toast.error(error, t('common.saveFailed')); } finally { setBusy(null); }
  };

  if (deleting && provider) return <Confirm title={t('model.removeProviderTitle', { name: translateProviderName(provider.presetId, provider.name) })} danger confirmLabel={t('common.remove')}
    body={<p>{t('model.removeProviderBody')}</p>} onClose={() => setDeleting(false)}
    onConfirm={async () => {
      try { await window.agenmobi.invoke('deleteAgentProvider', { providerId: provider.id }); toast.success(t('model.providerRemoved')); onClose(); }
      catch (error) { toast.error(error, t('common.removeFailed')); }
    }} />;

  const extra = draft.models.filter(model => !catalog.some(item => item.id === model.id));
  return <Modal title={provider ? t('model.editProviderTitle', { name: translateProviderName(provider.presetId, provider.name) }) : t('model.addProviderTitle')} onClose={onClose} width={560}
    footer={<>
      {provider && <Button variant="ghost" className="danger-text" disabled={Boolean(busy)} onClick={() => setDeleting(true)}>{t('common.remove')}</Button>}
      <span className="grow" />
      <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" loading={busy === 'save'} disabled={Boolean(busy) || !valid} onClick={() => void save()}>{t('common.save')}</Button>
    </>}>
    <div className="agent-form">
      {!provider && <div className="agent-field-block"><span className="agent-label">{t('model.platform')}</span>
        <div className="agent-preset-grid">{agentProviderPresets.map(preset => <button key={preset.id} type="button"
          className={draft.presetId === preset.id ? 'on' : ''} aria-pressed={draft.presetId === preset.id} onClick={() => selectPreset(preset.id)}>{translateProviderName(preset.id, preset.name)}</button>)}</div>
      </div>}

      {!local && <label>API Key
        <input type="password" value={apiKey} autoComplete="off" spellCheck={false}
          onChange={event => { setApiKey(event.target.value); setClearKey(false); }}
          placeholder={provider?.credential === 'saved' ? t('model.apiKeySavedPlaceholder') : provider?.credential === 'environment' ? t('model.apiKeyEnvPlaceholder') : t('model.apiKeyPastePlaceholder')} />
        {provider && draft.baseUrl.trim() !== provider.baseUrl && <span className="hint">{t('model.reenterKeyHint')}</span>}
        {provider?.credential === 'saved' && <span className="agent-inline-check"><input type="checkbox" checked={clearKey}
          onChange={event => { setClearKey(event.target.checked); if (event.target.checked) setApiKey(''); }} />{t('model.clearKey')}</span>}
      </label>}
      {local && <p className="hint">{t('model.localNoKeyHint', { name: draft.name || t('model.localServiceFallback') })}</p>}

      <div className="agent-field-block">
        <div className="row between"><span className="agent-label">{t('model.modelsLabel')} <span className="hint">{t('model.selectedCount', { count: draft.models.length })}</span></span>
          <Button size="sm" variant="secondary" loading={busy === 'fetch'} disabled={Boolean(busy)} onClick={() => void fetchModels()}>{t('model.fetchModels')}</Button></div>
        <div className="agent-models-box">
          {catalog.length > 10 && <input className="agent-models-search" aria-label={t('model.searchModelsAria')} value={query} onChange={event => setQuery(event.target.value)} placeholder={t('model.searchModelsPlaceholder', { count: catalog.length })} />}
          {catalog.length > 0 && <div className="agent-models-catalog">
            {visible.map(model => <label key={model.id}><input type="checkbox" checked={draft.models.some(item => item.id === model.id)} onChange={() => toggle(model)} />
              <span className="grow">{model.name || model.id}</span>{model.name !== model.id && <small>{model.id}</small>}</label>)}
            {!visible.length && <p className="hint">{t('model.noMatchingModels')}</p>}
          </div>}
          {extra.map(model => <div key={model.id} className="agent-models-picked"><span className="grow">{model.name || model.id}</span>
            <Button size="sm" variant="ghost" icon="close" aria-label={t('model.removeModelAria', { id: model.id })} onClick={() => toggle(model)} /></div>)}
          {!catalog.length && !draft.models.length && <p className="hint">{t('model.fetchHint')}</p>}
          <div className="agent-models-manual"><input aria-label={t('model.modelIdAria')} value={manual} maxLength={250} onChange={event => setManual(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addManual(); } }} placeholder={t('model.manualModelPlaceholder')} />
            <Button size="sm" variant="secondary" disabled={!manual.trim()} onClick={addManual}>{t('common.add')}</Button></div>
        </div>
      </div>

      <button type="button" className="agent-disclosure" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>{advanced ? '▾' : '▸'} {t('model.advanced')}</button>
      {advanced && <div className="agent-advanced">
        <label>{t('editors.name')}<input value={draft.name} maxLength={120} onChange={event => update({ name: event.target.value })} placeholder={t('model.providerNamePlaceholder')} /></label>
        <label>Base URL<input value={draft.baseUrl} onChange={event => update({ baseUrl: event.target.value })} placeholder="https://api.example.com/v1" spellCheck={false} /></label>
        <div className="agent-form-row">
          <label>{t('model.apiProtocol')}<select value={draft.api} onChange={event => update({ api: event.target.value as Api })}>
            {Object.entries(apiNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>{t('model.auth')}<select value={draft.auth} onChange={event => { update({ auth: event.target.value as AgentProvider['auth'] }); setApiKey(''); setClearKey(false); }}>
            <option value="key">{t('model.authKey')}</option><option value="none">{t('model.authNone')}</option>
          </select></label>
        </div>
        <label><span>{t('model.modelsUrl')} <span className="hint">{t('common.optional')}</span></span><input value={draft.modelsUrl} onChange={event => update({ modelsUrl: event.target.value })} placeholder={t('model.modelsUrlPlaceholder')} spellCheck={false} /></label>
      </div>}
    </div>
  </Modal>;
}
