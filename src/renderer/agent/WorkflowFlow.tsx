import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import { translateBuiltinVarName, useLocale } from '../i18n';
import { Icon, type IconName } from '../icons';
import type { AgentApproval, WorkflowStep } from '../types';

export const MAX_STEPS = 30;

/** Text with {{variables}} shown as chips. */
export function VarText({ text }: { text: string }) {
  useLocale();
  const parts = text.split(/(\{\{\s*[^{}\n]{1,40}?\s*\}\})/g);
  return <>{parts.map((part, index) => {
    const name = /^\{\{\s*(.+?)\s*\}\}$/.exec(part)?.[1];
    return name ? <span key={index} className="flow-var">{translateBuiltinVarName(name)}</span> : <Fragment key={index}>{part}</Fragment>;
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
  const { t, locale } = useLocale();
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
    ? <li className="flow-add" aria-hidden={false}><button type="button" onClick={() => insert(index)} title={t('flow.insertStepTitle')} aria-label={t('flow.insertStepAria')}><Icon name="plus" size={12} /></button></li> : null;

  const sep = locale === 'zh-CN' ? '、' : ', ';

  return <ol ref={list} className={`flow${compact ? ' compact' : ''}${editing ? ' editing' : ''}`} aria-label={t('flow.aria')}>
    <Terminal icon="send" title={t('flow.triggerTitle')}>
      {compact ? null : <>{t('flow.triggerDetail')}{variables.length > 0 && <>{t('flow.triggerVars')}{variables.map(name => <span key={name} className="flow-var">{translateBuiltinVarName(name)}</span>)}</>}
        {targets?.length ? t('flow.triggerDefaults', { names: targets.join(sep) }) : null}</>}
    </Terminal>
    {instructions?.trim() && !compact && <li className="flow-node flow-brief">
      <span className="flow-marker"><Icon name="file" size={12} /></span>
      <div className="flow-card"><strong>{t('flow.briefTitle')}</strong><span className="flow-detail clamp"><VarText text={instructions.trim()} /></span></div>
    </li>}
    {approval === 'before_phone' && <li className="flow-node flow-gate">
      <span className="flow-marker"><Icon name="check" size={12} /></span>
      <div className="flow-card"><strong>{t('flow.gateTitle')}</strong>{!compact && <span className="flow-detail">{t('flow.gateDetail')}</span>}</div>
    </li>}
    {adder(0)}
    {steps.map((step, index) => <Fragment key={index}>
      <li className="flow-node flow-step">
        <span className="flow-marker flow-index">{index + 1}</span>
        {editing ? <div className="flow-card flow-edit">
          <div className="flow-edit-head">
            <input className="flow-title-input" value={step.title} maxLength={60} placeholder={t('flow.stepPlaceholder')}
              aria-label={t('flow.stepAria', { index: index + 1 })} onChange={event => update(index, { title: event.target.value })}
              onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); insert(index + 1); } }} />
            <span className="flow-tools">
              <button type="button" disabled={index === 0} onClick={() => move(index, -1)} title={t('flow.moveUp')} aria-label={t('flow.moveUp')}><Icon name="chevronUp" size={13} /></button>
              <button type="button" disabled={index === steps.length - 1} onClick={() => move(index, 1)} title={t('flow.moveDown')} aria-label={t('flow.moveDown')}><Icon name="chevronDown" size={13} /></button>
              <button type="button" onClick={() => remove(index)} title={t('common.delete')} aria-label={t('flow.deleteStepAria')}><Icon name="close" size={13} /></button>
            </span>
          </div>
          <AutoTextarea className="flow-detail-input" value={step.detail ?? ''} maxLength={400} placeholder={t('flow.stepDetailPlaceholder')}
            aria-label={t('flow.stepDetailAria', { index: index + 1 })} onChange={event => update(index, { detail: event.target.value })} />
        </div> : <div className="flow-card">
          <strong><VarText text={step.title} /></strong>
          {step.detail && !compact && <span className="flow-detail"><VarText text={step.detail} /></span>}
        </div>}
      </li>
      {adder(index + 1)}
    </Fragment>)}
    {!steps.length && !editing && <li className="flow-node flow-step flow-free">
      <span className="flow-marker"><Icon name="ai" size={12} /></span>
      <div className="flow-card"><strong>{t('flow.freeTitle')}</strong>{!compact && <span className="flow-detail">{t('flow.freeDetail')}</span>}</div>
    </li>}
    {editing && steps.length < MAX_STEPS && <li className="flow-node flow-new">
      <span className="flow-marker"><Icon name="plus" size={12} /></span>
      <button type="button" className="flow-card flow-new-btn" onClick={() => insert(steps.length)}>{steps.length ? t('flow.addStep') : t('flow.addFirstStep')}</button>
    </li>}
    <Terminal icon="check" title={t('flow.terminalTitle')} tone="end">
      {compact ? null : t('flow.terminalDetail')}
    </Terminal>
  </ol>;
}
