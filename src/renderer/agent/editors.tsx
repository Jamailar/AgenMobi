import { useMemo, useState, type FormEvent } from 'react';
import { useApp } from '../app-context';
import { translateBuiltinVarName, useLocale } from '../i18n';
import { Button, Modal, useToast } from '../ui';
import { fillTemplate, templateVariables, workflowText } from '../../shared/agent-template.mjs';
import type { AgentApproval, AgentPromptTemplate, AgentSchedule, WorkflowStep } from '../types';
import { WorkflowFlow } from './WorkflowFlow';
import { Icon } from '../icons';
import { agentTargets, weekdayOrder, weekdayShort, type AgentTarget } from './shared';

/** One input per {{variable}}. */
export function VariableFields({ names, values, onChange, compact, multiline }: {
  names: string[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
  compact?: boolean;
  multiline?: string;
}) {
  const { t } = useLocale();
  if (!names.length) return null;
  return <div className={`agent-vars${compact ? ' compact' : ''}`}>
    {names.map(name => {
      const label = translateBuiltinVarName(name);
      return <label key={name}><span>{label}</span>
        {name === multiline ? <textarea value={values[name] ?? ''} rows={3} maxLength={500} placeholder={t('editors.fillVar', { name: label })}
          onChange={event => onChange({ ...values, [name]: event.target.value })} />
          : <input value={values[name] ?? ''} maxLength={500} placeholder={t('editors.fillVar', { name: label })}
            onChange={event => onChange({ ...values, [name]: event.target.value })} />}</label>;
    })}
  </div>;
}

export function TemplateEditor({ template, initialPrompt = '', onClose, onSaved }: {
  template: AgentPromptTemplate | null;
  initialPrompt?: string;
  onClose: () => void;
  onSaved?: (template: AgentPromptTemplate) => void;
}) {
  const { t } = useLocale();
  const { state } = useApp();
  const toast = useToast();
  const targets = agentTargets(state);
  const [deviceIds, setDeviceIds] = useState<string[]>(template?.deviceIds.filter(id => targets.some(target => target.id === id)) ?? []);
  const [externalApproval, setExternalApproval] = useState(template?.externalApproval ?? false);
  const [name, setName] = useState(template?.name ?? '');
  const [description, setDescription] = useState(template?.description ?? '');
  const [approval, setApproval] = useState<AgentApproval>(template?.approval ?? 'auto');
  const [body, setBody] = useState(template?.prompt ?? initialPrompt);
  const [steps, setSteps] = useState<WorkflowStep[]>(template?.steps ?? []);
  const [busy, setBusy] = useState(false);
  const cleanSteps = steps.map(step => ({ title: step.title.trim(), ...(step.detail?.trim() ? { detail: step.detail.trim() } : {}) }))
    .filter(step => step.title);
  const variables = templateVariables(workflowText({ prompt: body, steps: cleanSteps }));
  const untitled = steps.some(step => !step.title.trim() && step.detail?.trim());
  const valid = Boolean(name.trim() && (body.trim() || cleanSteps.length) && !untitled);
  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    try {
      const saved = await window.agenmobi.invoke<AgentPromptTemplate>('saveAgentTemplate', {
        ...(template ? { id: template.id } : {}), name: name.trim(), prompt: body.trim(), steps: cleanSteps, description: description.trim(), approval,
        deviceIds, externalApproval,
      });
      toast.success(template ? t('editors.workflowUpdated') : t('editors.workflowSaved'));
      onSaved?.(saved);
      onClose();
    } catch (error) { toast.error(error); } finally { setBusy(false); }
  };
  return <Modal title={template ? t('editors.editWorkflow') : t('editors.newWorkflow')} subtitle={t('editors.workflowSubtitle')} onClose={onClose} width={640}
    footer={<>{untitled && <span className="hint tone-warn grow">{t('editors.untitledSteps')}</span>}<Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void save()}>{t('common.save')}</Button></>}>
    <form className="agent-form" onSubmit={event => void save(event)}>
      <div className="agent-form-row">
        <label>{t('editors.name')}<input value={name} maxLength={80} onChange={event => setName(event.target.value)} placeholder={t('editors.namePlaceholder')} required /></label>
        <label><span>{t('editors.description')} <span className="hint">{t('common.optional')}</span></span><input value={description} maxLength={200} onChange={event => setDescription(event.target.value)} placeholder={t('editors.descriptionPlaceholder')} /></label>
      </div>
      <label><span>{t('editors.instructions')} <span className="hint">{t('editors.instructionsHint')}</span></span>
        <textarea value={body} rows={3} maxLength={4000} onChange={event => setBody(event.target.value)}
          placeholder={t('editors.instructionsPlaceholder')} /></label>
      <div className="agent-field-block">
        <span className="agent-label">{t('editors.steps')} <span className="hint">{t('editors.stepsHint')}</span></span>
        <WorkflowFlow instructions={body} steps={steps} approval={approval} variables={variables} onChange={setSteps}
          targets={deviceIds.map(id => targets.find(target => target.id === id)?.name ?? '').filter(Boolean)} />
      </div>
      <p className="hint">{t('editors.varsHintPrefix')}<span className="mono">{t('editors.varsHintVar')}</span>{t('editors.varsHintSuffix')}
        {variables.length > 0 && <>{t('editors.currentVars')}{variables.map(item => <span key={item} className="agent-chip">{translateBuiltinVarName(item)}</span>)}</>}</p>
      <label className="agent-check"><input type="checkbox" checked={approval === 'before_phone'} onChange={event => setApproval(event.target.checked ? 'before_phone' : 'auto')} />
        <span><strong>{t('editors.approvalTitle')}</strong><span className="hint">{t('editors.approvalDesc')}</span></span></label>
      <details className="agent-advanced" open={deviceIds.length > 0 || externalApproval}>
        <summary>{t('editors.externalTrigger')}</summary>
        <div className="agent-field-block"><span className="agent-label">{t('editors.defaultDevices')} <span className="hint">{t('editors.defaultDevicesHint')}</span></span>
          <DevicePicker targets={targets} value={deviceIds} onChange={setDeviceIds} requireAvailable={false} /></div>
        <label className="agent-check"><input type="checkbox" checked={externalApproval} onChange={event => setExternalApproval(event.target.checked)} />
          <span><strong>{t('editors.externalApprovalTitle')}</strong><span className="hint">{t('editors.externalApprovalDesc')}</span></span></label>
      </details>
    </form>
  </Modal>;
}

