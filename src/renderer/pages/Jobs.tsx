import { useState } from 'react';
import { useApp } from '../app-context';
import { useLocale } from '../i18n';
import { Icon, type IconName } from '../icons';
import { Button, Progress, type Tone } from '../ui';
import { jobKindLabel, jobStatusLabel, timeAgo } from '../text';
import type { Job, JobKind, JobStatus } from '../types';

const kindIcon: Record<JobKind, IconName> = { pictures: 'image', videos: 'file', install: 'apk', launch: 'launch', screenshot: 'camera' };
const tone: Record<JobStatus, Tone | ''> = {
  queued: '', running: '', succeeded: 'live', failed: 'danger', unknown: 'warn', cancelled: '',
};

/** Batch device operations (pictures, APKs, apps, screenshots), newest first. */
export function JobsList({ history }: { history?: Job[] } = {}) {
  const { t } = useLocale();
  const { state } = useApp();
  const jobs = (history ?? state.jobs).slice().reverse();
  if (!jobs.length) return null;
  return <section className="block">
    {!history && <h2>{t('jobs.sectionTitle')}</h2>}
    <ul className="list">{jobs.map(job => <JobRow key={job.id} job={job} />)}</ul>
  </section>;
}

function JobRow({ job }: { job: Job }) {
  const { t } = useLocale();
  const { state, run } = useApp();
  const count = (status: JobStatus) => job.targets.filter(target => target.status === status).length;
  const done = count('succeeded');
  const failed = count('failed');
  const unknown = count('unknown');
  const active = count('running') + count('queued') > 0;
  const [open, setOpen] = useState(failed + unknown > 0);
  const summary = active ? `${done}/${job.targets.length}` : failed ? t('jobs.failedCount', { count: failed }) : unknown ? t('jobs.unknownCount', { count: unknown })
    : done === job.targets.length ? t('job.status.succeeded') : t('job.status.cancelled');

  return <li className={`job${open ? ' open' : ''}`}>
    <button type="button" className="job-head" onClick={() => setOpen(!open)} aria-expanded={open}>
      <Icon name={kindIcon[job.kind]} size={16} />
      <span className="grow"><strong>{jobKindLabel(job.kind)}</strong><span className="muted">{t('jobs.meta', { count: job.targets.length, time: timeAgo(job.createdAt) })}</span></span>
      {active ? <span className="job-progress"><Progress parts={[{ value: done, tone: 'live' }, { value: failed + unknown, tone: 'danger' }, { value: job.targets.length - done - failed - unknown, tone: 'neutral' }]} /><span className="muted">{summary}</span></span>
        : <span className={`tone-${failed ? 'danger' : unknown ? 'warn' : done === job.targets.length ? 'live' : 'muted'}`}>{summary}</span>}
      <Icon name="chevronDown" size={14} className="chev" />
    </button>
    {open && <div className="job-body">
      {window.agenmobi.web && <span className="muted">{[new Date(job.createdAt).toLocaleString(), job.packageName].filter(Boolean).join(" · ")}</span>}
      {job.targets.map(target => <div key={target.deviceId} className="job-target">
        <div className="row between">
          <span>{state.devices.find(device => device.id === target.deviceId)?.name ?? t('common.removedDevice')}</span>
          <span className={`tone-${tone[target.status] || 'muted'}`}>{jobStatusLabel(target.status)}</span>
        </div>
        {target.error && <p className="hint tone-danger">{target.error}</p>}
        {target.items?.filter(item => item.status !== 'succeeded' || (target.items?.length ?? 0) <= 3).map((item, index) =>
          <p key={index} className="hint"><span className="mono">{item.label}</span> · {jobStatusLabel(item.status)}{item.error ? ` · ${item.error}` : ''}</p>)}
      </div>)}
      {(active || job.retryable) && <div className="row end">
        {active && <Button size="sm" variant="ghost" onClick={() => void run('cancelJob', { jobId: job.id })}>{t('jobs.cancelPending')}</Button>}
        {job.retryable && <Button size="sm" variant="secondary" onClick={() => void run('retryJob', { jobId: job.id })}>{t('jobs.retryFailed')}</Button>}
      </div>}
    </div>}
  </li>;
}
