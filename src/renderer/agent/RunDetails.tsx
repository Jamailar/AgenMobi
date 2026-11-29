import { useEffect, useRef, useState } from 'react';
import { Icon } from '../icons';
import { Button, useToast } from '../ui';
import type { DeviceAgentRun } from '../types';

const toolText: Record<string, string> = {
  list_inputs: '查看附件', read_file: '阅读文件', read_web: '阅读网页', render_page: '网页截图', download: '下载',
  convert_image: '处理图片', write_file: '保存文字', submit_plan: '提交计划', send_to_phone: '传到手机', get_screen: '查看画面',
  list_apps: '查看应用', launch_app: '打开应用', tap: '点击', swipe: '滑动', long_press: '长按', type_text: '输入文字',
  press_key: '按键', request_confirmation: '请求确认', ask_user: '提问', list_workflows: '查看工作流', get_workflow: '阅读工作流', save_workflow: '保存工作流',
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
  const plan = run.plan;
  if (!plan) return null;
  return <div className={`agent-plan${run.confirmation?.kind === 'plan' ? ' pending' : ''}`}>
    <div className="row between"><strong>执行计划</strong>
      <span className="hint">{plan.approved === false ? '未批准' : plan.approved ? '已批准' : run.confirmation?.kind === 'plan' ? '等待你批准' : ''}</span></div>
    <p className="agent-plan-action">{plan.action}{plan.account ? ` · ${plan.account}` : ''}</p>
    {(plan.declaration || run.result?.requestedDeclaration || run.result?.declaration) &&
      <p className="hint">计划声明 · {plan.declaration || run.result?.requestedDeclaration || run.result?.declaration}
        {run.result?.verifiedDeclaration ? ` · 已回读 ${run.result.verifiedDeclaration}` : ' · 未回读'}</p>}
    {plan.title && <p className="agent-plan-title">{plan.title}</p>}
    {plan.body && <p className="agent-plan-body">{plan.body}</p>}
    {plan.tags?.length ? <p className="agent-plan-tags">{plan.tags.map(tag => `#${tag.replace(/^#/, '')}`).join(' ')}</p> : null}
    {plan.media?.length ? <div className="agent-plan-media">{plan.media.map(path => <Thumb key={path} runId={run.id} path={path} />)}</div> : null}
    {plan.notes && <p className="hint">{plan.notes}</p>}
  </div>;
}

export function Steps({ run }: { run: DeviceAgentRun }) {
  const steps = run.steps ?? [];
  if (!steps.length) return null;
  return <details className="agent-steps">
    <summary>{steps.length} 个步骤{steps.some(step => step.error) ? ` · ${steps.filter(step => step.error).length} 个出错` : ''}</summary>
    <ol>{steps.map((step, index) => <li key={index} className={step.error ? 'error' : ''}>
      <span>{toolText[step.tool] ?? step.tool}</span>{step.detail && <span className="hint"> {step.detail}</span>}
      {step.error && <span className="tone-danger"> · {step.error}</span>}
    </li>)}</ol>
  </details>;
}

export function Answers({ run }: { run: DeviceAgentRun }) {
  if (!run.answers?.length) return null;
  const labels: Record<string, string> = { topic: '主题', title: '标题', body: '正文', declaration: '内容声明', contentSource: '内容来源' };
  return <details className="agent-steps">
    <summary>已补充内容</summary>
    {run.answers.map((item, index) => <div key={index}>
      <p className="hint">{item.question}</p>
      {typeof item.answer === 'string' ? <p className="chat-text">{item.answer}</p>
        : Object.entries(item.answer).map(([name, value]) => <p className="chat-text" key={name}>{labels[name] ?? name}：{value}</p>)}
    </div>)}
  </details>;
}

/** Questions need information; action cards acknowledge a phone-side fix; plans need approval. */
export function ConfirmBox({ run }: { run: DeviceAgentRun }) {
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
    } catch (error) { toast.error(error, '操作未完成'); } finally { setBusy(null); }
  };
  return <div className={`agent-confirm${confirmation.kind === 'plan' ? ' plan' : ''}${question ? ' question' : ''}`}>
    {confirmation.kind === 'plan' ? <p>AI 已整理好计划，批准后才会操作手机。</p>
      : question ? <p><strong>AI 在问：</strong>{confirmation.summary}</p> : <p>{confirmation.summary}</p>}
    {structured ? confirmation.fields?.map(field => <label className="agent-field-block" key={field.name}>
      <span className="hint">{field.label}</span>
      <textarea value={fields[field.name] ?? ''} rows={field.name === 'topic' || field.name === 'body' ? 2 : 1}
        maxLength={field.name === 'topic' ? 4000 : field.name === 'body' ? 4096 : 100}
        required={field.required} onChange={event => setFields(previous => ({ ...previous, [field.name]: event.target.value }))} />
    </label>) : question && <textarea value={answer} rows={2} maxLength={4000} placeholder="输入回答"
      onChange={event => setAnswer(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(true); } }} />}
    <div className="row end">
      <Button size="sm" variant="ghost" disabled={Boolean(busy)} loading={busy === 'no'} onClick={() => void send(false)}>{confirmation.durable ? '取消任务' : question ? '不回答，结束' : '拒绝'}</Button>
      <Button size="sm" variant="primary" loading={busy === 'yes'} disabled={Boolean(busy) || (question && !hasAnswer)} onClick={() => void send(true)}>
        {confirmation.kind === 'action' ? '已处理，继续核对' : question ? '补充并继续' : confirmation.kind === 'plan' ? '批准计划' : '确认执行'}</Button>
    </div>
  </div>;
}
