import { z } from 'zod';

import { DECLARATIONS } from './xhs-compose-actions.mjs';
import { xhsVideoSkillNames } from './xhs-video-skills.mjs';

const empty = z.object({}).strict();
const account = z.string().trim().min(1).max(120);
const title = z.string().trim().min(1).max(100);
const ownedNote = z.object({ account, noteTitle: title }).strict();
const read = ['get_ui_tree'];
const touch = [...read, 'tap'];

/** Schemas describe callable abilities; the runner owns authorization and fresh UI verification. */
export const appOperations = {
  xhs_inspect_page: {
    app: '小红书', title: '识别当前页面',
    description: '只读识别小红书当前页面、可见控件和下一步，不操作手机。',
    requires: read, effect: 'read', inputSchema: empty,
  },
  xhs_prepare_video: {
    app: '小红书', title: '准备视频笔记', skills: xhsVideoSkillNames,
    description: '使用本次附件中唯一的 MP4，核对目标账号、选片、封面和文案，停在发布前；不发布。',
    requires: [...touch, 'type_text', 'press_key', 'launch_app', 'send_media', 'get_job'], effect: 'prepare',
    inputSchema: z.object({ account, title, body: z.string().trim().min(1).max(4096) }).strict(),
  },
  xhs_set_declaration: {
    app: '小红书', title: '设置内容声明',
    description: '在当前小红书笔记编辑页选择本次任务已明确指定的声明，回读选中结果并返回编辑页。',
    requires: [...touch, 'press_key'], effect: 'prepare',
    inputSchema: z.object({ declaration: z.enum(DECLARATIONS) }).strict(),
  },
  xhs_add_topic: {
    app: '小红书', title: '添加话题',
    description: '在当前笔记编辑页添加一个指定话题，核对实际选中结果；不发布。',
    requires: [...touch, 'type_text'], effect: 'prepare',
    inputSchema: z.object({ topic: z.string().trim().min(1).max(100) }).strict(),
  },
  xhs_open_cover: {
    app: '小红书', title: '打开封面编辑',
    description: '从当前笔记编辑页打开封面编辑并核对页面，供用户选择封面；不发布。',
    requires: touch, effect: 'prepare', inputSchema: empty,
  },
  xhs_prepare_edit: {
    app: '小红书', title: '打开已有笔记编辑',
    description: '用户须先打开自己指定的笔记；核对当前账号、笔记标题与归属后打开编辑页，不提交修改。',
    requires: [...touch, 'swipe'], effect: 'prepare', inputSchema: ownedNote,
  },
  xhs_prepare_product: {
    app: '小红书', title: '打开商品选择',
    description: '用户须先打开自己指定的笔记；核对当前账号、笔记标题与归属后，仅打开当前可见的商品选择入口，不选择商品或提交。',
    requires: [...touch, 'swipe'], effect: 'prepare', inputSchema: ownedNote,
  },
  xhs_prepare_delete: {
    app: '小红书', title: '准备删除笔记',
    description: '用户须先打开自己指定的笔记；核对当前账号、笔记标题与归属后停在删除入口，不删除或确认删除。',
    requires: [...touch, 'swipe'], effect: 'prepare', inputSchema: ownedNote,
  },
};

const normalize = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase().trim();
const aliases = ['小红书', 'xhs', 'xiaohongshu', 'rednote', 'com.xingin.xhs'];

/** Stable tool names, filtered by device support before any search results are exposed. */
export function availableAppOperations(info, { app, query } = {}) {
  const supported = new Set(info?.tools ?? []);
  const requestedApp = normalize(app);
  if (requestedApp && !aliases.includes(requestedApp)) return [];
  const words = normalize(query).split(/\s+/u).filter(Boolean);
  return Object.entries(appOperations).filter(([name, entry]) => {
    if (!entry.requires.every(required => supported.has(required))) return false;
    const searchable = normalize([name, entry.app, entry.title, entry.description, ...aliases].join(' '));
    return words.every(word => searchable.includes(word));
  }).map(([name]) => name);
}

/** Compact model-facing catalog; full parameter schemas remain on the typed tools. */
export function describeAppOperations(names) {
  return names.filter(name => Object.hasOwn(appOperations, name)).map(name => {
    const { app, title, description, effect, skills } = appOperations[name];
    return { name, app, title, description, effect, ...(skills ? { skills } : {}) };
  });
}

/** A recognized intent receives only its app operation, never unrestricted touch tools. */
export function scopeAppOperation(prompt) {
  if (!/小红书|xiaohongshu|rednote|\bxhs\b/iu.test(prompt)) return undefined;
  const choices = [
    [/删除|移除笔记/u, 'xhs_prepare_delete'],
    [/商品|挂商品|挂车/u, 'xhs_prepare_product'],
    [/发.*视频|视频.*发布|mp4/iu, 'xhs_prepare_video'],
    [/声明/u, 'xhs_set_declaration'],
    [/话题|标签/u, 'xhs_add_topic'],
    [/封面/u, 'xhs_open_cover'],
    [/编辑|修改/u, 'xhs_prepare_edit'],
  ];
  return choices.find(([pattern]) => pattern.test(prompt))?.[1];
}
