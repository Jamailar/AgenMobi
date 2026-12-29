import { useEffect, useState } from 'react';
import { useApp } from '../app-context';
import { useLocale } from '../i18n';
import { JobsList } from '../pages/Jobs';
import { Button, useTabIndicator, useToast } from '../ui';
import type { AgentPromptTemplate, DeviceAgentRun, Job } from '../types';

type ArchivedRun = Pick<DeviceAgentRun, 'id' | 'deviceId' | 'prompt' | 'status' | 'message' | 'createdAt' | 'templateId' | 'steps'> & {
  files: { id: string; name: string; size: number }[];
  content?: { title?: string; body?: string };
};
type Template = Pick<AgentPromptTemplate, 'id' | 'prompt' | 'name' | 'description' | 'steps'>;
type History = { jobs: Job[]; runs: ArchivedRun[]; templates: Template[] };

export function HistoryPanel() {
  const { state } = useApp();
  const { locale, t } = useLocale();
  const [history, setHistory] = useState<History>();
  const [tab, setTab] = useState<keyof History>('jobs');
  const [error, setError] = useState(false);
  const tabs = useTabIndicator<HTMLDivElement>();
  useEffect(() => {
    let alive = true;
    void window.agenmobi.invoke<History>('history').then(data => {
      if (alive) setHistory(data);
    }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, []);
  const jobs = new Map(history?.jobs.map(job => [job.id, job]));
  for (const job of state.jobs) jobs.set(job.id, job);
  const templates = history?.templates ?? [];
  const runs = history?.runs.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)) ?? [];
  const sections = [
    { id: 'jobs', name: t('jobs.sectionTitle'), count: jobs.size },
    { id: 'runs', name: t('web.runs'), count: runs.length },
    { id: 'templates', name: t('web.templates'), count: templates.length },
  ] as const;
  return <section className="web-history">
    <div className="tabs tabs-pill tabs-seg" role="tablist" aria-label={t('web.console')} ref={tabs}>
      {sections.map(section => section.count || section.id === 'jobs' ? <button key={section.id} type="button"
        role="tab" aria-selected={tab === section.id} className={tab === section.id ? 'active' : ''}
        onClick={() => setTab(section.id)}>{section.name}<span className="tab-count">{section.count}</span></button> : null)}
    </div>
    {error && <p className="hint tone-danger">{t('web.requestFailed')}</p>}
    {tab === 'jobs' && (jobs.size ? <JobsList history={[...jobs.values()]} /> : <p className="muted">{t('web.noJobs')}</p>)}
    {tab === 'runs' && runs.map(run => {
      const device = state.devices.find(device => device.id === run.deviceId);
      const name = templates.find(template => template.id === run.templateId)?.name;
      return <details className="web-record" key={run.id}>
        <summary>
          <div className="grow"><strong className="ellipsis">{name || run.prompt}</strong>
            <span className="muted">{device?.name ?? t('common.removedDevice')} · {new Date(run.createdAt).toLocaleString(locale)}</span>
          </div>
          <span className={run.status === 'succeeded' ? 'tone-live' : run.status === 'failed' ? 'tone-danger' : 'muted'}>
            {t(`agentRun.status.${run.status}`)}
          </span>
        </summary>
        <div className="web-record-body">
          <p>{run.prompt}</p>
          {run.message && <p>{run.message}</p>}
          {run.content?.title && <strong>{run.content.title}</strong>}
          {run.content?.body && <p>{run.content.body}</p>}
          {run.files.map(file => <Attachment key={file.id} file={file} />)}
          {Boolean(run.steps?.length) && <details>
            <summary>{t('runDetails.stepsSummary', { count: run.steps?.length })}</summary>
            <ol>{run.steps?.map((step, i) => <li key={i}>
              <strong>{step.tool}</strong> {step.detail}
              {step.error && <span className="tone-danger">{step.error}</span>}
            </li>)}</ol>
          </details>}
        </div>
      </details>;
    })}
    {tab === 'templates' && templates.map(template => <details key={template.id} className="web-record">
      <summary><div className="grow"><strong>{template.name}</strong><span className="muted ellipsis">{template.description}</span></div></summary>
      <div className="web-record-body">
        <p>{template.prompt}</p>
        <ol>{template.steps.map((step, i) => <li key={i}><strong>{step.title}</strong> {step.detail}</li>)}</ol>
      </div>
    </details>)}
  </section>;
}

function Attachment({ file }: { file: ArchivedRun['files'][number] }) {
  const { t } = useLocale();
  const [loading, setLoading] = useState(false);
  const toast = useToast();
  return <div className="row between web-file">
    <span className="ellipsis" title={file.name}>{file.name}</span>
    <span className="muted">{file.size >= 1024 ** 2 ? (file.size / 1024 ** 2).toFixed(1) + ' MiB' : Math.ceil(file.size / 1024) + ' KiB'}</span>
    <Button loading={loading} size="sm" onClick={async () => {
      setLoading(true);
      try { await window.agenmobi.web!.download(file.id, file.name); }
      catch (error) { toast.error(error); }
      finally { setLoading(false); }
    }}>{t('common.download')}</Button>
  </div>;
}
