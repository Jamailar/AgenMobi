import { useMemo, useRef, useState, type FormEvent } from 'react';
import { useApp } from '../app-context';
import { Button, Confirm, Empty, Menu, Modal, Switch, useTabIndicator, useToast } from '../ui';
import { Icon } from '../icons';
import { deviceSubtitle, statusText, timeAgo } from '../text';
import { platformOf } from '../../shared/platforms.mjs';
import type { Account, AgentPromptTemplate, AgentSchedule, AiTab, Device, DeviceAgentRun, PublishTask, PublishTaskStatus } from '../types';
import { BackHome } from './BackHome';
import { ConfirmBox, PlanCard } from '../agent/RunDetails';
import { JobsList } from './Jobs';
import { VarText } from '../agent/WorkflowFlow';
import { workflowText } from '../../shared/agent-template.mjs';
import { RunModal, ScheduleEditor, TemplateEditor } from '../agent/editors';
import { ScheduleList, sortTemplates } from '../agent/lists';
import { deviceName, runLabel, runTone, sourceText } from '../agent/shared';
import '../styles/agent.css';

const tools = [
  ['list_workflows', '列出工作流及其步骤、变量和默认设备'],
  ['run_workflow', '定向运行工作流：指定设备或账号，带上本次输入、文件和链接'],
  ['get_workflow_run', '查询工作流运行的状态和结果'],
  ['respond_workflow_run', '回答 AI 的提问，或批准、拒绝计划'],
  ['resume_workflow_run', '恢复原任务并重新核对手机画面'],
  ['list_workflow_run_events', '读取任务事件和通知投递状态'],
  ['list_workflow_runs', '列出最近的工作流运行'],
  ['cancel_workflow_run', '停止工作流运行'],
  ['submit_publish_task', '交给内置 Agent 发布'],
  ['get_publish_task', '查询发布任务'],
  ['cancel_publish_task', '取消发布任务'],
  ['list_devices', '列出设备'],
  ['list_accounts', '列出各平台账号及所在设备'],
  ['get_screen', '截图并取得 snapshotId'],
  ['tap', '点击'],
  ['long_press', '长按'],
  ['swipe', '滑动'],
  ['type_text', '输入文字'],
  ['press_key', '主页、返回、回车'],
  ['launch_app', '按包名打开应用'],
  ['list_apps', '列出可打开的应用'],
  ['send_images', '把本机图片传到指定手机的相册'],
  ['get_job', '查询传图任务和每张图片的状态'],
  ['retry_job', '重试传图任务中可重试的失败条目'],
] as const;

const publishStatus: Record<PublishTaskStatus, string> = {
  running: '执行中', published: '已发布', blocked: '需要处理', unknown: '待核对', cancelled: '已取消', failed: '失败',
};

const tabs: { id: AiTab; label: string }[] = [
  { id: 'templates', label: '工作流' }, { id: 'schedules', label: '定时' }, { id: 'activity', label: '记录' },
];

type RunDialog = { templateId?: string; deviceIds?: string[] };

