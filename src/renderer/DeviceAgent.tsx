import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useApp } from './app-context';
import { AutoTextarea, Button, Confirm, Menu, Modal, useToast } from './ui';
import { Icon } from './icons';
import { timeAgo } from './text';
import { fillTemplate, templateVariables, workflowText } from '../shared/agent-template.mjs';
import { ScheduleEditor, TemplateEditor, VariableFields } from './agent/editors';
import { isMac, runLabel, runTone, sourceText } from './agent/shared';
import { ScheduleList, sortTemplates } from './agent/lists';
import { Answers, Attachments, ConfirmBox, PlanCard, Steps } from './agent/RunDetails';
import { VarText } from './agent/WorkflowFlow';
import type { AgentPromptTemplate, AgentSchedule, DeviceAgentRun } from './types';
import './styles/agent.css';

export function DeviceAgent({ deviceId, available, unavailableReason, canSchedule = available }: {
  deviceId: string;
  available: boolean;
  unavailableReason?: string;
  canSchedule?: boolean;
}) {
  const { state, openAi, openSettings } = useApp();
  const toast = useToast();
  const [prompt, setPrompt] = useState('');
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [variables, setVariables] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState<string | null>(null);
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [files, setFiles] = useState<{ selectionId: string; labels: string[] } | null>(null);
  const submitPending = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const templates = state.deviceAgent.templates;
  const runs = state.deviceAgent.runs.filter(run => run.deviceId === deviceId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const active = runs.find(run => run.status === 'running' || run.status === 'queued' || Boolean(run.confirmation));
  const schedules = state.deviceAgent.schedules.filter(schedule => schedule.deviceId === deviceId);
  const configured = state.agent.ready;
  const provider = state.agent.providers.find(item => item.id === state.agent.route?.providerId);
  const model = provider?.models.find(item => item.id === state.agent.route?.modelId);
  const selectedTemplate = templates.find(item => item.id === templateId);
  const presetNeedsVideo = Boolean(selectedTemplate?.builtIn);
  const videoAttached = files?.labels.filter(label => /\.mp4$/i.test(label)).length === 1;
  const android = state.devices.find(device => device.id === deviceId)?.platform !== 'ios';
  const names = templateVariables(prompt);
  const { prompt: filled, missing } = fillTemplate(prompt, variables);
  const canSubmit = available && configured && !submitting && !active && Boolean(prompt.trim()) && !missing.length
    && (!presetNeedsVideo || (android && videoAttached));

  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [deviceId, runs.length, runs.at(-1)?.message, runs.at(-1)?.status]);

  const useText = (text: string, template?: AgentPromptTemplate) => {
    setPrompt(text);
    setTemplateId(template?.id ?? null);
    setVariables({});
    setPicker(false);
    requestAnimationFrame(() => input.current?.focus());
  };

  const chooseFiles = async () => {
    try {
      const next = await window.agenmobi.invoke<{ selectionId: string; labels: string[] } | null>('chooseFiles', { kind: 'attachments' });
      if (next) setFiles(next);
    } catch (error) { toast.error(error); }
  };
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSubmit || submitPending.current) return;
    submitPending.current = true;
    setSubmitting(true);
    try {
      const template = templates.find(item => item.id === templateId && workflowText(item) === prompt);
      await window.agenmobi.invoke('startDeviceAgent', { deviceId, prompt: filled.trim(), ...(template ? { templateId: template.id } : {}),
        ...(template ? { variables } : {}),
        ...(files ? { selectionId: files.selectionId } : {}) });
      setFiles(null);
      setPrompt('');
      setTemplateId(null);
      setVariables({});
    } catch (error) { toast.error(error, '任务未开始'); }
    finally { submitPending.current = false; setSubmitting(false); }
  };
  const act = async (run: DeviceAgentRun, name: string, payload: unknown, failure: string) => {
    if (acting) return;
    setActing(run.id);
    try { await window.agenmobi.invoke(name, payload); } catch (error) { toast.error(error, failure); } finally { setActing(null); }
  };

  return <div className="device-agent">
    <div className="device-agent-bar">
      <button type="button" className={`agent-model-pill${configured ? '' : ' warn'}`} onClick={() => openSettings('model')} title="更换模型">
        {configured && model ? <><span className="dot dot-live" />{model.name || model.id}</> : <><Icon name="alert" size={13} />未设置模型</>}
      </button>
      <span className="grow" />
      <Button size="sm" variant="ghost" icon="jobs" disabled={!canSchedule} onClick={() => setSchedulesOpen(true)}
        title="这台设备的定时任务">{schedules.length ? `定时 ${schedules.length}` : '定时'}</Button>
      <Menu items={[
        { label: '管理工作流', icon: 'ai', onSelect: () => openAi('templates') },
        { label: '清空对话', icon: 'trash', danger: true, disabled: !runs.some(run => run !== active), onSelect: () => setClearing(true) },
      ]} />
    </div>

    <div className="device-agent-history" role="log" aria-label="设备 AI 对话">
      {runs.length ? runs.map(run => {
        const template = templates.find(item => item.id === run.templateId);
        const finished = !['running', 'queued'].includes(run.status) && !run.confirmation;
        return <article key={run.id} className="chat-turn">
          <div className="chat-user">
            {run.source !== 'chat' && <span className="chat-source">{sourceText[run.source]}{template ? ` · ${template.name}` : ''}</span>}
            <div className="chat-bubble">{template && run.source === 'chat' ? <><span className="chat-workflow"><Icon name="flow" size={12} />{template.name}</span>
              <span className="chat-bubble-text clamp">{run.prompt}</span></> : run.prompt}
              <Attachments run={run} /></div>
          </div>
          <div className="chat-ai">
            <span className={`chat-avatar${run.status === 'running' ? ' busy' : ''}`}><Icon name="ai" size={13} /></span>
            <div className="chat-card">
              <div className="chat-card-head">
                <span className={`agent-status ${runTone(run.status)}`}>
                  {run.status === 'running' && <span className="spinner" aria-hidden="true" />}{runLabel(run)}</span>
                <span className="hint">{timeAgo(run.createdAt)}</span>
              </div>
              {run.message && <p className="chat-text">{run.message}</p>}
              <PlanCard run={run} />
              <ConfirmBox run={run} />
              <Answers run={run} />
              <Steps run={run} />
              {run.checkpoint && <div className="chat-notice">
                <Icon name="info" size={13} />停在「{run.checkpoint.page}」。下一步，{run.checkpoint.next}
              </div>}
              {run.checkpoint?.resumable && finished && <div className="row end">
                <Button size="sm" variant="secondary" loading={acting === run.id} disabled={!available || Boolean(active)}
                  onClick={() => void act(run, 'resumeDeviceAgent', { deviceId, id: run.id }, '继续失败')}>继续</Button>
              </div>}
              {(run.status === 'running' || run.status === 'queued') && <div className="row end">
                <Button size="sm" variant="ghost" icon="stop" loading={acting === run.id} onClick={() => void act(run, 'cancelDeviceAgent', { id: run.id }, '取消失败')}>{run.status === 'queued' ? '移出队列' : '停止'}</Button>
              </div>}
            </div>
          </div>
          {finished && !template?.builtIn && !run.checkpoint && <div className="chat-actions">
            <button type="button" onClick={() => useText(run.prompt)}><Icon name="refresh" size={12} />再次发送</button>
            {!run.templateId && <button type="button" onClick={() => setSavingTemplate(run.prompt)}><Icon name="flow" size={12} />存为工作流</button>}
          </div>}
        </article>;
      }) : <div className="chat-empty">
        <span className="chat-empty-icon"><Icon name="ai" size={22} /></span>
        <h3>让 AI 操作这台手机</h3>
        <p>说出想完成的事，AI 会看着屏幕一步步操作，有风险的动作会先问你。也可以让它按某个工作流做，或者把操作整理成新的工作流。</p>
        {templates.length > 0 && <div className="chat-suggest">{sortTemplates(templates).slice(0, 4).map(template =>
          <button key={template.id} type="button" disabled={!configured} onClick={() => useText(workflowText(template), template)}>
            <Icon name="flow" size={14} />
            <span className="grow"><strong>{template.name}</strong>
              <span><VarText text={template.description || (template.steps.length ? `${template.steps.length} 个步骤` : template.prompt)} /></span></span>
            <Icon name="chevronRight" size={14} className="chat-suggest-go" />
          </button>)}</div>}
      </div>}
      <div ref={bottom} />
    </div>

    <form className="device-agent-compose" onSubmit={event => void submit(event)}>
      {!configured ? <div className="chat-notice warn"><Icon name="alert" size={13} />还没有可用的模型。<button type="button" className="link" onClick={() => openSettings('model')}>去设置</button></div>
        : !available ? <p className="chat-notice"><Icon name="info" size={13} />{unavailableReason ?? '设备当前不可用'}</p>
          : active && <p className="chat-notice"><span className="spinner" aria-hidden="true" />等当前任务结束后再发送新的要求</p>}
      <div className={`composer${configured ? '' : ' disabled'}`}>
        {templateId && <div className="composer-chips"><span className="composer-chip"><Icon name="flow" size={12} />
          {templates.find(item => item.id === templateId)?.name ?? '工作流'}
          <button type="button" aria-label="不使用工作流" onClick={() => setTemplateId(null)}><Icon name="close" size={11} /></button></span></div>}
        <VariableFields names={names} values={variables} onChange={setVariables} compact multiline={presetNeedsVideo ? '正文' : undefined} />
        {files && <div className="composer-chips">
          {files.labels.map(label => <span key={label} className="composer-chip"><Icon name="file" size={12} />{label}</span>)}
          <button type="button" className="link agent-small" onClick={() => setFiles(null)}>移除</button>
        </div>}
        {presetNeedsVideo && <p className="hint">请附加一个 MP4 视频，使用已连接的 Android 手机运行。</p>}
        <AutoTextarea ref={input} value={prompt} maxLength={8000} maxHeight={200} disabled={!configured}
          placeholder={active ? 'AI 正在操作…' : '想让 AI 在这台手机上做什么？'}
          onChange={event => setPrompt(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit(); } }} />
        <div className="composer-bar">
          <div className="menu">
            <button type="button" className="composer-tool" aria-expanded={picker} onClick={() => setPicker(!picker)} title="选择工作流">
              <Icon name="flow" size={15} /><span>工作流</span></button>
            {picker && <TemplatePicker templates={templates} prompt={prompt} onPick={template => useText(workflowText(template), template)}
              onSave={() => { setPicker(false); setSavingTemplate(prompt); }} onManage={() => openAi('templates')} onClose={() => setPicker(false)} />}
          </div>
          <button type="button" className="composer-tool" aria-label="添加附件" title={presetNeedsVideo ? '添加 MP4 视频' : '添加文件：图片、HTML、文本等。链接可以直接写在要求里。'}
            disabled={!configured} onClick={() => void chooseFiles()}><Icon name="attach" size={15} /></button>
          <span className="grow" />
          <span className="composer-hint">{isMac() ? '⌘' : 'Ctrl+'}↵</span>
          <button type="submit" className="composer-send" disabled={!canSubmit} aria-label="发送" title={`${isMac() ? '⌘' : 'Ctrl+'}Enter 发送`}>
            {submitting ? <span className="spinner" /> : <Icon name="send" size={14} />}</button>
        </div>
      </div>
    </form>

    {savingTemplate !== null && <TemplateEditor template={null} initialPrompt={savingTemplate} onClose={() => setSavingTemplate(null)} />}
    {schedulesOpen && <DeviceSchedules deviceId={deviceId} schedules={schedules} onClose={() => setSchedulesOpen(false)} />}
    {clearing && <Confirm title="清空这台设备的 AI 对话？" confirmLabel="清空" danger onClose={() => setClearing(false)}
      body={<p>进行中的任务不受影响。之后的对话不会再参考这些记录。</p>}
      onConfirm={async () => {
        try { await window.agenmobi.invoke('clearDeviceAgentHistory', { deviceId }); } catch (error) { toast.error(error); }
      }} />}
  </div>;
}

