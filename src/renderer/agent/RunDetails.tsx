import { useEffect, useRef, useState } from 'react';
import { Icon } from '../icons';
import { useLocale, type MessageKey } from '../i18n';
import { Button, useToast } from '../ui';
import type { DeviceAgentRun } from '../types';

const toolKeys: Record<string, MessageKey> = {
  list_inputs: 'runDetails.tool.list_inputs',
  read_file: 'runDetails.tool.read_file',
  read_web: 'runDetails.tool.read_web',
  render_page: 'runDetails.tool.render_page',
  download: 'runDetails.tool.download',
  convert_image: 'runDetails.tool.convert_image',
  write_file: 'runDetails.tool.write_file',
  submit_plan: 'runDetails.tool.submit_plan',
  send_to_phone: 'runDetails.tool.send_to_phone',
  get_screen: 'runDetails.tool.get_screen',
  list_apps: 'runDetails.tool.list_apps',
  launch_app: 'runDetails.tool.launch_app',
  tap: 'runDetails.tool.tap',
  swipe: 'runDetails.tool.swipe',
  long_press: 'runDetails.tool.long_press',
  type_text: 'runDetails.tool.type_text',
  press_key: 'runDetails.tool.press_key',
  request_confirmation: 'runDetails.tool.request_confirmation',
  ask_user: 'runDetails.tool.ask_user',
  list_workflows: 'runDetails.tool.list_workflows',
  get_workflow: 'runDetails.tool.get_workflow',
  save_workflow: 'runDetails.tool.save_workflow',
};

const thumbnails = new Map<string, Promise<string | null>>();
function thumbnail(runId: string, path: string) {
  const key = `${runId}:${path}`;
  if (!thumbnails.has(key)) {
    thumbnails.set(key, window.agenmobi.invoke<string>('agentRunThumbnail', { runId, path }).catch(() => null));
    if (thumbnails.size > 300) thumbnails.delete(thumbnails.keys().next().value!);
  }
  return thumbnails.get(key)!;
}

function Thumb({ runId, path }: { runId: string; path: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => { let alive = true; void thumbnail(runId, path).then(value => { if (alive) setSrc(value); }); return () => { alive = false; }; }, [runId, path]);
  return <span className="agent-thumb" title={path}>{src ? <img src={src} alt="" /> : <Icon name="image" size={16} />}</span>;
}

