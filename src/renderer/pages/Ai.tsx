import { useMemo, useRef, useState, type FormEvent } from 'react';
import { useApp } from '../app-context';
import { translateBuiltinVarName, translatePlatformName, useLocale, type MessageKey } from '../i18n';
import { Button, Confirm, Empty, Menu, Modal, Switch, useTabIndicator, useToast } from '../ui';
import { Icon } from '../icons';
import { deviceSubtitle, statusLabel, timeAgo } from '../text';
import { platformOf } from '../../shared/platforms.mjs';
import type { Account, AgentPromptTemplate, AgentSchedule, AiTab, Device, DeviceAgentRun, PublishTask, PublishTaskStatus } from '../types';
import { BackHome } from './BackHome';
import { ConfirmBox, PlanCard } from '../agent/RunDetails';
import { JobsList } from './Jobs';
import { VarText } from '../agent/WorkflowFlow';
import { workflowText } from '../../shared/agent-template.mjs';
import { RunModal, ScheduleEditor, TemplateEditor } from '../agent/editors';
import { ScheduleList, sortTemplates } from '../agent/lists';
import { deviceName, runLabel, runTone, sourceLabel } from '../agent/shared';
import '../styles/agent.css';

const toolEntries: readonly [string, MessageKey][] = [
  ['list_workflows', 'mcp.tool.list_workflows'],
  ['run_workflow', 'mcp.tool.run_workflow'],
  ['get_workflow_run', 'mcp.tool.get_workflow_run'],
  ['respond_workflow_run', 'mcp.tool.respond_workflow_run'],
  ['resume_workflow_run', 'mcp.tool.resume_workflow_run'],
  ['list_workflow_run_events', 'mcp.tool.list_workflow_run_events'],
  ['list_workflow_runs', 'mcp.tool.list_workflow_runs'],
  ['cancel_workflow_run', 'mcp.tool.cancel_workflow_run'],
  ['submit_publish_task', 'mcp.tool.submit_publish_task'],
  ['get_publish_task', 'mcp.tool.get_publish_task'],
  ['cancel_publish_task', 'mcp.tool.cancel_publish_task'],
  ['list_devices', 'mcp.tool.list_devices'],
  ['list_accounts', 'mcp.tool.list_accounts'],
  ['get_device_context', 'mcp.tool.get_device_context'],
  ['update_device_context', 'mcp.tool.update_device_context'],
  ['get_account', 'mcp.tool.get_account'],
  ['save_account', 'mcp.tool.save_account'],
  ['delete_account', 'mcp.tool.delete_account'],
  ['acquire_device', 'mcp.tool.acquire_device'],
  ['release_device', 'mcp.tool.release_device'],
  ['get_screen', 'mcp.tool.get_screen'],
  ['tap', 'mcp.tool.tap'],
  ['long_press', 'mcp.tool.long_press'],
  ['swipe', 'mcp.tool.swipe'],
  ['type_text', 'mcp.tool.type_text'],
  ['press_key', 'mcp.tool.press_key'],
  ['launch_app', 'mcp.tool.launch_app'],
  ['list_apps', 'mcp.tool.list_apps'],
  ['get_ui_tree', 'mcp.tool.get_ui_tree'],
  ['send_media', 'mcp.tool.send_media'],
  ['send_images', 'mcp.tool.send_images'],
  ['get_job', 'mcp.tool.get_job'],
  ['retry_job', 'mcp.tool.retry_job'],
];

type RunDialog = { templateId?: string; deviceIds?: string[] };

