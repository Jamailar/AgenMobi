import { useState } from 'react';
import { useApp } from '../app-context';
import { Confirm, Menu, Switch, useToast } from '../ui';
import type { AgentPromptTemplate, AgentSchedule } from '../types';
import { cadenceText, deviceName, runStatusText, runTone, shortDateTime } from './shared';

export function sortTemplates(templates: AgentPromptTemplate[]) {
  return [...templates].sort((a, b) => Number(b.pinned) - Number(a.pinned)
    || (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '') || a.name.localeCompare(b.name, 'zh-CN'));
}

export function ScheduleList({ schedules, onEdit, showDevice = true }: {
  schedules: AgentSchedule[];
  onEdit: (schedule: AgentSchedule) => void;
  showDevice?: boolean;
}) {
  const { state } = useApp();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<AgentSchedule | null>(null);
  const templateOf = (schedule: AgentSchedule) => state.deviceAgent.templates.find(item => item.id === schedule.templateId);
  const toggle = async (schedule: AgentSchedule) => {
    setBusy(schedule.id);
    try {
      await window.agenmobi.invoke('saveAgentSchedule', {
        id: schedule.id, deviceId: schedule.deviceId, templateId: schedule.templateId, frequency: schedule.frequency, time: schedule.time,
        ...(schedule.frequency === 'weekly' ? { weekdays: schedule.weekdays } : {}), ...(schedule.variables ? { variables: schedule.variables } : {}),
        enabled: !schedule.enabled,
      });
    } catch (error) { toast.error(error); } finally { setBusy(null); }
  };
  const runNow = async (schedule: AgentSchedule) => {
    setBusy(schedule.id);
    try { await window.agenmobi.invoke('runAgentScheduleNow', { id: schedule.id }); toast.success('已开始执行'); }
    catch (error) { toast.error(error, '未能执行'); } finally { setBusy(null); }
  };
  return <>
    <ul className="list">{schedules.map(schedule => {
      const template = templateOf(schedule);
      return <li key={schedule.id} className={`agent-schedule${schedule.enabled ? '' : ' off'}`}>
        <Switch checked={schedule.enabled} label={schedule.enabled ? '停用' : '启用'} disabled={busy === schedule.id} onChange={() => void toggle(schedule)} />
        <div className="grow agent-row-text">
          <strong>{template?.name ?? '已删除的工作流'}</strong>
          <span className="hint">{showDevice ? `${deviceName(state, schedule.deviceId)} · ` : ''}{cadenceText(schedule)}
            {schedule.enabled && schedule.nextRunAt ? ` · 下次 ${shortDateTime(schedule.nextRunAt)}` : !schedule.enabled ? ' · 已停用' : ''}</span>
          {schedule.lastStatus && <span className="agent-row-message" title={schedule.lastMessage}>
            <span className={runTone(schedule.lastStatus)}>{runStatusText[schedule.lastStatus]}</span>
            {schedule.lastRunAt ? ` · ${shortDateTime(schedule.lastRunAt)}` : ''}{schedule.lastMessage && schedule.lastStatus !== 'running' ? ` · ${schedule.lastMessage}` : ''}</span>}
        </div>
        <Menu items={[
          { label: '立即执行一次', icon: 'send', disabled: busy === schedule.id || schedule.lastStatus === 'running' || !state.agent.ready, onSelect: () => void runNow(schedule) },
          { label: '编辑', icon: 'edit', onSelect: () => onEdit(schedule) },
          { label: '删除', icon: 'trash', danger: true, onSelect: () => setDeleting(schedule) },
        ]} />
      </li>;
    })}</ul>
    {deleting && <Confirm title="删除定时任务？" danger confirmLabel="删除" onClose={() => setDeleting(null)}
      body={<p>「{templateOf(deleting)?.name ?? '已删除的工作流'}」在 {deviceName(state, deleting.deviceId)} 上的计划将不再执行。</p>}
      onConfirm={async () => {
        try { await window.agenmobi.invoke('deleteAgentSchedule', { id: deleting.id }); toast.success('已删除定时任务'); }
        catch (error) { toast.error(error); }
      }} />}
  </>;
}