export function AiPage() {
  const { state, aiTab, openAi, openSettings } = useApp();
  const tabsRef = useTabIndicator<HTMLDivElement>();
  const [runDialog, setRunDialog] = useState<RunDialog | null>(null);
  const [scheduleDialog, setScheduleDialog] = useState<{ schedule: AgentSchedule | null; templateId?: string } | null>(null);
  const [templateDialog, setTemplateDialog] = useState<{ template: AgentPromptTemplate | null } | null>(null);
  const [publishing, setPublishing] = useState(false);
  const provider = state.agent.providers.find(item => item.id === state.agent.route?.providerId);
  const model = provider?.models.find(item => item.id === state.agent.route?.modelId);
  const live = state.deviceAgent.runs.filter(run => run.status === 'running' || run.status === 'queued' || run.confirmation).length
    + state.jobs.filter(job => job.targets.some(target => target.status === 'queued' || target.status === 'running')).length;
  const counts: Partial<Record<AiTab, number>> = {
    templates: state.deviceAgent.templates.length, schedules: state.deviceAgent.schedules.length, activity: live,
  };
  const publishDevices = state.devices.filter(device => device.registered !== false && device.platform !== 'ios' && device.status === 'online'
    && (device.control === 'human' || device.control === 'ready') && state.accounts.some(account => account.deviceId === device.id));

  return <section className="page">
    <header className="page-head page-head-3 drag">
      <div className="title"><BackHome /><h1>工作流</h1>
        <button type="button" className={`agent-model-pill${state.agent.ready ? '' : ' warn'}`} onClick={() => openSettings('model')}>
          {state.agent.ready && provider && model ? <><span className="dot dot-live" />{model.name || model.id}</> : <><Icon name="alert" size={13} />未设置模型</>}
        </button>
      </div>
      <div className="tabs tabs-pill tabs-seg" role="tablist" aria-label="工作流" ref={tabsRef}>
        {tabs.map(tab => <button key={tab.id} type="button" role="tab" aria-selected={aiTab === tab.id}
          className={aiTab === tab.id ? 'active' : ''} onClick={() => openAi(tab.id)}>
          {tab.label}{counts[tab.id] ? <span className={`tab-count${tab.id === 'activity' ? ' tone-ai' : ''}`}> {counts[tab.id]}</span> : null}
        </button>)}
      </div>
      <div className="row">
        {aiTab === 'activity' && publishDevices.length > 0 && <Button size="sm" variant="secondary" disabled={!state.agent.ready} onClick={() => setPublishing(true)}>发布内容</Button>}
        {aiTab === 'templates' && state.deviceAgent.templates.length > 0 && <Button size="sm" variant="secondary" icon="ai" disabled={!state.agent.ready} onClick={() => setRunDialog({})}>运行</Button>}
        {aiTab === 'templates' && <Button size="sm" variant="primary" icon="plus" onClick={() => setTemplateDialog({ template: null })}>新建工作流</Button>}
        {aiTab === 'schedules' && <Button size="sm" variant="primary" icon="plus" disabled={!state.deviceAgent.templates.length}
          title={state.deviceAgent.templates.length ? undefined : '先新建一个工作流'} onClick={() => setScheduleDialog({ schedule: null })}>添加定时任务</Button>}
      </div>
    </header>
    <div key={aiTab} className="page-body narrow tab-pane">
      {aiTab === 'activity' && <Activity />}
      {aiTab === 'templates' && <Templates onRun={setRunDialog} onSchedule={templateId => setScheduleDialog({ schedule: null, templateId })}
        onEdit={template => setTemplateDialog({ template })} />}
      {aiTab === 'schedules' && <Schedules onEdit={schedule => setScheduleDialog({ schedule })} />}
      {aiTab !== 'activity' && <p className="hint agent-footnote">外部 AI 可通过 A2A 发现技能并派单。其他已保存工作流可用 MCP 的 run_workflow 执行。接入地址见「设置 → 外部客户端」。</p>}
    </div>
    {runDialog && <RunModal {...runDialog} onClose={() => setRunDialog(null)} />}
    {scheduleDialog && <ScheduleEditor schedule={scheduleDialog.schedule} templateId={scheduleDialog.templateId} onClose={() => setScheduleDialog(null)} />}
    {templateDialog && <TemplateEditor template={templateDialog.template} onClose={() => setTemplateDialog(null)} />}
    {publishing && <PublishModal devices={publishDevices} accounts={state.accounts} onClose={() => setPublishing(false)} />}
  </section>;
}

// Activity -----------------------------------------------------------------------------------

type ActivityItem = { kind: 'run'; at: string; run: DeviceAgentRun } | { kind: 'publish'; at: string; task: PublishTask };