export function AiPage() {
  const { t } = useLocale();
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

  const tabs: { id: AiTab; label: string }[] = [
    { id: 'templates', label: t('ai.tabTemplates') },
    { id: 'schedules', label: t('ai.tabSchedules') },
    { id: 'activity', label: t('ai.tabActivity') },
  ];

  return <section className="page">
    <header className="page-head page-head-3 drag">
      <div className="title"><BackHome /><h1>{t('ai.pageTitle')}</h1>
        <button type="button" className={`agent-model-pill${state.agent.ready ? '' : ' warn'}`} onClick={() => openSettings('model')}>
          {state.agent.ready && provider && model ? <><span className="dot dot-live" />{model.name || model.id}</> : <><Icon name="alert" size={13} />{t('ai.noModelPill')}</>}
        </button>
      </div>
      <div className="tabs tabs-pill tabs-seg" role="tablist" aria-label={t('ai.tabsAria')} ref={tabsRef}>
        {tabs.map(tab => <button key={tab.id} type="button" role="tab" aria-selected={aiTab === tab.id}
          className={aiTab === tab.id ? 'active' : ''} onClick={() => openAi(tab.id)}>
          {tab.label}{counts[tab.id] ? <span className={`tab-count${tab.id === 'activity' ? ' tone-ai' : ''}`}> {counts[tab.id]}</span> : null}
        </button>)}
      </div>
      <div className="row">
        {aiTab === 'activity' && publishDevices.length > 0 && <Button size="sm" variant="secondary" disabled={!state.agent.ready} onClick={() => setPublishing(true)}>{t('ai.publishContent')}</Button>}
        {aiTab === 'templates' && state.deviceAgent.templates.length > 0 && <Button size="sm" variant="secondary" icon="ai" disabled={!state.agent.ready} onClick={() => setRunDialog({})}>{t('common.run')}</Button>}
        {aiTab === 'templates' && <Button size="sm" variant="primary" icon="plus" onClick={() => setTemplateDialog({ template: null })}>{t('ai.newWorkflow')}</Button>}
        {aiTab === 'schedules' && <Button size="sm" variant="primary" icon="plus" disabled={!state.deviceAgent.templates.length}
          title={state.deviceAgent.templates.length ? undefined : t('ai.needWorkflowFirst')} onClick={() => setScheduleDialog({ schedule: null })}>{t('ai.addSchedule')}</Button>}
      </div>
    </header>
    <div key={aiTab} className="page-body narrow tab-pane">
      {aiTab === 'activity' && <Activity />}
      {aiTab === 'templates' && <Templates onRun={setRunDialog} onSchedule={templateId => setScheduleDialog({ schedule: null, templateId })}
        onEdit={template => setTemplateDialog({ template })} />}
      {aiTab === 'schedules' && <Schedules onEdit={schedule => setScheduleDialog({ schedule })} />}
      {aiTab !== 'activity' && <p className="hint agent-footnote">{t('ai.footnote')}</p>}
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
  const { t } = useLocale();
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

  const publishStatusMap: Record<PublishTaskStatus, string> = {
    running: t('ai.publish.running'),
    published: t('ai.publish.published'),
    blocked: t('ai.publish.blocked'),
    unknown: t('ai.publish.unknown'),
    cancelled: t('ai.publish.cancelled'),
    failed: t('ai.publish.failed'),
  };

  const act = async (key: string, name: string, payload: unknown, error = t('common.actionIncomplete')) => {
    setActing(key);
    try { await window.agenmobi.invoke(name, payload); } catch (cause) { toast.error(cause, error); } finally { setActing(null); }
  };

  const row = (item: ActivityItem) => {
    if (item.kind === 'publish') {
      const task = item.task;
      return <li key={`p-${task.taskId}`} className="agent-activity">
        <span className={`agent-status ${task.status === 'published' ? 'tone-live' : task.status === 'failed' ? 'tone-danger' : task.status === 'running' ? 'tone-ai' : task.status === 'cancelled' ? 'muted' : 'tone-warn'}`}>{publishStatusMap[task.status]}</span>
        <div className="grow agent-row-text">
          <strong>{t('ai.publishRowTitle', { platform: task.platform, account: task.account })}</strong>
          <span className="hint">{deviceName(state, task.deviceId)} · {timeAgo(task.createdAt)}{task.message ? ` · ${task.message}` : ''}</span>
        </div>
        {task.status === 'running' && <Button size="sm" variant="ghost" loading={acting === task.taskId}
          onClick={() => void act(task.taskId, 'cancelPublishTask', { taskId: task.taskId }, t('common.cancelFailed'))}>{t('common.cancel')}</Button>}
      </li>;
    }
    const run = item.run;
    const template = templates.find(entry => entry.id === run.templateId);
    return <li key={run.id} className="agent-activity">
      <span className={`agent-status ${runTone(run.status)}`}>{runLabel(run)}</span>
      <div className="grow agent-row-text">
        <strong title={run.prompt}>{template?.name ?? run.prompt}</strong>
        <span className="hint">{deviceName(state, run.deviceId)} · {sourceLabel(run.source)} · {timeAgo(run.createdAt)}</span>
        {run.message && <span className="agent-row-message" title={run.message}>{run.message}</span>}
        {run.confirmation?.kind === 'plan' && <PlanCard run={run} />}
        <ConfirmBox run={run} />
      </div>
      <div className="row agent-row-actions">
        {(run.status === 'running' || run.status === 'queued') && <Button size="sm" variant="ghost" loading={acting === run.id}
          onClick={() => void act(run.id, 'cancelDeviceAgent', { id: run.id }, t('common.cancelFailed'))}>{run.status === 'queued' ? t('deviceAgent.removeFromQueue') : t('deviceAgent.stop')}</Button>}
        <Button size="sm" variant="ghost" onClick={() => void invoke('focus', { deviceId: run.deviceId })}>{t('common.open')}</Button>
      </div>
    </li>;
  };

  return <>
    {live.length > 0 && <section className="block">
      <h2>{t('ai.liveSection')} <span className="hint">{live.length}</span></h2>
      <ul className="list">{live.map(row)}</ul>
    </section>}

    {recent.length > 0 ? <section className="block">
      <h2>{t('ai.recentSection')}</h2>
      <ul className="list">{recent.map(row)}</ul>
    </section> : !live.length && !state.jobs.length && <p className="hint">{t('ai.emptyActivity')}</p>}
    <JobsList />
  </>;
}