function TemplatePicker({ templates, prompt, onPick, onSave, onManage, onClose }: {
  templates: AgentPromptTemplate[];
  prompt: string;
  onPick: (template: AgentPromptTemplate) => void;
  onSave: () => void;
  onManage: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (event: MouseEvent) => { if (!ref.current?.parentElement?.contains(event.target as Node)) onClose(); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key, true); };
  }, [onClose]);
  const term = query.trim().toLowerCase();
  const list = sortTemplates(templates).filter(item => !term || `${item.name} ${item.description} ${item.prompt}`.toLowerCase().includes(term));
  return <div className="menu-pop agent-picker" ref={ref} role="dialog" aria-label="选择工作流">
    {templates.length > 6 && <input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索工作流" aria-label="搜索工作流" />}
    <div className="agent-picker-list">
      {list.map(template => <button key={template.id} type="button" onClick={() => onPick(template)} title={workflowText(template)}>
        <strong>{template.name}</strong><span>{template.description || (template.steps.length ? `${template.steps.length} 个步骤` : template.prompt)}</span>
      </button>)}
      {!templates.length && <p className="hint">还没有工作流。写好要求后可以存为工作流。</p>}
      {templates.length > 0 && !list.length && <p className="hint">没有匹配的工作流</p>}
    </div>
    <div className="agent-picker-foot">
      <button type="button" disabled={!prompt.trim()} onClick={onSave}><Icon name="plus" size={14} />把当前内容存为工作流</button>
      <button type="button" onClick={onManage}><Icon name="chevronRight" size={14} />管理工作流</button>
    </div>
  </div>;
}

function DeviceSchedules({ deviceId, schedules, onClose }: { deviceId: string; schedules: AgentSchedule[]; onClose: () => void }) {
  const { state } = useApp();
  const [editing, setEditing] = useState<AgentSchedule | 'new' | null>(null);
  if (editing) return <ScheduleEditor schedule={editing === 'new' ? null : editing} deviceId={deviceId} onClose={() => setEditing(null)} />;
  return <Modal title="这台设备的定时任务" subtitle="按电脑本地时间执行，AgenMobi 需要保持打开。" onClose={onClose} width={520}
    footer={<><Button variant="ghost" onClick={onClose}>完成</Button>
      <Button variant="primary" icon="plus" disabled={!state.deviceAgent.templates.length} onClick={() => setEditing('new')}>添加</Button></>}>
    {schedules.length ? <ScheduleList schedules={schedules} onEdit={setEditing} showDevice={false} />
      : <p className="hint">{state.deviceAgent.templates.length ? '还没有定时任务。选一个工作流，设定每天或每周的时间即可。' : '定时任务基于工作流。先在对话里把要求存为工作流，再回来添加。'}</p>}
  </Modal>;
}
