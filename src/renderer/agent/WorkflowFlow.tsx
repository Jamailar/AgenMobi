import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import { Icon, type IconName } from '../icons';
import type { AgentApproval, WorkflowStep } from '../types';

export const MAX_STEPS = 30;

/** Text with {{variables}} shown as chips. */
export function VarText({ text }: { text: string }) {
  const parts = text.split(/(\{\{\s*[^{}\n]{1,40}?\s*\}\})/g);
  return <>{parts.map((part, index) => {
    const name = /^\{\{\s*(.+?)\s*\}\}$/.exec(part)?.[1];
    return name ? <span key={index} className="flow-var">{name}</span> : <Fragment key={index}>{part}</Fragment>;
  })}</>;
}

function Terminal({ icon, title, children, tone }: { icon: IconName; title: string; children?: ReactNode; tone?: string }) {
  return <li className={`flow-node flow-terminal${tone ? ` ${tone}` : ''}`}>
    <span className="flow-marker"><Icon name={icon} size={13} /></span>
    <div className="flow-card"><strong>{title}</strong>{children && <span className="flow-detail">{children}</span>}</div>
  </li>;
}

function AutoTextarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight + 2}px`;
  }, [props.value]);
  return <textarea ref={ref} rows={1} {...props} />;
}

/**
 * A workflow drawn as a vertical flow: trigger → (plan approval) → steps → report.
 * With `onChange`, step nodes become editable and can be added, reordered and removed.
 */
export function WorkflowFlow({ instructions, steps, approval, variables, onChange, compact, targets }: {
  instructions?: string;
  /** Names of the default devices outside triggers run on. */
  targets?: string[];
  steps: WorkflowStep[];
  approval: AgentApproval;
  variables: string[];
  onChange?: (steps: WorkflowStep[]) => void;
  compact?: boolean;
}) {
  const editing = Boolean(onChange);
  const focusIndex = useRef<number | null>(null);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (focusIndex.current === null) return;
    list.current?.querySelectorAll<HTMLInputElement>('.flow-title-input')[focusIndex.current]?.focus();
    focusIndex.current = null;
  });
  const update = (index: number, patch: Partial<WorkflowStep>) => onChange?.(steps.map((step, i) => i === index ? { ...step, ...patch } : step));
  const insert = (index: number) => {
    if (steps.length >= MAX_STEPS) return;
    focusIndex.current = index;
    onChange?.([...steps.slice(0, index), { title: '' }, ...steps.slice(index)]);
  };
  const move = (index: number, delta: number) => {
    const next = [...steps];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item);
    onChange?.(next);
  };
  const remove = (index: number) => onChange?.(steps.filter((_, i) => i !== index));
  const adder = (index: number) => editing && steps.length < MAX_STEPS && index < steps.length
    ? <li className="flow-add" aria-hidden={false}><button type="button" onClick={() => insert(index)} title="在这里插入步骤" aria-label="插入步骤"><Icon name="plus" size={12} /></button></li> : null;

  return <ol ref={list} className={`flow${compact ? ' compact' : ''}${editing ? ' editing' : ''}`} aria-label="工作流流程">
    <Terminal icon="send" title="触发">
      {compact ? null : <>手动运行、定时或外部调用，可带本次输入、附件和链接{variables.length > 0 && <>；变量 {variables.map(name => <span key={name} className="flow-var">{name}</span>)}</>}
        {targets?.length ? <>；默认设备 {targets.join('、')}</> : null}</>}
    </Terminal>
    {instructions?.trim() && !compact && <li className="flow-node flow-brief">
      <span className="flow-marker"><Icon name="file" size={12} /></span>
      <div className="flow-card"><strong>按说明理解要求、准备材料</strong><span className="flow-detail clamp"><VarText text={instructions.trim()} /></span></div>
    </li>}
    {approval === 'before_phone' && <li className="flow-node flow-gate">
      <span className="flow-marker"><Icon name="check" size={12} /></span>
      <div className="flow-card"><strong>提交计划，等你批准</strong>{!compact && <span className="flow-detail">AI 整理好要发的内容和图片；批准后才操作手机，拒绝则结束</span>}</div>
    </li>}
    {adder(0)}
    {steps.map((step, index) => <Fragment key={index}>
      <li className="flow-node flow-step">
        <span className="flow-marker flow-index">{index + 1}</span>
        {editing ? <div className="flow-card flow-edit">
          <div className="flow-edit-head">
            <input className="flow-title-input" value={step.title} maxLength={60} placeholder="这一步做什么，例如：打开小红书，点底部「+」"
              aria-label={`第 ${index + 1} 步`} onChange={event => update(index, { title: event.target.value })}
              onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); insert(index + 1); } }} />
            <span className="flow-tools">
              <button type="button" disabled={index === 0} onClick={() => move(index, -1)} title="上移" aria-label="上移"><Icon name="chevronUp" size={13} /></button>
              <button type="button" disabled={index === steps.length - 1} onClick={() => move(index, 1)} title="下移" aria-label="下移"><Icon name="chevronDown" size={13} /></button>
              <button type="button" onClick={() => remove(index)} title="删除" aria-label="删除步骤"><Icon name="close" size={13} /></button>
            </span>
          </div>
          <AutoTextarea className="flow-detail-input" value={step.detail ?? ''} maxLength={400} placeholder="具体做法和怎样算完成（选填）"
            aria-label={`第 ${index + 1} 步的说明`} onChange={event => update(index, { detail: event.target.value })} />
        </div> : <div className="flow-card">
          <strong><VarText text={step.title} /></strong>
          {step.detail && !compact && <span className="flow-detail"><VarText text={step.detail} /></span>}
        </div>}
      </li>
      {adder(index + 1)}
    </Fragment>)}
    {!steps.length && !editing && <li className="flow-node flow-step flow-free">
      <span className="flow-marker"><Icon name="ai" size={12} /></span>
      <div className="flow-card"><strong>AI 按说明自行操作</strong>{!compact && <span className="flow-detail">还没有拆分步骤</span>}</div>
    </li>}
    {editing && steps.length < MAX_STEPS && <li className="flow-node flow-new">
      <span className="flow-marker"><Icon name="plus" size={12} /></span>
      <button type="button" className="flow-card flow-new-btn" onClick={() => insert(steps.length)}>{steps.length ? '添加步骤' : '添加第一步'}</button>
    </li>}
    <Terminal icon="check" title="核对并汇报结果" tone="end">
      {compact ? null : '读屏确认后报告完成、需要处理或待核对'}
    </Terminal>
  </ol>;
}
