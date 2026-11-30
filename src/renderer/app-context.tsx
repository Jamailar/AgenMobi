import { createContext, useContext } from 'react';
import type { AiTab, AppState, JobKind, Page, PlatformId, SettingsTab, VideoEvent } from './types';

export interface AppApi {
  state: AppState;
  ports: Record<string, VideoEvent>;
  page: Page;
  /** Show a page; anything other than 'devices' covers the wall until the person goes back. */
  setPage(page: Page): void;
  settingsTab: SettingsTab;
  /** Show settings on a given tab, leaving any open device. */
  openSettings(tab?: SettingsTab): void;
  aiTab: AiTab;
  /** Show the AI page on a given tab, leaving any open device. */
  openAi(tab?: AiTab): void;
  selected: string[];
  setSelected(update: string[] | ((current: string[]) => string[])): void;
  /** Invoke a desktop command; errors become a toast and resolve to undefined. */
  run<T = unknown>(name: string, payload?: unknown, success?: string): Promise<T | undefined>;
  openConnect(): void;
  openLaunch(deviceIds: string[]): void;
  startJob(kind: Exclude<JobKind, 'launch' | 'videos'>, deviceIds: string[]): Promise<void>;
  editGroup(groupId?: string, deviceIds?: string[]): void;
  startSync(groupId: string): void;
  rename(deviceId: string): void;
  forget(deviceId: string): void;
  /** Add (no id) or edit an account; `deleting` opens straight to the delete confirmation. */
  openAccount(accountId?: string, preset?: { platform?: PlatformId; deviceId?: string }, deleting?: boolean): void;
  openDeviceContext(deviceId: string): void;
  openSims(deviceId: string): void;
  openSms(): void;
  openBalanceQuery(): void;
}

export const AppContext = createContext<AppApi | null>(null);

export function useApp() {
  const api = useContext(AppContext);
  if (!api) throw new Error('AppContext missing');
  return api;
}
