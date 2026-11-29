import { useMemo, useState, type FormEvent } from 'react';
import { useApp } from '../app-context';
import { Button, Modal, useToast } from '../ui';
import { fillTemplate, templateVariables, workflowText } from '../../shared/agent-template.mjs';
import type { AgentApproval, AgentPromptTemplate, AgentSchedule, WorkflowStep } from '../types';
import { WorkflowFlow } from './WorkflowFlow';
import { Icon } from '../icons';
import { agentTargets, weekdayNames, weekdayOrder, type AgentTarget } from './shared';

/** One input per {{variable}}. */
export function VariableFields({ names, values, onChange, compact, multiline }: {
  names: string[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
  compact?: boolean;
  multiline?: string;
}) {
  if (!names.length) return null;
  return <div className={`agent-vars${compact ? ' compact' : ''}`}>
    {names.map(name => <label key={name}><span>{name}</span>
      {name === multiline ? <textarea value={values[name] ?? ''} rows={3} maxLength={500} placeholder={`填写${name}`}
        onChange={event => onChange({ ...values, [name]: event.target.value })} />
        : <input value={values[name] ?? ''} maxLength={500} placeholder={`填写${name}`}
          onChange={event => onChange({ ...values, [name]: event.target.value })} />}</label>)}
  </div>;
}

export function TemplateEditor({ template, initialPrompt = '', onClose, onSaved }: {
  template: AgentPromptTemplate | null;
  initialPrompt?: string;
  onClose: () => void;
  onSaved?: (template: AgentPromptTemplate) => void;
}) {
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
      toast.success(template ? '工作流已更新' : '工作流已保存');
      onSaved?.(saved);
      onClose();
    } catch (error) { toast.error(error); } finally { setBusy(false); }
  };
  return <Modal title={template ? '编辑工作流' : '新建工作流'} subtitle="用文字写清要求和步骤，AI 会按这个规范操作手机。可以手动运行、定时，或由外部调用触发。" onClose={onClose} width={640}
    footer={<>{untitled && <span className="hint tone-warn grow">有步骤缺少标题</span>}<Button variant="ghost" onClick={onClose}>取消</Button>
      <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void save()}>保存</Button></>}>
    <form className="agent-form" onSubmit={event => void save(event)}>
      <div className="agent-form-row">
        <label>名称<input value={name} maxLength={80} onChange={event => setName(event.target.value)} placeholder="例如：发小红书图文" required /></label>
        <label><span>用途 <span className="hint">选填</span></span><input value={description} maxLength={200} onChange={event => setDescription(event.target.value)} placeholder="一句话说明" /></label>
      </div>
      <label><span>说明 <span className="hint">总体要求、注意事项、怎样算完成</span></span>
        <textarea value={body} rows={3} maxLength={4000} onChange={event => setBody(event.target.value)}
          placeholder={'例如：把本次输入整理成小红书图文，标题不超过 20 字，正文口语化，结尾加 3–5 个话题，发布到{{账号}}。'} /></label>
      <div className="agent-field-block">
        <span className="agent-label">流程 <span className="hint">按顺序写操作步骤；回车新增下一步</span></span>
        <WorkflowFlow instructions={body} steps={steps} approval={approval} variables={variables} onChange={setSteps}
          targets={deviceIds.map(id => targets.find(target => target.id === id)?.name ?? '').filter(Boolean)} />
      </div>
      <p className="hint">用 <span className="mono">{'{{变量名}}'}</span> 标出每次可能不同的内容，运行时再填写。
        {variables.length > 0 && <> 当前变量：{variables.map(item => <span key={item} className="agent-chip">{item}</span>)}</>}</p>
      <label className="agent-check"><input type="checkbox" checked={approval === 'before_phone'} onChange={event => setApproval(event.target.checked ? 'before_phone' : 'auto')} />
        <span><strong>操作手机前先让我确认计划</strong><span className="hint">AI 先整理好要发的内容和图片，你批准后才动手机。定时运行时无法确认，会直接停止。</span></span></label>
      <details className="agent-advanced" open={deviceIds.length > 0 || externalApproval}>
        <summary>外部触发</summary>
        <div className="agent-field-block"><span className="agent-label">默认设备 <span className="hint">外部调用没有指定设备或账号时，在这些设备上运行；「运行」时也会预先选中</span></span>
          <DevicePicker targets={targets} value={deviceIds} onChange={setDeviceIds} requireAvailable={false} /></div>
        <label className="agent-check"><input type="checkbox" checked={externalApproval} onChange={event => setExternalApproval(event.target.checked)} />
          <span><strong>允许外部调用方批准</strong><span className="hint">打开后，MCP 客户端或 HTTP 调用方可以直接批准计划和确认请求。关闭时只能在 AgenMobi 里批准，外部只能回答问题或拒绝。</span></span></label>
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
  const usable = targets.filter(target => requireAvailable ? target.available : target.schedulable);
  const all = usable.length > 0 && usable.every(target => value.includes(target.id));
  if (!targets.length) return <p className="hint">还没有可用的设备。</p>;
  return <div className="agent-devices">
    <div className="row between"><span className="hint">已选 {value.length} 台</span>
      {usable.length > 1 && <button type="button" className="link" onClick={() => onChange(all ? [] : usable.map(target => target.id))}>{all ? '全不选' : '全选可用'}</button>}</div>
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
  return <div className="agent-weekdays" role="group" aria-label="星期">
    {weekdayOrder.map(day => <button key={day} type="button" aria-pressed={value.includes(day)} className={value.includes(day) ? 'on' : ''}
      onClick={() => onChange(value.includes(day) ? value.filter(item => item !== day) : [...value, day])}>{weekdayNames[day].slice(1)}</button>)}
  </div>;
}