// Templates ----------------------------------------------------------------------------------

function Templates({ onRun, onSchedule, onEdit }: {
  onRun: (dialog: RunDialog) => void;
  onSchedule: (templateId: string) => void;
  onEdit: (template: AgentPromptTemplate | null) => void;
}) {
  const { t } = useLocale();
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

  if (!state.deviceAgent.templates.length) return <Empty icon="ai" title={t('ai.emptyTemplatesTitle')}
    action={<Button variant="primary" icon="plus" onClick={() => onEdit(null)}>{t('ai.newWorkflow')}</Button>}>
    {t('ai.emptyTemplatesDesc')}
  </Empty>;

  return <>
    {!state.agent.ready && <div className="notice"><span>{t('ai.noModelBanner')}</span>
      <Button size="sm" variant="ghost" onClick={() => openSettings('model')}>{t('ai.configureModel')}</Button></div>}
    {state.deviceAgent.templates.length > 5 && <label className="search agent-search"><Icon name="search" size={15} />
      <input value={query} onChange={event => setQuery(event.target.value)} placeholder={t('ai.searchWorkflows')} aria-label={t('ai.searchWorkflows')} /></label>}
    <ul className="list agent-templates">{templates.map(template => {
      const schedules = scheduleCount(template.id);
      const remove = { label: t('common.delete'), icon: 'trash' as const, danger: true, onSelect: () => setDeleting(template) };
      return <li key={template.id} className="agent-template">
        <button type="button" className="agent-template-main" onClick={() => template.builtIn ? onRun({ templateId: template.id }) : onEdit(template)}
          title={template.builtIn ? t('ai.runWorkflowTitle') : t('ai.editWorkflowTitle')}>
          <strong>{template.name}{template.pinned && <span className="agent-chip">{t('ai.pinned')}</span>}</strong>
          {(template.description || template.prompt) && <span className="agent-template-body"><VarText text={template.description || template.prompt} /></span>}
          <FlowStrip template={template} />
          <span className="agent-template-meta">
            {template.variables.map(name => <span key={name} className="agent-chip">{translateBuiltinVarName(name)}</span>)}
            {schedules > 0 && <span>{t('ai.scheduleCount', { count: schedules })}</span>}
            <span>{template.useCount ? `${t('ai.usedCount', { count: template.useCount })}${template.lastUsedAt ? ` · ${timeAgo(template.lastUsedAt)}` : ''}` : t('ai.neverUsed')}</span>
          </span>
        </button>
        <div className="row agent-row-actions">
          <Button size="sm" variant="secondary" disabled={!state.agent.ready} onClick={() => onRun({ templateId: template.id })}>{t('common.run')}</Button>
          <Menu items={template.builtIn ? [remove] : [
            { label: t('common.edit'), icon: 'edit', onSelect: () => onEdit(template) },
            { label: t('ai.addScheduleMenu'), icon: 'jobs', onSelect: () => onSchedule(template.id) },
            { label: template.pinned ? t('ai.unpin') : t('ai.pin'), icon: 'check', onSelect: () => void save(template, { id: template.id, pinned: !template.pinned }, template.pinned ? t('ai.unpinnedToast') : t('ai.pinnedToast')) },
            { label: t('ai.duplicate'), icon: 'copy', onSelect: () => void save(template, { name: `${template.name}${t('ai.copySuffix')}`.slice(0, 80) }, t('ai.duplicatedToast')) },
            remove,
          ]} />
        </div>
      </li>;
    })}</ul>
    {!templates.length && <p className="hint">{t('ai.noMatchingWorkflows')}</p>}
    {deleting && <Confirm title={t('ai.deleteWorkflowTitle', { name: deleting.name })} danger confirmLabel={t('common.delete')} onClose={() => setDeleting(null)}
      body={<p>{scheduleCount(deleting.id) ? t('ai.deleteWorkflowWithSchedules', { count: scheduleCount(deleting.id) })
        : deleting.builtIn ? t('ai.deleteWorkflowBuiltIn') : t('ai.deleteWorkflowWarn')}</p>}
      onConfirm={async () => {
        try { await window.agenmobi.invoke('deleteAgentTemplate', { id: deleting.id }); toast.success(t('ai.deletedWorkflowToast')); }
        catch (error) { toast.error(error); }
      }} />}
  </>;
}