/** What ran: AI runs, publish tasks and batch device operations. */
function Activity() {
  const { state, run: invoke } = useApp();
  const toast = useToast();
  const [acting, setActing] = useState<string | null>(null);
  const templates = state.deviceAgent.templates;
  const activity = useMemo<ActivityItem[]>(() => [
    ...state.deviceAgent.runs.map(run => ({ kind: 'run' as const, at: run.createdAt, run })),
    ...state.agent.tasks.map(task => ({ kind: 'publish' as const, at: task.createdAt, task })),
  ].sort((a, b) => b.at.localeCompare(a.at)), [state.deviceAgent.runs, state.agent.tasks]);
  const live = activity.filter(item => item.kind === 'run' ? ['running', 'queued'].includes(item.run.status) || Boolean(item.run.confirmation) : item.task.status === 'running');
  const recent = activity.filter(item => !live.includes(item)).slice(0, 30);

  const act = async (key: string, name: string, payload: unknown, error = '操作未完成') => {
    setActing(key);
    try { await window.agenmobi.invoke(name, payload); } catch (cause) { toast.error(cause, error); } finally { setActing(null); }
  };

  const row = (item: ActivityItem) => {
    if (item.kind === 'publish') {
      const task = item.task;
      return <li key={`p-${task.taskId}`} className="agent-activity">
        <span className={`agent-status ${task.status === 'published' ? 'tone-live' : task.status === 'failed' ? 'tone-danger' : task.status === 'running' ? 'tone-ai' : task.status === 'cancelled' ? 'muted' : 'tone-warn'}`}>{publishStatus[task.status]}</span>
        <div className="grow agent-row-text">
          <strong>发布 · {task.platform} · {task.account}</strong>
          <span className="hint">{deviceName(state, task.deviceId)} · {timeAgo(task.createdAt)}{task.message ? ` · ${task.message}` : ''}</span>
        </div>
        {task.status === 'running' && <Button size="sm" variant="ghost" loading={acting === task.taskId}
          onClick={() => void act(task.taskId, 'cancelPublishTask', { taskId: task.taskId }, '取消失败')}>取消</Button>}
      </li>;
    }
    const run = item.run;
    const template = templates.find(entry => entry.id === run.templateId);
    return <li key={run.id} className="agent-activity">
      <span className={`agent-status ${runTone(run.status)}`}>{runLabel(run)}</span>
      <div className="grow agent-row-text">
        <strong title={run.prompt}>{template?.name ?? run.prompt}</strong>
        <span className="hint">{deviceName(state, run.deviceId)} · {sourceText[run.source]} · {timeAgo(run.createdAt)}</span>
        {run.message && <span className="agent-row-message" title={run.message}>{run.message}</span>}
        {run.confirmation?.kind === 'plan' && <PlanCard run={run} />}
        <ConfirmBox run={run} />
      </div>
      <div className="row agent-row-actions">
        {(run.status === 'running' || run.status === 'queued') && <Button size="sm" variant="ghost" loading={acting === run.id}
          onClick={() => void act(run.id, 'cancelDeviceAgent', { id: run.id }, '取消失败')}>{run.status === 'queued' ? '移出队列' : '停止'}</Button>}
        <Button size="sm" variant="ghost" onClick={() => void invoke('focus', { deviceId: run.deviceId })}>查看</Button>
      </div>
    </li>;
  };

  return <>
    {live.length > 0 && <section className="block">
      <h2>进行中 <span className="hint">{live.length}</span></h2>
      <ul className="list">{live.map(row)}</ul>
    </section>}

    {recent.length > 0 ? <section className="block">
      <h2>最近记录</h2>
      <ul className="list">{recent.map(row)}</ul>
    </section> : !live.length && !state.jobs.length && <p className="hint">还没有记录。运行一个工作流，或打开一台设备，在右侧「AI」里直接对话。</p>}
    <JobsList />
  </>;
}

// Templates ----------------------------------------------------------------------------------

