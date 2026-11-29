/**
 * Social platforms an account can belong to. Shared by the main process (validation, MCP, detection)
 * and the renderer (names, icons). Brand glyphs live in src/renderer/platform-icons.tsx.
 *
 * - packageName: the Android app, used to open the platform on the device that holds the account.
 * - accountTypes: Android AccountManager types (`adb shell dumpsys account`) that identify a signed-in account.
 *   Only some apps register one; the rest are entered by hand.
 */
export const platforms = [
  { id: 'xiaohongshu', name: '小红书', packageName: 'com.xingin.xhs', accountTypes: [], profileRead: true },
  { id: 'douyin', name: '抖音', packageName: 'com.ss.android.ugc.aweme', accountTypes: ['com.ss.android.ugc.aweme'] },
  { id: 'wechat', name: '微信', packageName: 'com.tencent.mm', accountTypes: ['com.tencent.mm.account'] },
  { id: 'kuaishou', name: '快手', packageName: 'com.smile.gifmaker', accountTypes: [] },
  { id: 'weibo', name: '微博', packageName: 'com.sina.weibo', accountTypes: ['com.sina.weibo.account'] },
  { id: 'bilibili', name: '哔哩哔哩', packageName: 'tv.danmaku.bili', accountTypes: [] },
  { id: 'zhihu', name: '知乎', packageName: 'com.zhihu.android', accountTypes: [] },
  { id: 'qq', name: 'QQ', packageName: 'com.tencent.mobileqq', accountTypes: ['com.tencent.mobileqq.account'] },
  { id: 'google', name: 'Google', packageName: null, accountTypes: ['com.google'] },
  { id: 'apple', name: 'Apple ID', packageName: null, accountTypes: [] },
  { id: 'x', name: 'X', packageName: 'com.twitter.android', accountTypes: ['com.twitter.android.auth.login'] },
  { id: 'reddit', name: 'Reddit', packageName: 'com.reddit.frontpage', accountTypes: ['com.reddit.account'] },
  { id: 'instagram', name: 'Instagram', packageName: 'com.instagram.android', accountTypes: [] },
  { id: 'facebook', name: 'Facebook', packageName: 'com.facebook.katana', accountTypes: ['com.facebook.auth.login'] },
  { id: 'threads', name: 'Threads', packageName: 'com.instagram.barcelona', accountTypes: [] },
  { id: 'tiktok', name: 'TikTok', packageName: 'com.zhiliaoapp.musically', accountTypes: [] },
  { id: 'youtube', name: 'YouTube', packageName: 'com.google.android.youtube', accountTypes: [] },
  { id: 'linkedin', name: 'LinkedIn', packageName: 'com.linkedin.android', accountTypes: ['com.linkedin.android'] },
  { id: 'pinterest', name: 'Pinterest', packageName: 'com.pinterest', accountTypes: ['com.pinterest'] },
  { id: 'snapchat', name: 'Snapchat', packageName: 'com.snapchat.android', accountTypes: [] },
  { id: 'discord', name: 'Discord', packageName: 'com.discord', accountTypes: [] },
  { id: 'telegram', name: 'Telegram', packageName: 'org.telegram.messenger', accountTypes: ['org.telegram.messenger', 'org.telegram.messenger.web'] },
  { id: 'whatsapp', name: 'WhatsApp', packageName: 'com.whatsapp', accountTypes: ['com.whatsapp'] },
  { id: 'line', name: 'LINE', packageName: 'jp.naver.line.android', accountTypes: ['jp.naver.line.android.account'] },
  { id: 'other', name: '其他', packageName: null, accountTypes: [] },
];

export const platformIds = platforms.map(platform => platform.id);

export function platformOf(id, customPlatforms = []) {
  return platforms.find(platform => platform.id === id)
    ?? customPlatforms.find(platform => platform.id === id)
    ?? platforms.at(-1);
}

/** Map an AccountManager type to a platform id, or null when it is not a social platform we know. */
export function platformForAccountType(type) {
  return platforms.find(platform => platform.accountTypes.includes(type))?.id ?? null;
}