/** A one-line picture of a workflow's steps. */
function FlowStrip({ template }: { template: AgentPromptTemplate }) {
  const { t } = useLocale();
  const steps = template.steps;
  if (!steps.length) return null;
  const shown = steps.slice(0, 6);
  return <span className="flow-strip" title={workflowText(template)}>
    {template.approval === 'before_phone' && <><span className="flow-pill gate">{t('ai.confirmPlanChip')}</span><span className="flow-arrow" aria-hidden="true">→</span></>}
    {shown.map((step, index) => <span key={index} className="flow-strip-item">
      {index > 0 && <span className="flow-arrow" aria-hidden="true">→</span>}
      <span className="flow-pill"><span className="flow-pill-index">{index + 1}</span><VarText text={step.title} /></span>
    </span>)}
    {steps.length > shown.length && <span className="flow-more">+{steps.length - shown.length}</span>}
  </span>;
}

// Schedules ----------------------------------------------------------------------------------

function Schedules({ onEdit }: { onEdit: (schedule: AgentSchedule) => void }) {
  const { t } = useLocale();
  const { state } = useApp();
  const [deviceFilter, setDeviceFilter] = useState('');
  const all = state.deviceAgent.schedules;
  const devices = [...new Set(all.map(item => item.deviceId))];
  const schedules = all.filter(item => !deviceFilter || item.deviceId === deviceFilter)
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.nextRunAt ?? '').localeCompare(b.nextRunAt ?? ''));
  if (!all.length) return <Empty icon="jobs" title={t('ai.emptySchedulesTitle')}>
    {state.deviceAgent.templates.length ? t('ai.emptySchedulesReady') : t('ai.emptySchedulesNoWorkflow')}
  </Empty>;
  return <>
    {devices.length > 1 && <div className="row agent-filter"><select aria-label={t('ai.filterByDeviceAria')} value={deviceFilter} onChange={event => setDeviceFilter(event.target.value)}>
      <option value="">{t('ai.allDevices')}</option>
      {devices.map(id => <option key={id} value={id}>{deviceName(state, id)}</option>)}
    </select></div>}
    <ScheduleList schedules={schedules} onEdit={onEdit} />
    <p className="hint agent-footnote">{t('ai.schedulesFootnote')}</p>
  </>;
}

