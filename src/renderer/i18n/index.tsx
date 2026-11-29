import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { detectLocale, interpolate, normalizeLocale, STORAGE_KEY, SUPPORTED_LOCALES, type Locale } from './core.mjs';
import { en } from './en.mjs';
import { zhCN } from './zh-CN.mjs';

export { SUPPORTED_LOCALES, type Locale };
export type MessageKey = keyof typeof en;
export type MessageVars = Record<string, string | number | undefined>;

const dictionaries: Record<Locale, Record<MessageKey, string>> = {
  en,
  'zh-CN': zhCN,
};

function readInitialLocale(): Locale {
  try {
    const saved = normalizeLocale(typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null);
    if (saved) return saved;
  } catch { /* ignore storage errors */ }
  return detectLocale(typeof navigator !== 'undefined' ? navigator.language : 'en');
}

let currentLocale: Locale = readInitialLocale();
const listeners = new Set<() => void>();

function syncSideEffects(locale: Locale) {
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
  try {
    void window.agenmobi?.invoke('setLocale', { locale }).catch(() => {});
  } catch { /* ignore in tests */ }
}

syncSideEffects(currentLocale);

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(next: Locale) {
  const normalized = normalizeLocale(next) ?? 'en';
  if (normalized === currentLocale) return;
  currentLocale = normalized;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, normalized);
  } catch { /* ignore storage errors */ }
  syncSideEffects(normalized);
  for (const listener of listeners) listener();
}

export function t(key: MessageKey, vars?: MessageVars): string {
  const dict = dictionaries[currentLocale] ?? en;
  const template = dict[key] ?? en[key] ?? String(key);
  return interpolate(template, vars);
}

export function useI18n() {
  const [locale, setLocalState] = useState<Locale>(currentLocale);
  useEffect(() => {
    const update = () => setLocalState(currentLocale);
    listeners.add(update);
    syncSideEffects(currentLocale);
    return () => { listeners.delete(update); };
  }, []);
  const changeLocale = useCallback((next: Locale) => setLocale(next), []);
  const translate = useCallback((key: MessageKey, vars?: MessageVars) => {
    const dict = dictionaries[locale] ?? en;
    const template = dict[key] ?? en[key] ?? String(key);
    return interpolate(template, vars);
  }, [locale]);
  return { locale, setLocale: changeLocale, t: translate };
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const value = useI18n();
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

const I18nContext = createContext<ReturnType<typeof useI18n> | null>(null);

export function useLocale() {
  const ctx = useContext(I18nContext);
  const fallback = useI18n();
  return ctx ?? fallback;
}

const platformKeys: Record<string, MessageKey> = {
  xiaohongshu: 'platform.xiaohongshu',
  douyin: 'platform.douyin',
  wechat: 'platform.wechat',
  kuaishou: 'platform.kuaishou',
  weibo: 'platform.weibo',
  bilibili: 'platform.bilibili',
  zhihu: 'platform.zhihu',
  other: 'platform.other',
};

export function translatePlatformName(id: string, fallback: string): string {
  const key = platformKeys[id];
  return key ? t(key) : fallback;
}

const providerKeys: Record<string, MessageKey> = {
  dashscope: 'provider.dashscope',
  siliconflow: 'provider.siliconflow',
  custom: 'provider.custom',
};

export function translateProviderName(id: string | undefined, fallback: string): string {
  if (!id) return fallback;
  const key = providerKeys[id];
  if (!key) return fallback;
  if (currentLocale === 'en' && (fallback === '阿里云百炼' || fallback === '硅基流动' || fallback === '自定义供应商')) return t(key);
  if (currentLocale === 'zh-CN' && (fallback === 'Alibaba Cloud Bailian' || fallback === 'SiliconFlow' || fallback === 'Custom Provider')) return t(key);
  return fallback === '阿里云百炼' || fallback === '硅基流动' || fallback === '自定义供应商' ? t(key) : fallback;
}

const builtinVarKeys: Record<string, MessageKey> = {
  '主题': 'builtinVar.topic',
  '标题': 'builtinVar.title',
  '正文': 'builtinVar.body',
  '内容声明': 'builtinVar.declaration',
  '内容来源': 'builtinVar.contentSource',
  '封面': 'builtinVar.cover',
  '账号': 'builtinVar.account',
};

export function translateBuiltinVarName(name: string): string {
  const key = builtinVarKeys[name];
  return key ? t(key) : name;
}