/** Multi-select list of devices. Unavailable ones are shown but disabled when `requireAvailable`. */
export function DevicePicker({ targets, value, onChange, requireAvailable }: {
  targets: AgentTarget[];
  value: string[];
  onChange: (ids: string[]) => void;
  requireAvailable: boolean;
}) {
  const { t } = useLocale();
  const usable = targets.filter(target => requireAvailable ? target.available : target.schedulable);
  const all = usable.length > 0 && usable.every(target => value.includes(target.id));
  if (!targets.length) return <p className="hint">{t('editors.noUsableDevices')}</p>;
  return <div className="agent-devices">
    <div className="row between"><span className="hint">{t('editors.selectedCount', { count: value.length })}</span>
      {usable.length > 1 && <button type="button" className="link" onClick={() => onChange(all ? [] : usable.map(target => target.id))}>{all ? t('editors.deselectAll') : t('editors.selectAllAvailable')}</button>}</div>
    <div className="agent-device-list">
      {targets.map(target => {
        const disabled = requireAvailable ? !target.available : !target.schedulable;
        return <label key={target.id} className={disabled ? 'disabled' : ''}>
          <input type="checkbox" disabled={disabled} checked={value.includes(target.id)}
            onChange={event => onChange(event.target.checked ? [...value, target.id] : value.filter(id => id !== target.id))} />
          <span className="grow">{target.name}</span>
          {target.reason && requireAvailable && <span className="hint">{target.reason}</span>}
        </label>;
      })}
    </div>
  </div>;
}

function WeekdayPicker({ value, onChange }: { value: number[]; onChange: (days: number[]) => void }) {
  const { t } = useLocale();
  return <div className="agent-weekdays" role="group" aria-label={t('editors.weekdaysAria')}>
    {weekdayOrder.map(day => <button key={day} type="button" aria-pressed={value.includes(day)} className={value.includes(day) ? 'on' : ''}
      onClick={() => onChange(value.includes(day) ? value.filter(item => item !== day) : [...value, day])}>{weekdayShort(day)}</button>)}
  </div>;
}

