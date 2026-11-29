export const SUPPORTED_LOCALES = [
  { id: 'en', label: 'English' },
  { id: 'zh-CN', label: '简体中文' },
];

export const STORAGE_KEY = 'agenmobi:locale';

export function normalizeLocale(value) {
  if (value === 'en' || value === 'zh-CN') return value;
  return null;
}

export function detectLocale(language) {
  return String(language ?? '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

export function interpolate(template, vars) {
  if (!vars) return template;
  return String(template).replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) =>
    Object.hasOwn(vars, key) && vars[key] !== undefined ? String(vars[key]) : match);
}
