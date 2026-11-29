import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type RefObject, type TextareaHTMLAttributes } from 'react';
import { Icon, type IconName } from './icons';
import { t, useLocale } from './i18n';
import { messageOf } from './text';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'ai';

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Plays an exit animation for an element React is about to remove: a detached copy is left in place,
 * marked `leaving`, and removed when its animation ends. Works whichever way the element is closed.
 */
function useExitGhost(ref: RefObject<HTMLElement | null>, duration = 180) {
  useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      if (!node || reducedMotion() || !node.isConnected) return;
      const rect = node.getBoundingClientRect();
      const ghost = node.cloneNode(true) as HTMLElement;
      ghost.classList.add('leaving');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.inert = true;
      if (getComputedStyle(node).position !== 'fixed') {
        Object.assign(ghost.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, margin: '0', zIndex: '90' });
      }
      document.body.appendChild(ghost);
      setTimeout(() => ghost.remove(), duration);
    };
  }, []);
}

/**
 * A sliding highlight behind the active tab of a `.tabs-pill` group. Returns a ref for the tab list;
 * the highlight follows `[aria-selected="true"]` and animates between tabs.
 */
export function useTabIndicator<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const place = () => {
      const active = list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!active) { list.style.setProperty('--ind-w', '0px'); return; }
      list.style.setProperty('--ind-x', `${active.offsetLeft}px`);
      list.style.setProperty('--ind-y', `${active.offsetTop}px`);
      list.style.setProperty('--ind-w', `${active.offsetWidth}px`);
      list.style.setProperty('--ind-h', `${active.offsetHeight}px`);
      if (!list.classList.contains('has-indicator')) requestAnimationFrame(() => list.classList.add('has-indicator', 'indicator-ready'));
    };
    place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(list);
    return () => observer?.disconnect();
  });
  return ref;
}

/** A textarea that grows with its content up to `maxHeight`. */
export function AutoTextarea({ maxHeight = 220, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { maxHeight?: number; ref?: RefObject<HTMLTextAreaElement | null> }) {
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = props.ref ?? own;
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = 'auto';
    const next = Math.min(element.scrollHeight + 2, maxHeight);
    element.style.height = `${next}px`;
    element.style.overflowY = element.scrollHeight + 2 > maxHeight ? 'auto' : 'hidden';
  }, [props.value, maxHeight]);
  return <textarea rows={1} {...props} ref={ref} />;
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
    className={`switch${checked ? ' on' : ''}`} onClick={() => onChange(!checked)}><span /></button>;
}

export function Button({ variant = 'secondary', icon, size = 'md', loading, children, className = '', ...rest }:
  { variant?: Variant; icon?: IconName; size?: 'sm' | 'md' | 'lg'; loading?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={`btn btn-${variant} btn-${size}${children ? '' : ' btn-icon'} ${className}`}
    aria-busy={loading || undefined} {...rest} disabled={rest.disabled || loading}>
    {loading ? <span className="spinner" aria-hidden="true" /> : icon && <Icon name={icon} size={size === 'sm' ? 15 : 17} />}
    {children && <span>{children}</span>}
  </button>;
}

export type Tone = 'neutral' | 'live' | 'ai' | 'warn' | 'danger';

export function Badge({ tone = 'neutral', icon, children, dot }: { tone?: Tone; icon?: IconName; children: ReactNode; dot?: boolean }) {
  return <span className={`badge badge-${tone}`}>{dot && <span className="badge-dot" />}{icon && <Icon name={icon} size={12} />}{children}</span>;
}

export function Kbd({ children }: { children: ReactNode }) { return <kbd className="kbd">{children}</kbd>; }

export function Empty({ icon, title, children, action }: { icon: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty">
    <div className="empty-icon"><Icon name={icon} size={26} /></div>
    <h3>{title}</h3>
    {children && <div className="empty-body">{children}</div>}
    {action}
  </div>;
}

export function Modal({ title, subtitle, onClose, children, footer, width = 480 }:
  { title: string; subtitle?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  useExitGhost(backdrop);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input, textarea, select, [data-autofocus]');
    (first ?? ref.current)?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); previous?.focus?.(); };
  }, [onClose]);
  return <div className="modal-backdrop" ref={backdrop} onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="modal" role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1} style={{ width }}>
      <header className="modal-header">
        <div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
        <Button variant="ghost" icon="close" aria-label={t('common.close')} onClick={onClose} />
      </header>
      <div className="modal-body">{children}</div>
      {footer && <footer className="modal-footer">{footer}</footer>}
    </div>
  </div>;
}