function Templates({ onRun, onSchedule, onEdit }: {
  onRun: (dialog: RunDialog) => void;
  onSchedule: (templateId: string) => void;
  onEdit: (template: AgentPromptTemplate | null) => void;
}) {
  const { state, openSettings } = useApp();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [deleting, setDeleting] = useState<AgentPromptTemplate | null>(null);
  const term = query.trim().toLowerCase();
  const templates = sortTemplates(state.deviceAgent.templates)
    .filter(item => !term || `${item.name} ${item.description} ${item.prompt}`.toLowerCase().includes(term));
  const scheduleCount = (id: string) => state.deviceAgent.schedules.filter(item => item.templateId === id).length;
  const save = async (template: AgentPromptTemplate, patch: Partial<AgentPromptTemplate>, done: string) => {
    try {
      await window.agenmobi.invoke('saveAgentTemplate', { name: template.name, prompt: template.prompt, steps: template.steps,
        description: template.description, approval: template.approval, ...patch });
      toast.success(done);
    } catch (error) { toast.error(error); }
  };

  if (!state.deviceAgent.templates.length) return <Empty icon="ai" title="还没有工作流"
    action={<Button variant="primary" icon="plus" onClick={() => onEdit(null)}>新建工作流</Button>}>
    把经常让 AI 做的事写成说明和步骤，AI 会按这个规范操作手机。可以一键在多台设备上运行、定时执行，或由外部程序带着数据触发。也可以在设备的 AI 对话里让 AI 帮你写。
  </Empty>;

  return <>
    {!state.agent.ready && <div className="notice"><span>还没有可用的模型，工作流暂时不能运行。</span>
      <Button size="sm" variant="ghost" onClick={() => openSettings('model')}>设置模型</Button></div>}
    {state.deviceAgent.templates.length > 5 && <label className="search agent-search"><Icon name="search" size={15} />
      <input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索工作流" aria-label="搜索工作流" /></label>}
    <ul className="list agent-templates">{templates.map(template => {
      const schedules = scheduleCount(template.id);
      const remove = { label: '删除', icon: 'trash' as const, danger: true, onSelect: () => setDeleting(template) };
      return <li key={template.id} className="agent-template">
        <button type="button" className="agent-template-main" onClick={() => template.builtIn ? onRun({ templateId: template.id }) : onEdit(template)}
          title={template.builtIn ? '运行工作流' : '编辑工作流'}>
          <strong>{template.name}{template.pinned && <span className="agent-chip">置顶</span>}</strong>
          {(template.description || template.prompt) && <span className="agent-template-body"><VarText text={template.description || template.prompt} /></span>}
          <FlowStrip template={template} />
          <span className="agent-template-meta">
            {template.variables.map(name => <span key={name} className="agent-chip">{name}</span>)}
            {schedules > 0 && <span>{schedules} 个定时</span>}
            <span>{template.useCount ? `用过 ${template.useCount} 次${template.lastUsedAt ? ` · ${timeAgo(template.lastUsedAt)}` : ''}` : '还没用过'}</span>
          </span>
        </button>
        <div className="row agent-row-actions">
          <Button size="sm" variant="secondary" disabled={!state.agent.ready} onClick={() => onRun({ templateId: template.id })}>运行</Button>
          <Menu items={template.builtIn ? [remove] : [
            { label: '编辑', icon: 'edit', onSelect: () => onEdit(template) },
            { label: '添加定时', icon: 'jobs', onSelect: () => onSchedule(template.id) },
            { label: template.pinned ? '取消置顶' : '置顶', icon: 'check', onSelect: () => void save(template, { id: template.id, pinned: !template.pinned }, template.pinned ? '已取消置顶' : '已置顶') },
            { label: '复制', icon: 'copy', onSelect: () => void save(template, { name: `${template.name} 副本`.slice(0, 80) }, '已复制工作流') },
            remove,
          ]} />
        </div>
      </li>;
    })}</ul>
    {!templates.length && <p className="hint">没有匹配的工作流。</p>}
    {deleting && <Confirm title={`删除「${deleting.name}」？`} danger confirmLabel="删除" onClose={() => setDeleting(null)}
      body={<p>{scheduleCount(deleting.id) ? `使用它的 ${scheduleCount(deleting.id)} 个定时任务也会一起删除。`
        : deleting.builtIn ? '从本机的工作流列表移除。' : '删除后无法恢复。'}</p>}
      onConfirm={async () => {
        try { await window.agenmobi.invoke('deleteAgentTemplate', { id: deleting.id }); toast.success('已删除工作流'); }
        catch (error) { toast.error(error); }
      }} />}
  </>;
}

/** A one-line picture of a workflow's steps. */
function FlowStrip({ template }: { template: AgentPromptTemplate }) {
  const steps = template.steps;
  if (!steps.length) return null;
  const shown = steps.slice(0, 6);
  return <span className="flow-strip" title={workflowText(template)}>
    {template.approval === 'before_phone' && <><span className="flow-pill gate">确认计划</span><span className="flow-arrow" aria-hidden="true">→</span></>}
    {shown.map((step, index) => <span key={index} className="flow-strip-item">
      {index > 0 && <span className="flow-arrow" aria-hidden="true">→</span>}
      <span className="flow-pill"><span className="flow-pill-index">{index + 1}</span><VarText text={step.title} /></span>
    </span>)}
    {steps.length > shown.length && <span className="flow-more">+{steps.length - shown.length}</span>}
  </span>;
}

// Schedules ----------------------------------------------------------------------------------

function Schedules({ onEdit }: { onEdit: (schedule: AgentSchedule) => void }) {
  const { state } = useApp();
  const [deviceFilter, setDeviceFilter] = useState('');
  const all = state.deviceAgent.schedules;
  const devices = [...new Set(all.map(item => item.deviceId))];
  const schedules = all.filter(item => !deviceFilter || item.deviceId === deviceFilter)
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.nextRunAt ?? '').localeCompare(b.nextRunAt ?? ''));
  if (!all.length) return <Empty icon="jobs" title="还没有定时任务">
    {state.deviceAgent.templates.length ? '选择一个工作流和设备，设定每天或每周的执行时间。AgenMobi 打开时会按时执行。'
      : '定时任务基于工作流。先到「工作流」新建一个，再回来添加。'}
  </Empty>;
  return <>
    {devices.length > 1 && <div className="row agent-filter"><select aria-label="按设备筛选" value={deviceFilter} onChange={event => setDeviceFilter(event.target.value)}>
      <option value="">全部设备</option>
      {devices.map(id => <option key={id} value={id}>{deviceName(state, id)}</option>)}
    </select></div>}
    <ScheduleList schedules={schedules} onEdit={onEdit} />
    <p className="hint agent-footnote">按这台电脑的本地时间执行，AgenMobi 需要保持打开。停机期间错过的不会补做；结果无法核对时计划会自动停用。</p>
  </>;
}