export function ScheduleEditor({ schedule, templateId: presetTemplate, deviceId: presetDevice, onClose }: {
  schedule: AgentSchedule | null;
  templateId?: string;
  deviceId?: string;
  onClose: () => void;
}) {
  const { t, locale } = useLocale();
  const { state } = useApp();
  const toast = useToast();
  const templates = state.deviceAgent.templates.filter(item => !item.builtIn);
  const targets = agentTargets(state);
  const [templateId, setTemplateId] = useState(schedule?.templateId && templates.some(item => item.id === schedule.templateId)
    ? schedule.templateId : presetTemplate && templates.some(item => item.id === presetTemplate) ? presetTemplate : templates[0]?.id ?? '');
  const [deviceIds, setDeviceIds] = useState<string[]>(schedule ? [schedule.deviceId] : presetDevice ? [presetDevice] : []);
  const [frequency, setFrequency] = useState<'daily' | 'weekly'>(schedule?.frequency ?? 'daily');
  const [weekdays, setWeekdays] = useState<number[]>(schedule?.weekdays?.length ? schedule.weekdays : [1, 2, 3, 4, 5]);
  const [time, setTime] = useState(schedule?.time ?? '09:00');
  const [variables, setVariables] = useState<Record<string, string>>(schedule?.variables ?? {});
  const [busy, setBusy] = useState(false);
  const template = templates.find(item => item.id === templateId);
  const missing = template ? fillTemplate(workflowText(template), variables).missing : [];
  const valid = Boolean(template && deviceIds.length && time && (frequency === 'daily' || weekdays.length) && !missing.length);
  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    const failures: string[] = [];
    for (const deviceId of deviceIds) {
      try {
        await window.agenmobi.invoke('saveAgentSchedule', {
          ...(schedule ? { id: schedule.id } : {}), deviceId, templateId, frequency, time,
          ...(frequency === 'weekly' ? { weekdays } : {}),
          ...(template?.variables.length ? { variables: Object.fromEntries(template.variables.map(name => [name, variables[name] ?? ''])) } : {}),
          enabled: schedule?.enabled ?? true,
        });
      } catch (error) {
        failures.push(targets.find(target => target.id === deviceId)?.name ?? t('common.device'));
        if (deviceIds.length === 1) toast.error(error);
      }
    }
    setBusy(false);
    if (failures.length && deviceIds.length > 1) toast.push({ tone: 'warn', title: t('editors.scheduleFailedCount', { count: failures.length }), detail: failures.join(locale === 'zh-CN' ? '、' : ', ') });
    if (!failures.length) {
      toast.success(schedule ? t('editors.scheduleUpdated') : t('editors.schedulesAdded', { count: deviceIds.length }));
      onClose();
    }
  };
  return <Modal title={schedule ? t('editors.editSchedule') : t('editors.newSchedule')} subtitle={t('editors.scheduleSubtitle')} onClose={onClose} width={480}
    footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void save()}>{t('common.save')}</Button></>}>
    <div className="agent-form">
      {templates.length ? <label>{t('editors.workflow')}<select value={templateId} onChange={event => setTemplateId(event.target.value)}>
        {templates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label> : <p className="hint">{t('editors.createWorkflowFirst')}</p>}
      {template && <div className="agent-flow-preview"><WorkflowFlow compact steps={template.steps} approval={template.approval} variables={template.variables} /></div>}
      {template && <VariableFields names={template.variables} values={variables} onChange={setVariables} />}
      <div className="agent-form-row">
        <label>{t('editors.frequency')}<div className="segmented" role="tablist" aria-label={t('editors.frequency')}>
          {(['daily', 'weekly'] as const).map(value => <button key={value} type="button" role="tab" aria-selected={frequency === value}
            className={frequency === value ? 'active' : ''} onClick={() => setFrequency(value)}>{value === 'daily' ? t('editors.freqDaily') : t('editors.freqWeekly')}</button>)}
        </div></label>
        <label>{t('editors.time')}<input type="time" value={time} onChange={event => setTime(event.target.value)} required /></label>
      </div>
      {frequency === 'weekly' && <WeekdayPicker value={weekdays} onChange={setWeekdays} />}
      {schedule ? <p className="hint">{t('editors.deviceLabel', { name: targets.find(target => target.id === schedule.deviceId)?.name ?? t('common.removedDevice') })}</p>
        : <div className="agent-field-block"><span className="agent-label">{t('common.device')}</span>
          <DevicePicker targets={targets} value={deviceIds} onChange={setDeviceIds} requireAvailable={false} /></div>}
    </div>
  </Modal>;
}

