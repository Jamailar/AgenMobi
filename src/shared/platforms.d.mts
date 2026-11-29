export type BuiltInPlatformId =
  | 'xiaohongshu' | 'douyin' | 'wechat' | 'kuaishou' | 'weibo' | 'bilibili' | 'zhihu' | 'qq'
  | 'google' | 'apple' | 'x' | 'reddit' | 'instagram' | 'facebook' | 'threads' | 'tiktok' | 'youtube'
  | 'linkedin' | 'pinterest' | 'snapchat' | 'discord' | 'telegram' | 'whatsapp' | 'line' | 'other';
export type CustomPlatformId = `custom-${string}`;
export type PlatformId = BuiltInPlatformId | CustomPlatformId;
export interface Platform { id: PlatformId; name: string; packageName: string | null; accountTypes: string[]; profileRead?: boolean; icon?: string }
export interface CustomPlatform extends Platform { id: CustomPlatformId }
export const platforms: (Platform & { id: BuiltInPlatformId })[];
export const platformIds: BuiltInPlatformId[];
export function platformOf(id: string, customPlatforms?: CustomPlatform[]): Platform;
export function platformForAccountType(type: string): BuiltInPlatformId | null;