export function ScheduleEditor({ schedule, templateId: presetTemplate, deviceId: presetDevice, onClose }: {
  schedule: AgentSchedule | null;
  templateId?: string;
  deviceId?: string;
  onClose: () => void;
}) {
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
        failures.push(targets.find(target => target.id === deviceId)?.name ?? '设备');
        if (deviceIds.length === 1) toast.error(error);
      }
    }
    setBusy(false);
    if (failures.length && deviceIds.length > 1) toast.push({ tone: 'warn', title: `${failures.length} 台未能添加`, detail: failures.join('、') });
    if (!failures.length) {
      toast.success(schedule ? '定时任务已更新' : `已添加 ${deviceIds.length} 个定时任务`);
      onClose();
    }
  };
  return <Modal title={schedule ? '编辑定时任务' : '添加定时任务'} subtitle="按这台电脑的本地时间，在 AgenMobi 运行时执行。" onClose={onClose} width={480}
    footer={<><Button variant="ghost" onClick={onClose}>取消</Button>
      <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void save()}>保存</Button></>}>
    <div className="agent-form">
      {templates.length ? <label>工作流<select value={templateId} onChange={event => setTemplateId(event.target.value)}>
        {templates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label> : <p className="hint">先在「工作流」里新建一个工作流。</p>}
      {template && <div className="agent-flow-preview"><WorkflowFlow compact steps={template.steps} approval={template.approval} variables={template.variables} /></div>}
      {template && <VariableFields names={template.variables} values={variables} onChange={setVariables} />}
      <div className="agent-form-row">
        <label>重复<div className="segmented" role="tablist" aria-label="重复">
          {(['daily', 'weekly'] as const).map(value => <button key={value} type="button" role="tab" aria-selected={frequency === value}
            className={frequency === value ? 'active' : ''} onClick={() => setFrequency(value)}>{value === 'daily' ? '每天' : '每周'}</button>)}
        </div></label>
        <label>时间<input type="time" value={time} onChange={event => setTime(event.target.value)} required /></label>
      </div>
      {frequency === 'weekly' && <WeekdayPicker value={weekdays} onChange={setWeekdays} />}
      {schedule ? <p className="hint">设备：{targets.find(target => target.id === schedule.deviceId)?.name ?? '已移除的设备'}</p>
        : <div className="agent-field-block"><span className="agent-label">设备</span>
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
      if (result.started) toast.success(`已在 ${result.started} 台设备上开始`, chosen.length > 2 ? '超过 2 台时会排队依次执行' : undefined);
      if (result.failed.length) toast.push({ tone: 'warn', title: `${result.failed.length} 台未开始`, detail: result.failed.map(item => `${item.name}：${item.message}`).join('\n') });
      if (result.started) onClose();
    } catch (error) { toast.error(error, '任务未开始'); } finally { setBusy(false); }
  };
  return <Modal title="运行工作流" subtitle="同一个要求可以同时交给多台设备，最多 2 台同时执行，其余排队。" onClose={onClose} width={520}
    footer={<><Button variant="ghost" onClick={onClose}>取消</Button>
      <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void start()}>{chosen.length > 1 ? `在 ${chosen.length} 台上运行` : '运行'}</Button></>}>
    <div className="agent-form">
      {!state.agent.ready && <p className="agent-alert">还没有可用的模型，请先在「设置 → AI 模型」中设置。</p>}
      <label>内容<select value={templateId} onChange={event => {
        setTemplateId(event.target.value);
        setVariables({});
        if (!presetDevices) setDeviceIds(defaultsFor(event.target.value));
      }}>
        <option value="">直接输入要求</option>
        {templates.map(item => <option key={item.id} value={item.id}>工作流 · {item.name}</option>)}
      </select></label>
      {template ? <div className="agent-flow-preview"><WorkflowFlow compact steps={template.steps} approval={template.approval} variables={template.variables} /></div>
        : <textarea value={prompt} rows={4} maxLength={4000} onChange={event => setPrompt(event.target.value)} placeholder="例如：打开微信，查看未读消息并总结。链接可以直接写在这里。" />}
      <VariableFields names={names} values={variables} onChange={setVariables} multiline={builtIn ? '正文' : undefined} />
      {template && !builtIn && <label><span>本次输入 <span className="hint">选填，要发布的文字、链接或补充要求</span></span>
        <textarea value={message} rows={3} maxLength={4000} onChange={event => setMessage(event.target.value)} placeholder="例如：用附件里的文章，语气轻松一点" /></label>}
      <div className="agent-field-block"><span className="agent-label">附件 <span className="hint">{builtIn ? '请添加一个 MP4 视频' : '图片、HTML、文本等，AI 会自己阅读和处理'}</span></span>
        <div className="agent-attachments">
          {files?.labels.map(label => <span key={label} className="agent-attachment"><Icon name="file" size={12} />{label}</span>)}
          <Button size="sm" variant="secondary" icon="attach" onClick={() => void chooseFiles()}>{files ? '重新选择' : '添加文件'}</Button>
          {files && <button type="button" className="link agent-small" onClick={() => setFiles(null)}>移除</button>}
        </div>
      </div>
      <div className="agent-field-block"><span className="agent-label">设备</span>
        <DevicePicker targets={builtIn ? targets.filter(target => target.kind === 'android') : targets} value={deviceIds} onChange={setDeviceIds} requireAvailable /></div>
    </div>
  </Modal>;
}