export function Attachments({ run }: { run: DeviceAgentRun }) {
  const files = run.attachments?.files ?? [];
  const urls = run.attachments?.urls ?? [];
  if (!files.length && !urls.length) return null;
  return <div className="agent-attachments">
    {files.map(file => <span key={file.path} className="agent-attachment" title={file.name}><Icon name={file.kind === 'image' ? 'image' : 'file'} size={12} />{file.name}</span>)}
    {urls.map(url => <span key={url} className="agent-attachment" title={url}><Icon name="link" size={12} />{url.replace(/^https?:\/\//, '')}</span>)}
  </div>;
}

/** The plan the AI submitted before touching the phone. */
export function PlanCard({ run }: { run: DeviceAgentRun }) {
  const { t } = useLocale();
  const plan = run.plan;
  if (!plan) return null;
  return <div className={`agent-plan${run.confirmation?.kind === 'plan' ? ' pending' : ''}`}>
    <div className="row between"><strong>{t('runDetails.planTitle')}</strong>
      <span className="hint">{plan.approved === false ? t('runDetails.planRejected') : plan.approved ? t('runDetails.planApproved') : run.confirmation?.kind === 'plan' ? t('runDetails.planWaiting') : ''}</span></div>
    <p className="agent-plan-action">{plan.action}{plan.account ? ` · ${plan.account}` : ''}</p>
    {(plan.declaration || run.result?.requestedDeclaration || run.result?.declaration) &&
      <p className="hint">{t('runDetails.planDeclaration', { value: plan.declaration || run.result?.requestedDeclaration || run.result?.declaration })}
        {run.result?.verifiedDeclaration ? t('runDetails.verifiedDeclaration', { value: run.result.verifiedDeclaration }) : t('runDetails.unverifiedDeclaration')}</p>}
    {plan.title && <p className="agent-plan-title">{plan.title}</p>}
    {plan.body && <p className="agent-plan-body">{plan.body}</p>}
    {plan.tags?.length ? <p className="agent-plan-tags">{plan.tags.map(tag => `#${tag.replace(/^#/, '')}`).join(' ')}</p> : null}
    {plan.media?.length ? <div className="agent-plan-media">{plan.media.map(path => <Thumb key={path} runId={run.id} path={path} />)}</div> : null}
    {plan.notes && <p className="hint">{plan.notes}</p>}
  </div>;
}

export function Steps({ run }: { run: DeviceAgentRun }) {
  const { t } = useLocale();
  const steps = run.steps ?? [];
  if (!steps.length) return null;
  const errCount = steps.filter(step => step.error).length;
  return <details className="agent-steps">
    <summary>{t('runDetails.stepsSummary', { count: steps.length })}{errCount ? t('runDetails.stepsErrors', { count: errCount }) : ''}</summary>
    <ol>{steps.map((step, index) => <li key={index} className={step.error ? 'error' : ''}>
      <span>{toolKeys[step.tool] ? t(toolKeys[step.tool]) : step.tool}</span>{step.detail && <span className="hint"> {step.detail}</span>}
      {step.error && <span className="tone-danger"> · {step.error}</span>}
    </li>)}</ol>
  </details>;
}

export function Answers({ run }: { run: DeviceAgentRun }) {
  const { t, locale } = useLocale();
  if (!run.answers?.length) return null;
  const fieldKeys: Record<string, MessageKey> = {
    topic: 'runDetails.field.topic',
    title: 'runDetails.field.title',
    body: 'runDetails.field.body',
    declaration: 'runDetails.field.declaration',
    contentSource: 'runDetails.field.contentSource',
  };
  const sep = locale === 'zh-CN' ? '：' : ': ';
  return <details className="agent-steps">
    <summary>{t('runDetails.answersSummary')}</summary>
    {run.answers.map((item, index) => <div key={index}>
      <p className="hint">{item.question}</p>
      {typeof item.answer === 'string' ? <p className="chat-text">{item.answer}</p>
        : Object.entries(item.answer).map(([name, value]) => <p className="chat-text" key={name}>{fieldKeys[name] ? t(fieldKeys[name]) : name}{sep}{value}</p>)}
    </div>)}
  </details>;
}

/** Questions need information; action cards acknowledge a phone-side fix; plans need approval. */
export function ConfirmBox({ run }: { run: DeviceAgentRun }) {
  const { t } = useLocale();
  const toast = useToast();
  const [answer, setAnswer] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null);
  const reply = useRef<{ fingerprint: string; id: string } | null>(null);
  const confirmation = run.confirmation;
  useEffect(() => { setAnswer(''); setFields({}); reply.current = null; }, [confirmation?.id]);
  if (!confirmation) return null;
  const question = confirmation.kind === 'question';
  const structured = question && Boolean(confirmation.fields?.length);
  const answeredFields = Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, value.trim()]).filter(([, value]) => value));
  const hasAnswer = structured ? Object.keys(answeredFields).length > 0
    && !confirmation.fields?.some(field => field.required && !answeredFields[field.name]) : Boolean(answer.trim());
  const send = async (approved: boolean) => {
    if (busy || (question && approved && !hasAnswer)) return;
    setBusy(approved ? 'yes' : 'no');
    try {
      const payload = { id: run.id, confirmationId: confirmation.id, approved,
        ...(confirmation.revision ? { revision: confirmation.revision } : {}),
        ...(question && approved ? structured ? { fields: answeredFields } : { answer: answer.trim() } : {}) };
      const fingerprint = JSON.stringify(payload);
      if (reply.current?.fingerprint !== fingerprint) reply.current = { fingerprint, id: crypto.randomUUID() };
      await window.agenmobi.invoke('confirmDeviceAgent', { ...payload, replyId: reply.current.id });
    } catch (error) { toast.error(error, t('common.actionIncomplete')); } finally { setBusy(null); }
  };
  return <div className={`agent-confirm${confirmation.kind === 'plan' ? ' plan' : ''}${question ? ' question' : ''}`}>
    {confirmation.kind === 'plan' ? <p>{t('runDetails.planPrompt')}</p>
      : question ? <p><strong>{t('runDetails.aiQuestionPrefix')}</strong>{confirmation.summary}</p> : <p>{confirmation.summary}</p>}
    {structured ? confirmation.fields?.map(field => <label className="agent-field-block" key={field.name}>
      <span className="hint">{field.label}</span>
      <textarea value={fields[field.name] ?? ''} rows={field.name === 'topic' || field.name === 'body' ? 2 : 1}
        maxLength={field.name === 'topic' ? 4000 : field.name === 'body' ? 4096 : 100}
        required={field.required} onChange={event => setFields(previous => ({ ...previous, [field.name]: event.target.value }))} />
    </label>) : question && <textarea value={answer} rows={2} maxLength={4000} placeholder={t('runDetails.answerPlaceholder')}
      onChange={event => setAnswer(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(true); } }} />}
    <div className="row end">
      <Button size="sm" variant="ghost" disabled={Boolean(busy)} loading={busy === 'no'} onClick={() => void send(false)}>{confirmation.durable ? t('runDetails.cancelTask') : question ? t('runDetails.skipAnswer') : t('runDetails.reject')}</Button>
      <Button size="sm" variant="primary" loading={busy === 'yes'} disabled={Boolean(busy) || (question && !hasAnswer)} onClick={() => void send(true)}>
        {confirmation.kind === 'action' ? t('runDetails.actionHandled') : question ? t('runDetails.submitAnswer') : confirmation.kind === 'plan' ? t('runDetails.approvePlan') : t('runDetails.confirmRun')}</Button>
    </div>
  </div>;
}
