import type { DeviceKey } from '../renderer/types';

export interface PhoneKeyInput {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export type PhoneKeyAction =
  | { action: 'ignore' }
  | { action: 'close' }
  | { action: 'key'; key: DeviceKey; shift: boolean; repeat: boolean };

export function isImeEvent(event: Partial<PhoneKeyInput> | null | undefined): boolean;

export function mapPhoneKeyEvent(
  event: PhoneKeyInput | null | undefined,
  options?: { isMac?: boolean },
): PhoneKeyAction;

export interface KeyboardQueue {
  enqueueText(text: string): void;
  enqueueKey(item: { key: DeviceKey; shift?: boolean; repeat?: boolean }): void;
  clear(): void;
}

export function createKeyboardQueue(options: {
  sendText: (text: string) => Promise<unknown>;
  sendKey: (key: DeviceKey, shift: boolean) => Promise<unknown>;
  onError?: (error: unknown) => void;
}): KeyboardQueue;
