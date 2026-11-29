export type Locale = 'en' | 'zh-CN';

export interface LocaleOption {
  readonly id: Locale;
  readonly label: string;
}

export declare const SUPPORTED_LOCALES: readonly LocaleOption[];
export declare const STORAGE_KEY: string;
export declare function normalizeLocale(value: unknown): Locale | null;
export declare function detectLocale(language?: string | null): Locale;
export declare function interpolate(template: string, vars?: Record<string, string | number | undefined>): string;