export function Segmented<T extends string>({ value, options, onChange, label }:
  { value: T; options: { value: T; label: string; count?: number }[]; onChange: (value: T) => void; label: string }) {
  return <div className="segmented" role="tablist" aria-label={label}>
    {options.map(option => <button key={option.value} type="button" role="tab" aria-selected={value === option.value}
      className={value === option.value ? 'active' : ''} onClick={() => onChange(option.value)}>
      {option.label}{option.count !== undefined && <span className="segmented-count">{option.count}</span>}
    </button>)}
  </div>;
}

export function Menu({ items, label }: { items: { label: string; icon: IconName; onSelect: () => void; danger?: boolean; disabled?: boolean }[]; label?: string }) {
  const { t } = useLocale();
  const menuLabel = label ?? t('common.moreActions');
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key); };
  }, [open]);
  return <div className="menu" ref={ref}>
    <Button variant="ghost" size="sm" icon="more" aria-label={menuLabel} aria-expanded={open} onClick={() => setOpen(!open)} />
    {open && <div className="menu-pop" role="menu">
      {items.map(item => <button key={item.label} role="menuitem" type="button" disabled={item.disabled}
        className={item.danger ? 'danger' : ''} onClick={() => { setOpen(false); item.onSelect(); }}>
        <Icon name={item.icon} size={15} />{item.label}
      </button>)}
    </div>}
  </div>;
}

export function Progress({ parts }: { parts: { value: number; tone: Tone }[] }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0) || 1;
  return <div className="progress" role="presentation">
    {parts.filter(part => part.value).map((part, index) => <span key={index} className={`progress-${part.tone}`} style={{ width: `${part.value / total * 100}%` }} />)}
  </div>;
}

// Toasts ----------------------------------------------------------------------------------------

export interface Toast { id: number; tone: 'info' | 'success' | 'error' | 'warn'; title: string; detail?: string }
interface ToastApi { push(toast: Omit<Toast, 'id'>): void; error(error: unknown, title?: string): void; success(title: string, detail?: string): void }
const ToastContext = createContext<ToastApi | null>(null);

export function useToast() {
  const api = useContext(ToastContext);
  if (!api) throw new Error('ToastProvider missing');
  return api;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<(Toast & { leaving?: boolean })[]>([]);
  const next = useRef(1);
  // Mark first so the toast can slide out, then remove it.
  const dismiss = useCallback((id: number) => {
    setToasts(current => current.map(toast => toast.id === id ? { ...toast, leaving: true } : toast));
    setTimeout(() => setToasts(current => current.filter(toast => toast.id !== id)), reducedMotion() ? 0 : 200);
  }, []);
  const push = useCallback((toast: Omit<Toast, 'id'>) => {
    const id = next.current++;
    setToasts(current => [...current.slice(-3), { ...toast, id }]);
    setTimeout(() => dismiss(id), toast.tone === 'error' ? 7000 : 3800);
  }, [dismiss]);
  const api = useRef<ToastApi>({
    push: toast => push(toast),
    error: (error, title) => push({ tone: 'error', title: title ?? t('common.actionFailed'), detail: messageOf(error) }),
    success: (title, detail) => push({ tone: 'success', title, detail }),
  });
  api.current.push = push;
  const icons: Record<Toast['tone'], IconName> = { info: 'info', success: 'check', error: 'alert', warn: 'alert' };
  return <ToastContext.Provider value={api.current}>
    {children}
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map(toast => <div key={toast.id} className={`toast toast-${toast.tone}${toast.leaving ? ' leaving' : ''}`}>
        <Icon name={icons[toast.tone]} size={16} />
        <div><strong>{toast.title}</strong>{toast.detail && <p>{toast.detail}</p>}</div>
        <button type="button" aria-label={t('app.closeToastAria')} onClick={() => dismiss(toast.id)}><Icon name="close" size={14} /></button>
      </div>)}
    </div>
  </ToastContext.Provider>;
}

// Confirm ---------------------------------------------------------------------------------------

export function Confirm({ title, body, confirmLabel, danger, onConfirm, onClose }:
  { title: string; body: ReactNode; confirmLabel: string; danger?: boolean; onConfirm: () => void | Promise<unknown>; onClose: () => void }) {
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  return <Modal title={title} onClose={onClose} width={400} footer={<>
    <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
    <Button variant={danger ? 'danger' : 'primary'} loading={busy} data-autofocus onClick={async () => {
      setBusy(true);
      try { await onConfirm(); onClose(); } finally { setBusy(false); }
    }}>{confirmLabel}</Button>
  </>}><div className="confirm-body">{body}</div></Modal>;
}