// External clients ---------------------------------------------------------------------------

/** MCP setup for outside AI clients; shown in settings. */
export function Mcp() {
  const { state, run } = useApp();
  const toast = useToast();
  const config = JSON.stringify({ mcpServers: { agenmobi: state.mcp } }, null, 2);
  const agentCardUrl = `${(state.workflowApi?.url ?? 'http://127.0.0.1:47380').replace(/\/$/, '')}/.well-known/agent-card.json`;
  const devices = state.devices.filter(device => device.registered !== false);
  const copy = () => navigator.clipboard.writeText(config)
    .then(() => toast.success('已复制', '粘贴到 AI 客户端的 MCP 配置中'))
    .catch(error => toast.error(error, '复制失败'));
  return <>
    <section className="block">
      <div className="row between"><h2>A2A 派单</h2><Button size="sm" variant="secondary" icon="copy" onClick={() => void navigator.clipboard.writeText(agentCardUrl)
        .then(() => toast.success('已复制 Agent Card 地址'))
        .catch(error => toast.error(error, '复制失败'))}>复制 Agent Card 地址</Button></div>
      <p className="hint">让外部 AI 通过 Agent Card 发现并调用现成技能 <span className="mono">xhs_prepare_video</span>。先开启下方本地 HTTP 接口；派单请求使用 Bearer token，Agent Card 不含 token。</p>
      <pre className="code">{agentCardUrl}</pre>
      <p className="hint">需要直接控制手机或调用其他工作流时，使用下方 MCP 配置；MCP 资源 <span className="mono">agenmobi://agent-card</span> 也可读取这张卡。</p>
    </section>
    <section className="block">
      <div className="row between"><h2>MCP 配置</h2><Button size="sm" variant="secondary" icon="copy" onClick={() => void copy()}>复制配置</Button></div>
      <p className="hint">Claude、Cursor 等支持 MCP 的客户端可以直接操作这里的手机。需要本机已安装 Node.js，并保持 AgenMobi 运行。</p>
      <pre className="code">{config}</pre>
    </section>
    <WorkflowApiSection />
    <section className="block">
      <h2>手机状态</h2>
      {devices.length ? <ul className="list">{devices.map(device => {
        const holds = device.control === 'ai' || device.control === 'taking_over';
        return <li key={device.id} className="list-row">
          <span className="grow"><strong>{device.name}</strong>
            <span className="muted"> · {device.status !== 'online' ? statusText[device.status]
              : device.control === 'ai' ? 'AI 控制中' : device.control === 'taking_over' ? '正在收回' : device.control === 'group' ? '同步中' : device.control === 'busy' ? '执行任务中' : deviceSubtitle(device)}</span></span>
          {holds && <Button size="sm" variant="secondary" disabled={device.control === 'taking_over'} onClick={() => void run('takeover', { deviceId: device.id })}>手动接管</Button>}
        </li>;
      })}</ul> : <p className="muted">还没有设备。</p>}
    </section>
    <section className="block">
      <h2>可用工具</h2>
      <dl className="tools">{tools.map(([name, description]) => <div key={name}><dt className="mono">{name}</dt><dd>{description}</dd></div>)}</dl>
      <p className="hint">AI 用 deviceId 指定手机，操作前要先读屏。你手动操作时 AI 会稍等片刻；画面变化、旋转或你手动接管后，旧截图会失效。遇到锁屏密码时，AI 会请你先在手机上解锁。</p>
    </section>
  </>;
}

