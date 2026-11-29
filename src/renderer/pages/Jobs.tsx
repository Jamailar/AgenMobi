import { useState } from 'react';
import { useApp } from '../app-context';
import { Icon, type IconName } from '../icons';
import { Button, Progress, type Tone } from '../ui';
import { jobName, jobText, timeAgo } from '../text';
import type { Job, JobKind, JobStatus } from '../types';

const kindIcon: Record<JobKind, IconName> = { pictures: 'image', videos: 'file', install: 'apk', launch: 'launch', screenshot: 'camera' };
const tone: Record<JobStatus, Tone | ''> = {
  queued: '', running: '', succeeded: 'live', failed: 'danger', unknown: 'warn', cancelled: '',
};

/** Batch device operations (pictures, APKs, apps, screenshots), newest first. */
export function JobsList() {
  const { state } = useApp();
  const jobs = state.jobs.slice().reverse();
  if (!jobs.length) return null;
  return <section className="block">
    <h2>批量操作</h2>
    <ul className="list">{jobs.map(job => <JobRow key={job.id} job={job} />)}</ul>
  </section>;
}

function JobRow({ job }: { job: Job }) {
  const { state, run } = useApp();
  const count = (status: JobStatus) => job.targets.filter(target => target.status === status).length;
  const done = count('succeeded');
  const failed = count('failed');
  const unknown = count('unknown');
  const active = count('running') + count('queued') > 0;
  const [open, setOpen] = useState(failed + unknown > 0);
  const summary = active ? `${done}/${job.targets.length}` : failed ? `${failed} 台失败` : unknown ? `${unknown} 台结果未知`
    : done === job.targets.length ? '完成' : '已取消';

  return <li className={`job${open ? ' open' : ''}`}>
    <button type="button" className="job-head" onClick={() => setOpen(!open)} aria-expanded={open}>
      <Icon name={kindIcon[job.kind]} size={16} />
      <span className="grow"><strong>{jobName[job.kind]}</strong><span className="muted"> · {job.targets.length} 台 · {timeAgo(job.createdAt)}</span></span>
      {active ? <span className="job-progress"><Progress parts={[{ value: done, tone: 'live' }, { value: failed + unknown, tone: 'danger' }, { value: job.targets.length - done - failed - unknown, tone: 'neutral' }]} /><span className="muted">{summary}</span></span>
        : <span className={`tone-${failed ? 'danger' : unknown ? 'warn' : done === job.targets.length ? 'live' : 'muted'}`}>{summary}</span>}
      <Icon name="chevronDown" size={14} className="chev" />
    </button>
    {open && <div className="job-body">
      {job.targets.map(target => <div key={target.deviceId} className="job-target">
        <div className="row between">
          <span>{state.devices.find(device => device.id === target.deviceId)?.name ?? '已移除的设备'}</span>
          <span className={`tone-${tone[target.status] || 'muted'}`}>{jobText[target.status]}</span>
        </div>
        {target.error && <p className="hint tone-danger">{target.error}</p>}
        {target.items?.filter(item => item.status !== 'succeeded' || (target.items?.length ?? 0) <= 3).map((item, index) =>
          <p key={index} className="hint"><span className="mono">{item.label}</span> · {jobText[item.status]}{item.error ? ` · ${item.error}` : ''}</p>)}
      </div>)}
      {(active || job.retryable) && <div className="row end">
        {active && <Button size="sm" variant="ghost" onClick={() => void run('cancelJob', { jobId: job.id })}>取消未开始的</Button>}
        {job.retryable && <Button size="sm" variant="secondary" onClick={() => void run('retryJob', { jobId: job.id })}>重试失败项</Button>}
      </div>}
    </div>}
  </li>;
}