// External clients ---------------------------------------------------------------------------

/** MCP setup for outside AI clients; shown in settings. */
export function Mcp() {
  const { t } = useLocale();
  const { state, run } = useApp();
  const toast = useToast();
  const config = JSON.stringify({ mcpServers: { agenmobi: state.mcp } }, null, 2);
  const agentCardUrl = `${(state.workflowApi?.url ?? 'http://127.0.0.1:47380').replace(/\/$/, '')}/.well-known/agent-card.json`;
  const devices = state.devices.filter(device => device.registered !== false);
  const copy = () => navigator.clipboard.writeText(config)
    .then(() => toast.success(t('mcp.copiedConfigToast'), t('mcp.copiedConfigDetail')))
    .catch(error => toast.error(error, t('common.copyFailed')));
  return <>
    <section className="block">
      <div className="row between">
        <h2>{t('access.localMcp')}</h2>
        <Button size="sm" variant="primary" icon="copy" onClick={() => void copy()}>{t('mcp.copyConfig')}</Button>
      </div>
      <p className="hint">{t('access.localHint')}</p>
      <details className="access-disclosure">
        <summary>{t('access.showConfig')}</summary>
        <pre className="code">{config}</pre>
      </details>
    </section>
    <section className="block">
      <h2>{t('mcp.phoneStatusTitle')}</h2>
      {devices.length ? <ul className="list">{devices.map(device => {
        const holds = device.control === 'ai' || device.control === 'taking_over';
        return <li key={device.id} className="list-row">
          <span className="grow"><strong>{device.name}</strong>
            <span className="muted"> · {device.status !== 'online' ? statusLabel(device.status)
              : device.control === 'ai' ? t('control.ai') : device.control === 'taking_over' ? t('wall.takingOver') : device.control === 'group' ? t('wall.syncing') : device.control === 'busy' ? t('wall.runningTask') : deviceSubtitle(device)}</span></span>
          {holds && <Button size="sm" variant="secondary" disabled={device.control === 'taking_over'} onClick={() => void run('takeover', { deviceId: device.id })}>{t('detail.takeOver')}</Button>}
        </li>;
      })}</ul> : <p className="muted">{t('mcp.noDevices')}</p>}
    </section>
    <section className="block">
      <details className="access-disclosure"><summary>{t('mcp.toolsTitle')}</summary>
      <dl className="tools">{toolEntries.map(([name, key]) => <div key={name}><dt className="mono">{name}</dt><dd>{t(key)}</dd></div>)}</dl>
      <p className="hint">{t('mcp.toolsFootnote')}</p>
      </details>
    </section>
    <section className="block">
      <details className="access-disclosure"><summary>{t('access.integrations')}</summary>
    <section className="block">
      <div className="row between"><h2>{t('mcp.a2aTitle')}</h2><Button size="sm" variant="secondary" icon="copy" onClick={() => void navigator.clipboard.writeText(agentCardUrl)
        .then(() => toast.success(t('mcp.copiedAgentCardToast')))
        .catch(error => toast.error(error, t('common.copyFailed')))}>{t('mcp.copyAgentCard')}</Button></div>
      <p className="hint">{t('mcp.a2aDescPrefix')}<span className="mono">xhs_prepare_video</span>{t('mcp.a2aDescSuffix')}</p>
      <pre className="code">{agentCardUrl}</pre>
      <p className="hint">{t('mcp.a2aMcpPrefix')}<span className="mono">agenmobi://agent-card</span>{t('mcp.a2aMcpSuffix')}</p>
    </section>
        <WorkflowApiSection />
      </details>
    </section>
  </>;
}