/** The local HTTP API for scripts and automation tools that cannot speak MCP. */
function WorkflowApiSection() {
  const { state, run } = useApp();
  const toast = useToast();
  const api = state.workflowApi;
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const base = api?.url ?? 'http://127.0.0.1:47380';
  const workflow = sortTemplates(state.deviceAgent.templates)[0];
  const deviceId = state.devices.find(device => device.registered !== false)?.id ?? '<deviceId>';
  const example = [
    `curl -X POST ${base}/v1/workflows/${encodeURIComponent(workflow?.name ?? '工作流名称')}/runs \\`,
    `  -H "Authorization: Bearer ${token ?? '<token>'}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '${JSON.stringify({ ...(workflow?.deviceIds.length ? {} : { deviceIds: [deviceId] }), message: '本次要发布的内容或补充要求',
      ...(workflow?.variables.length ? { variables: Object.fromEntries(workflow.variables.map(name => [name, '…'])) } : {}),
      files: ['/Users/me/Desktop/cover.jpg'], urls: ['https://example.com/post'] })}'`,
  ].join('\n');
  const toggle = async () => {
    setBusy(true);
    try { await window.agenmobi.invoke('setWorkflowApi', { enabled: !api?.enabled }); }
    catch (error) { toast.error(error); } finally { setBusy(false); }
  };
  const reset = async () => {
    const result = await run<{ token: string }>('resetWorkflowApiToken', {});
    if (result) setToken(result.token);
  };
  const copy = (text: string, done: string) => navigator.clipboard.writeText(text)
    .then(() => toast.success(done)).catch(error => toast.error(error, '复制失败'));
  return <section className="block">
    <div className="row between">
      <div><h2>本地 HTTP 接口</h2>
        <p className={`hint${api?.error ? ' tone-danger' : ''}`}>{api?.error ? api.error : api?.running ? `运行中 · ${base}` : '已关闭'}</p></div>
      <Switch checked={Boolean(api?.enabled)} label={api?.enabled ? '关闭 HTTP 接口' : '开启 HTTP 接口'} disabled={busy} onChange={() => void toggle()} />
    </div>
    <p className="hint">脚本、快捷指令、n8n 等工具可以用它触发工作流，并带上本次输入、变量、本机文件路径和链接。只监听本机。Agent Card 公开可读，派单和查询任务需要 token。</p>
    <div className="row between">
      {token ? <span className="mono ellipsis" title={token}>{token}</span>
        : <span className="hint">{api?.hasToken ? `已生成 token（尾号 ${api.tokenHint}）` : '还没有 token'}</span>}
      <div className="row">
        {token && <Button size="sm" variant="ghost" icon="copy" onClick={() => void copy(token, '已复制 token')}>复制</Button>}
        <Button size="sm" variant="secondary" onClick={() => void reset()}>{api?.hasToken ? '重新生成' : '生成 token'}</Button>
      </div>
    </div>
    {token && <p className="hint tone-warn">token 只显示这一次，请妥善保存。重新生成后旧 token 立即失效。</p>}
    <dl className="tools">
      <div><dt className="mono">GET /v1/workflows</dt><dd>列出工作流</dd></div>
      <div><dt className="mono">GET /v1/devices</dt><dd>列出设备和 deviceId</dd></div>
      <div><dt className="mono">POST /v1/workflows/&#123;id 或名称&#125;/runs</dt><dd>运行，返回 runId</dd></div>
      <div><dt className="mono">GET /v1/runs</dt><dd>最近的运行，可加 ?workflow= &amp;deviceId=</dd></div>
      <div><dt className="mono">GET /v1/runs/&#123;runId&#125;</dt><dd>查询状态和结果</dd></div>
      <div><dt className="mono">POST /v1/runs/&#123;runId&#125;/respond</dt><dd>回答提问 &#123;answer&#125; 或批准 &#123;approved&#125;</dd></div>
      <div><dt className="mono">POST /v1/runs/&#123;runId&#125;/cancel</dt><dd>停止</dd></div>
    </dl>
    <div className="row between"><span className="hint">示例</span>
      <Button size="sm" variant="ghost" icon="copy" onClick={() => void copy(example, '已复制示例')}>复制</Button></div>
    <pre className="code">{example}</pre>
    <p className="hint">运行请求的其他字段：accountIds 按账号定向（在账号所在的手机上运行）；不填设备和账号时用工作流的默认设备；attachments 直接上传文件
      （<span className="mono">[&#123;"name","base64"&#125;]</span>，合计约 45 MB 以内）；callbackUrl 在 AI 提问、等待批准和结束时收到 POST；requestId（UUID）防止重试时重复执行。
      运行在「工作流 → 记录」里显示为「外部触发」。</p>
  </section>;
}

// Publish ------------------------------------------------------------------------------------

function PublishModal({ devices, accounts, onClose }: { devices: Device[]; accounts: Account[]; onClose: () => void }) {
  const toast = useToast();
  const [deviceId, setDeviceId] = useState(devices[0]?.id ?? '');
  const firstAccounts = accounts.filter(account => account.deviceId === devices[0]?.id);
  const [accountId, setAccountId] = useState(firstAccounts.length === 1 ? firstAccounts[0].id : '');
  const [packageName, setPackageName] = useState('');
  const [content, setContent] = useState('');
  const [instructions, setInstructions] = useState('');
  const [selection, setSelection] = useState<{ selectionId: string; labels: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const submission = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const selectedDevice = devices.find(device => device.id === deviceId);
  const deviceAccounts = accounts.filter(account => account.deviceId === deviceId);
  const selectedAccount = deviceAccounts.find(account => account.id === accountId);
  const platform = selectedAccount ? platformOf(selectedAccount.platform) : null;
  const effectivePackageName = platform?.packageName ?? packageName.trim();
  const canSubmit = Boolean(selectedDevice && selectedAccount && effectivePackageName && instructions.trim() && (content.trim() || selection));
  const selectDevice = (nextId: string) => {
    setDeviceId(nextId);
    const nextAccounts = accounts.filter(account => account.deviceId === nextId);
    setAccountId(nextAccounts.length === 1 ? nextAccounts[0].id : '');
  };
  const pickImages = async () => {
    try {
      const next = await window.agenmobi.invoke<{ selectionId: string; labels: string[] } | null>('chooseFiles', { kind: 'pictures' });
      if (next) setSelection(next);
    } catch (error) { toast.error(error); }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !canSubmit || !selectedAccount || !platform) return;
    const request = { deviceId, platform: platform.name, account: selectedAccount.handle || selectedAccount.name, packageName: effectivePackageName,
      content: content.trim(), instructions: instructions.trim(), ...(selection ? { selectionId: selection.selectionId } : {}) };
    const fingerprint = JSON.stringify(request);
    if (submission.current?.fingerprint !== fingerprint) submission.current = { fingerprint, requestId: crypto.randomUUID() };
    setBusy(true);
    try {
      await window.agenmobi.invoke<PublishTask>('startPublishTask', { requestId: submission.current.requestId, ...request });
      toast.success('发布任务已开始');
      onClose();
    } catch (error) { toast.error(error); } finally { setBusy(false); }
  };
  return <Modal title="发布内容" subtitle="AI 会在发布前核对登录账号。内容和手机截图会发送给模型供应商。" onClose={onClose} width={520}
    footer={<><Button variant="ghost" onClick={onClose}>取消</Button><Button variant="primary" loading={busy} disabled={!canSubmit} onClick={() => document.querySelector<HTMLFormElement>('#publish-task-form')?.requestSubmit()}>开始发布</Button></>}>
    <form id="publish-task-form" className="agent-form" onSubmit={event => void submit(event)}>
      <div className="agent-form-row">
        <label>手机<select value={deviceId} onChange={event => selectDevice(event.target.value)}>{devices.map(device => <option key={device.id} value={device.id}>{device.name}</option>)}</select></label>
        <label>账号<select value={accountId} required onChange={event => setAccountId(event.target.value)}>
          <option value="">选择账号</option>
          {deviceAccounts.map(account => <option key={account.id} value={account.id}>{platformOf(account.platform).name} · {account.handle || account.name}</option>)}
        </select></label>
      </div>
      {selectedAccount && !platform?.packageName && <label>应用包名<input value={packageName} maxLength={200} required onChange={event => setPackageName(event.target.value)} placeholder="例如 com.example.app" /></label>}
      <label>发布内容<textarea value={content} maxLength={12000} rows={5} onChange={event => setContent(event.target.value)} placeholder="标题、正文、标签等；也可只选图片" /></label>
      <label>发布要求<textarea value={instructions} maxLength={4000} required rows={3} onChange={event => setInstructions(event.target.value)} placeholder="例如：发布为图文笔记，保留标题和正文" /></label>
      <div className="row"><Button size="sm" variant="secondary" icon="image" onClick={() => void pickImages()}>{selection ? '更换图片' : '选择图片'}</Button>
        <span className="hint grow agent-ellipsis">{selection ? `${selection.labels.length} 张：${selection.labels.join('、')}` : '可选'}</span>
        {selection && <Button size="sm" variant="ghost" onClick={() => setSelection(null)}>移除</Button>}
      </div>
    </form>
  </Modal>;
}
