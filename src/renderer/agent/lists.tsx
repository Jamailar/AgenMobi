import { useState } from 'react';
import { useApp } from '../app-context';
import { getLocale, useLocale } from '../i18n';
import { Confirm, Menu, Switch, useToast } from '../ui';
import type { AgentPromptTemplate, AgentSchedule } from '../types';
import { cadenceText, deviceName, runStatusLabel, runTone, shortDateTime } from './shared';

export function sortTemplates(templates: AgentPromptTemplate[]) {
  const loc = getLocale();
  return [...templates].sort((a, b) => Number(b.pinned) - Number(a.pinned)
    || (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '') || a.name.localeCompare(b.name, loc));
}

export function ScheduleList({ schedules, onEdit, showDevice = true }: {
  schedules: AgentSchedule[];
  onEdit: (schedule: AgentSchedule) => void;
  showDevice?: boolean;
}) {
  const { t } = useLocale();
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
    try { await window.agenmobi.invoke('runAgentScheduleNow', { id: schedule.id }); toast.success(t('lists.startedNow')); }
    catch (error) { toast.error(error, t('lists.couldNotStart')); } finally { setBusy(null); }
  };
  return <>
    <ul className="list">{schedules.map(schedule => {
      const template = templateOf(schedule);
      return <li key={schedule.id} className={`agent-schedule${schedule.enabled ? '' : ' off'}`}>
        <Switch checked={schedule.enabled} label={schedule.enabled ? t('lists.disable') : t('lists.enable')} disabled={busy === schedule.id} onChange={() => void toggle(schedule)} />
        <div className="grow agent-row-text">
          <strong>{template?.name ?? t('lists.deletedWorkflow')}</strong>
          <span className="hint">{showDevice ? `${deviceName(state, schedule.deviceId)} · ` : ''}{cadenceText(schedule)}
            {schedule.enabled && schedule.nextRunAt ? t('lists.nextRun', { time: shortDateTime(schedule.nextRunAt) }) : !schedule.enabled ? t('lists.disabled') : ''}</span>
          {schedule.lastStatus && <span className="agent-row-message" title={schedule.lastMessage}>
            <span className={runTone(schedule.lastStatus)}>{runStatusLabel(schedule.lastStatus)}</span>
            {schedule.lastRunAt ? ` · ${shortDateTime(schedule.lastRunAt)}` : ''}{schedule.lastMessage && schedule.lastStatus !== 'running' ? ` · ${schedule.lastMessage}` : ''}</span>}
        </div>
        <Menu items={[
          { label: t('lists.runOnceNow'), icon: 'send', disabled: busy === schedule.id || schedule.lastStatus === 'running' || !state.agent.ready, onSelect: () => void runNow(schedule) },
          { label: t('common.edit'), icon: 'edit', onSelect: () => onEdit(schedule) },
          { label: t('common.delete'), icon: 'trash', danger: true, onSelect: () => setDeleting(schedule) },
        ]} />
      </li>;
    })}</ul>
    {deleting && <Confirm title={t('lists.deleteScheduleTitle')} danger confirmLabel={t('common.delete')} onClose={() => setDeleting(null)}
      body={<p>{t('lists.deleteScheduleBody', { workflow: templateOf(deleting)?.name ?? t('lists.deletedWorkflow'), device: deviceName(state, deleting.deviceId) })}</p>}
      onConfirm={async () => {
        try { await window.agenmobi.invoke('deleteAgentSchedule', { id: deleting.id }); toast.success(t('lists.deletedScheduleToast')); }
        catch (error) { toast.error(error); }
      }} />}
  </>;
}