/** The local HTTP API for scripts and automation tools that cannot speak MCP. */
function WorkflowApiSection() {
  const { t } = useLocale();
  const { state, run } = useApp();
  const toast = useToast();
  const api = state.workflowApi;
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const base = api?.url ?? 'http://127.0.0.1:47380';
  const workflow = sortTemplates(state.deviceAgent.templates)[0];
  const deviceId = state.devices.find(device => device.registered !== false)?.id ?? '<deviceId>';
  const example = [
    `curl -X POST ${base}/v1/workflows/${encodeURIComponent(workflow?.name ?? t('mcp.exampleWorkflowFallback'))}/runs \\`,
    `  -H "Authorization: Bearer ${token ?? '<token>'}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '${JSON.stringify({ ...(workflow?.deviceIds.length ? {} : { deviceIds: [deviceId] }), message: t('mcp.exampleMessage'),
      ...(workflow?.variables.length ? { variables: Object.fromEntries(workflow.variables.map(name => [name, '…'])) } : {}),
      files: ['/path/to/cover.jpg'], urls: ['https://example.com/post'] })}'`,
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
    .then(() => toast.success(done)).catch(error => toast.error(error, t('common.copyFailed')));
  return <section className="block">
    <div className="row between">
      <div><h2>{t('mcp.httpTitle')}</h2>
        <p className={`hint${api?.error ? ' tone-danger' : ''}`}>{api?.error ? api.error : api?.running ? t('mcp.httpRunning', { url: base }) : t('mcp.httpOff')}</p></div>
      <Switch checked={Boolean(api?.enabled)} label={api?.enabled ? t('mcp.httpDisableAria') : t('mcp.httpEnableAria')} disabled={busy} onChange={() => void toggle()} />
    </div>
    <p className="hint">{t('mcp.httpDesc')}</p>
    <div className="row between">
      {token ? <span className="mono ellipsis" title={token}>{token}</span>
        : <span className="hint">{api?.hasToken ? t('mcp.tokenHint', { hint: api.tokenHint ?? '' }) : t('mcp.noToken')}</span>}
      <div className="row">
        {token && <Button size="sm" variant="ghost" icon="copy" onClick={() => void copy(token, t('mcp.copiedToken'))}>{t('common.copy')}</Button>}
        <Button size="sm" variant="secondary" onClick={() => void reset()}>{api?.hasToken ? t('mcp.regenerateToken') : t('mcp.generateToken')}</Button>
      </div>
    </div>
    {token && <p className="hint tone-warn">{t('mcp.tokenWarning')}</p>}
    <dl className="tools">
      <div><dt className="mono">GET /v1/workflows</dt><dd>{t('mcp.endpointWorkflows')}</dd></div>
      <div><dt className="mono">GET /v1/devices</dt><dd>{t('mcp.endpointDevices')}</dd></div>
      <div><dt className="mono">GET/PATCH /v1/devices/&#123;deviceId&#125;/context</dt><dd>{t('mcp.endpointDeviceContext')}</dd></div>
      <div><dt className="mono">GET/POST/PATCH/DELETE /v1/accounts</dt><dd>{t('mcp.endpointAccounts')}</dd></div>
      <div><dt className="mono">{t('mcp.endpointRunPath')}</dt><dd>{t('mcp.endpointRunDesc')}</dd></div>
      <div><dt className="mono">GET /v1/runs</dt><dd>{t('mcp.endpointRunsDesc')}</dd></div>
      <div><dt className="mono">GET /v1/runs/&#123;runId&#125;</dt><dd>{t('mcp.endpointRunGet')}</dd></div>
      <div><dt className="mono">POST /v1/runs/&#123;runId&#125;/respond</dt><dd>{t('mcp.endpointRespond')}</dd></div>
      <div><dt className="mono">POST /v1/runs/&#123;runId&#125;/cancel</dt><dd>{t('mcp.endpointCancel')}</dd></div>
    </dl>
    <div className="row between"><span className="hint">{t('mcp.example')}</span>
      <Button size="sm" variant="ghost" icon="copy" onClick={() => void copy(example, t('mcp.copiedExample'))}>{t('common.copy')}</Button></div>
    <pre className="code">{example}</pre>
    <p className="hint">{t('mcp.httpExtraNotePrefix')}<span className="mono">[&#123;"name","base64"&#125;]</span>{t('mcp.httpExtraNoteSuffix')}</p>
  </section>;
}

// Publish ------------------------------------------------------------------------------------

function PublishModal({ devices, accounts, onClose }: { devices: Device[]; accounts: Account[]; onClose: () => void }) {
  const { t, locale } = useLocale();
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
      toast.success(t('publish.startedToast'));
      onClose();
    } catch (error) { toast.error(error); } finally { setBusy(false); }
  };
  const sep = locale === 'zh-CN' ? '、' : ', ';
  return <Modal title={t('publish.modalTitle')} subtitle={t('publish.modalSubtitle')} onClose={onClose} width={520}
    footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} disabled={!canSubmit} onClick={() => document.querySelector<HTMLFormElement>('#publish-task-form')?.requestSubmit()}>{t('publish.startBtn')}</Button></>}>
    <form id="publish-task-form" className="agent-form" onSubmit={event => void submit(event)}>
      <div className="agent-form-row">
        <label>{t('publish.phoneLabel')}<select value={deviceId} onChange={event => selectDevice(event.target.value)}>{devices.map(device => <option key={device.id} value={device.id}>{device.name}</option>)}</select></label>
        <label>{t('publish.accountLabel')}<select value={accountId} required onChange={event => setAccountId(event.target.value)}>
          <option value="">{t('publish.selectAccount')}</option>
          {deviceAccounts.map(account => {
            const pf = platformOf(account.platform);
            const pfLabel = translatePlatformName(account.platform, pf.name);
            return <option key={account.id} value={account.id}>{pfLabel} · {account.handle || account.name}</option>;
          })}
        </select></label>
      </div>
      {selectedAccount && !platform?.packageName && <label>{t('publish.packageLabel')}<input value={packageName} maxLength={200} required onChange={event => setPackageName(event.target.value)} placeholder={t('publish.packagePlaceholder')} /></label>}
      <label>{t('publish.contentLabel')}<textarea value={content} maxLength={12000} rows={5} onChange={event => setContent(event.target.value)} placeholder={t('publish.contentPlaceholder')} /></label>
      <label>{t('publish.instructionsLabel')}<textarea value={instructions} maxLength={4000} required rows={3} onChange={event => setInstructions(event.target.value)} placeholder={t('publish.instructionsPlaceholder')} /></label>
      <div className="row"><Button size="sm" variant="secondary" icon="image" onClick={() => void pickImages()}>{selection ? t('publish.replacePictures') : t('publish.choosePictures')}</Button>
        <span className="hint grow agent-ellipsis">{selection ? t('publish.picturesCount', { count: selection.labels.length, labels: selection.labels.join(sep) }) : t('common.optional')}</span>
        {selection && <Button size="sm" variant="ghost" onClick={() => setSelection(null)}>{t('common.remove')}</Button>}
      </div>
    </form>
  </Modal>;
}