/** Runs a template, or a one-off request, on one or more devices at once. */
export function RunModal({ templateId: presetTemplate, deviceIds: presetDevices, onClose }: {
  templateId?: string;
  deviceIds?: string[];
  onClose: () => void;
}) {
  const { t, locale } = useLocale();
  const { state } = useApp();
  const toast = useToast();
  const templates = state.deviceAgent.templates;
  const targets = useMemo(() => agentTargets(state), [state]);
  const [templateId, setTemplateId] = useState(presetTemplate ?? (templates.length ? templates[0].id : ''));
  const [prompt, setPrompt] = useState('');
  const [variables, setVariables] = useState<Record<string, string>>({});
  const defaultsFor = (id: string) => templates.find(item => item.id === id)?.deviceIds.filter(device => targets.some(target => target.id === device && target.available)) ?? [];
  const [deviceIds, setDeviceIds] = useState<string[]>(presetDevices ?? defaultsFor(presetTemplate ?? (templates.length ? templates[0].id : '')));
  const [message, setMessage] = useState('');
  const [files, setFiles] = useState<{ selectionId: string; labels: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const template = templates.find(item => item.id === templateId);
  const builtIn = Boolean(template?.builtIn);
  const videoAttached = files?.labels.filter(label => /\.mp4$/i.test(label)).length === 1;
  const text = template ? workflowText(template) : prompt;
  const names = templateVariables(text);
  const { missing } = fillTemplate(text, variables);
  const chosen = deviceIds.filter(id => targets.find(target => target.id === id && target.available && (!builtIn || target.kind === 'android')));
  const valid = state.agent.ready && Boolean(text.trim()) && !missing.length && chosen.length > 0 && (!builtIn || videoAttached);
  const chooseFiles = async () => {
    try {
      const next = await window.agenmobi.invoke<{ selectionId: string; labels: string[] } | null>('chooseFiles', { kind: 'attachments' });
      if (next) setFiles(next);
    } catch (error) { toast.error(error); }
  };
  const start = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      const result = await window.agenmobi.invoke<{ started: number; failed: { name: string; message: string }[] }>('runAgentTemplate', {
        deviceIds: chosen, ...(template ? { templateId: template.id, ...(message.trim() ? { message: message.trim() } : {}) } : { prompt: prompt.trim() }),
        ...(files ? { selectionId: files.selectionId } : {}),
        ...(names.length ? { variables: Object.fromEntries(names.map(name => [name, variables[name] ?? ''])) } : {}),
      });
      const sep = locale === 'zh-CN' ? '：' : ': ';
      if (result.started) toast.success(t('editors.runStarted', { count: result.started }), chosen.length > 2 ? t('editors.runQueueHint') : undefined);
      if (result.failed.length) toast.push({ tone: 'warn', title: t('editors.runPartialFailed', { count: result.failed.length }), detail: result.failed.map(item => `${item.name}${sep}${item.message}`).join('\n') });
      if (result.started) onClose();
    } catch (error) { toast.error(error, t('deviceAgent.notStarted')); } finally { setBusy(false); }
  };
  return <Modal title={t('editors.runTitle')} subtitle={t('editors.runSubtitle')} onClose={onClose} width={520}
    footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void start()}>{chosen.length > 1 ? t('editors.runOnCount', { count: chosen.length }) : t('common.run')}</Button></>}>
    <div className="agent-form">
      {!state.agent.ready && <p className="agent-alert">{t('editors.noModelAlert')}</p>}
      <label>{t('editors.content')}<select value={templateId} onChange={event => {
        setTemplateId(event.target.value);
        setVariables({});
        if (!presetDevices) setDeviceIds(defaultsFor(event.target.value));
      }}>
        <option value="">{t('editors.directPrompt')}</option>
        {templates.map(item => <option key={item.id} value={item.id}>{t('editors.workflowOption', { name: item.name })}</option>)}
      </select></label>
      {template ? <div className="agent-flow-preview"><WorkflowFlow compact steps={template.steps} approval={template.approval} variables={template.variables} /></div>
        : <textarea value={prompt} rows={4} maxLength={4000} onChange={event => setPrompt(event.target.value)} placeholder={t('editors.directPlaceholder')} />}
      <VariableFields names={names} values={variables} onChange={setVariables} multiline={builtIn ? '正文' : undefined} />
      {template && !builtIn && <label><span>{t('editors.runInputLabel')} <span className="hint">{t('editors.runInputHint')}</span></span>
        <textarea value={message} rows={3} maxLength={4000} onChange={event => setMessage(event.target.value)} placeholder={t('editors.runInputPlaceholder')} /></label>}
      <div className="agent-field-block"><span className="agent-label">{t('editors.attachments')} <span className="hint">{builtIn ? t('editors.attachmentsVideoHint') : t('editors.attachmentsHint')}</span></span>
        <div className="agent-attachments">
          {files?.labels.map(label => <span key={label} className="agent-attachment"><Icon name="file" size={12} />{label}</span>)}
          <Button size="sm" variant="secondary" icon="attach" onClick={() => void chooseFiles()}>{files ? t('editors.reselectFiles') : t('editors.addFiles')}</Button>
          {files && <button type="button" className="link agent-small" onClick={() => setFiles(null)}>{t('common.remove')}</button>}
        </div>
      </div>
      <div className="agent-field-block"><span className="agent-label">{t('common.device')}</span>
        <DevicePicker targets={builtIn ? targets.filter(target => target.kind === 'android') : targets} value={deviceIds} onChange={setDeviceIds} requireAvailable /></div>
    </div>
  </Modal>;
}
