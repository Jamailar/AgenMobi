import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { PNG } from 'pngjs';
import { fault } from '../shared/contracts.mjs';
import { observe, prepareXhsDeclaration } from './xhs-compose-skills.mjs';
import { DECLARATIONS, recognizeXhsComposePage } from './xhs-compose-actions.mjs';
import { getXhsCoverStrip, planXhsVideoAction, recognizeXhsVideoPage } from './xhs-video-pages.mjs';

import { getXhsComposeFields, isXhsComposeForeground, matchesXhsComposeControl, xhsComposePage } from './xhs-compose-page.mjs';

const observationSchema = z.object({ packageName: z.string(), nodes: z.array(z.object({}).passthrough()) }).passthrough();
const nonBlankCopy = z.string().refine(value => Boolean(value.trim()));
const contentSchema = z.object({ account: z.string().trim().min(1), title: nonBlankCopy, body: nonBlankCopy });
const mediaSchema = z.object({ filename: z.string().min(1), uri: z.string().min(1),
  durationSeconds: z.number().positive().optional(), albumName: z.string().optional() });
const same = (a, b) => String(a ?? '').normalize('NFKC').trim() === String(b ?? '').normalize('NFKC').trim();
const emptyTitle = /^(?:添加标题|填写标题|请输入标题|标题)$/u;
const emptyBody = /^(?:添加正文|添加作品描述|填写正文|输入正文|正文)$/u;

/** Durable media identity survives a handoff; UI verification never does. */
export function invalidateXhsVideoVerification(state) {
  // Older handoffs have no picker identity. Keep the manual intent so recovery
  // can explain how to preserve the draft instead of navigating out of it.
  if (state.manualCover && !state.coverHandoff) state.coverHandoff = { identity: null };
  Object.assign(state, { accountVerified: false, mediaVerified: false, mediaCandidate: false,
    coverSaved: false, coverPending: false, coverFrame: null, manualCover: false,
    declaration: null, declarationDone: false, phase: 'reverify' });
  if (state.recoveryDraft) state.recoveryDraft.needsRevalidation = true;
  delete state.albumSearch;
  delete state.expectedPages;
  delete state.lastPage;
  return state;
}

/** Fingerprint the original picker and its video, excluding the changing main preview
 * and selection outline. Persist only the digest, never screen pixels. */
export function xhsCoverIdentity(run, shot, observation) {
  const { media, content } = run.presetState;
  if (!run.id || !run.deviceId || !media?.uri || !content?.account ||
      shot.deviceId !== run.deviceId || observation.deviceId !== run.deviceId ||
      !shot.snapshotId || shot.snapshotId !== observation.snapshotId ||
      !/^[a-f0-9]{64}$/u.test(observation.windowInstance ?? '') ||
      recognizeXhsVideoPage(observation).id !== 'cover-picker') return null;
  const strip = getXhsCoverStrip(observation);
  if (!strip || !Object.values(strip).every(Number.isInteger) || strip.left < 0 || strip.top < 0 ||
      strip.right - strip.left < 90 || strip.bottom - strip.top < 16 ||
      shot.width !== observation.width || shot.height !== observation.height || !shot.pngBase64) return null;
  let image;
  try { image = PNG.sync.read(Buffer.from(shot.pngBase64, 'base64')); } catch { return null; }
  if (image.width !== shot.width || image.height !== shot.height) return null;
  const digest = createHash('sha256').update(JSON.stringify([run.id, run.deviceId, content.account, media.uri,
    media.filename, observation.windowInstance, image.width, image.height, strip.left, strip.top, strip.right, strip.bottom]));
  // Compare every pixel in nine interior patches, away from the moving
  // selection outline. Require several distinct, textured patches as well.
  const distinct = new Set();
  const top = strip.top + Math.floor((strip.bottom - strip.top) * 0.3);
  const bottom = strip.top + Math.floor((strip.bottom - strip.top) * 0.7);
  const tileWidth = (strip.right - strip.left) / 9;
  for (let tile = 0; tile < 9; tile++) {
    const left = strip.left + Math.floor(tileWidth * (tile + 0.3));
    const right = strip.left + Math.floor(tileWidth * (tile + 0.7));
    const patch = createHash('sha256');
    const colors = new Set();
    for (let row = top; row < bottom; row++) {
      const pixels = image.data.subarray(4 * (row * image.width + left), 4 * (row * image.width + right));
      patch.update(pixels);
      for (let offset = 0; colors.size < 8 && offset < pixels.length; offset += 4) {
        colors.add(pixels.readUInt32BE(offset) & 0xf0f0f000);
      }
    }
    const hash = patch.digest('hex');
    digest.update(hash);
    if (colors.size >= 8) distinct.add(hash);
  }
  return distinct.size >= 3 ? digest.digest('hex') : null;
}

/** Read both fields by their semantic role, never by searching all text for a value. */
export function inspectXhsVideoCopy(observation, content, { exact = false } = {}) {
  const fields = getXhsComposeFields(observation);
  if (recognizeXhsVideoPage(observation).id !== 'publish-form' || fields.length !== 2) {
    return { ready: false, conflict: true, reason: '当前编辑页无法唯一识别标题与正文，不能填写或报告完成' };
  }
  const [title, body] = fields;
  const matches = exact ? (screen, supplied) => screen?.replace(/\r\n/g, '\n') === supplied.replace(/\r\n/g, '\n') : same;
  const hasTitle = matches(title.text, content.title);
  const hasBody = matches(body.text, content.body);
  const conflict = (!hasTitle && Boolean(title.text?.trim()) && !emptyTitle.test(title.text.trim())) ||
    (!hasBody && Boolean(body.text?.trim()) && !emptyBody.test(body.text.trim()));
  return { ready: hasTitle && hasBody, hasTitle, hasBody, conflict,
    reason: conflict ? '当前草稿的标题或正文与本次内容不同，请保留该草稿并返回我的主页，再继续本次任务' : undefined };
}

const planSchema = z.object({ observation: observationSchema, options: z.object({}).passthrough() });
const plan = ({ observation, options }) => planXhsVideoAction(observation, options);
const planned = z.object({ page: z.object({ id: z.string() }).passthrough(), action: z.object({ kind: z.string() }).passthrough().nullable() }).passthrough();

/** Observed XHS save confirmation: the question and both adjacent buttons are required. */
function draftConfirmation(observation) {
  if (!isXhsComposeForeground(observation)) return null;
  const labels = node => [node.text, node.description].map(value => String(value ?? '').trim());
  const live = node => node.bounds && [node.bounds.left, node.bounds.top, node.bounds.right, node.bounds.bottom].every(Number.isFinite) &&
    node.bounds.left >= 0 && node.bounds.top >= 0 && node.bounds.right > node.bounds.left && node.bounds.bottom > node.bounds.top &&
    node.bounds.right <= observation.width && node.bounds.bottom <= observation.height && node.enabled !== false;
  const questions = observation.nodes.filter(node => live(node) && labels(node).includes('确认保存笔记至草稿箱吗?'));
  const cancel = observation.nodes.filter(node => live(node) && node.clickable === true && labels(node).includes('取消'));
  const confirm = observation.nodes.filter(node => live(node) && node.clickable === true && labels(node).includes('确定'));
  if (questions.length !== 1 || cancel.length !== 1 || confirm.length !== 1) return null;
  const q = questions[0].bounds, c = cancel[0].bounds, d = confirm[0].bounds;
  if (q.top < observation.height * 0.4 || q.bottom > observation.height * 0.6 || c.top <= q.bottom ||
      c.bottom > observation.height * 0.65 || c.top !== d.top || c.bottom !== d.bottom || c.right !== d.left ||
      c.left !== q.left || d.right !== q.right || Math.abs(c.right - observation.width / 2) > observation.width * 0.03) return null;
  const tap = (node, label) => ({ kind: 'tap', x: Math.floor((node.bounds.left + node.bounds.right) / 2),
    y: Math.floor((node.bounds.top + node.bounds.bottom) / 2), label });
  return { cancel: tap(cancel[0], '取消旧草稿保存确认以重新核对'), confirm: tap(confirm[0], '确认保留已有草稿') };
}

export function applyXhsRecoveryEffect(state, effect) {
  state.recoveryDraft ??= {};
  if (effect === 'cancelForRevalidation') {
    Object.assign(state.recoveryDraft, { needsRevalidation: true, cancelledForRevalidation: true,
      revalidationAttempts: (state.recoveryDraft.revalidationAttempts ?? 0) + 1 });
  } else state.recoveryDraft[effect] = true;
}

/** Executable skill contracts. The preset calls this registry on its normal path.
 * Inputs are data only; device calls and checkpoint writes stay in the existing runner context.
 */
export const xhsVideoSkills = {
  observe_page: {
    title: '读取并识别页面', preconditions: ['设备会话可读屏'], postconditions: ['控件树绑定本次截图', '返回页面识别证据'],
    inputSchema: z.object({}).strict(), outputSchema: z.object({ shot: z.object({ snapshotId: z.string() }).passthrough(), observation: observationSchema,
      page: z.object({ id: z.string() }).passthrough() }),
    async execute(_, { call }) {
      const { shot, view: observation } = await observe(call);
      return { shot, observation, page: recognizeXhsVideoPage(observation) };
    },
  },
  stage_media: {
    title: '复用或导入本次视频', preconditions: ['任务只有一个 MP4 附件', '路径通过工作区校验'],
    postconditions: ['传输任务成功且返回媒体 URI', '重复执行复用已完成传输'],
    inputSchema: z.object({ files: z.array(z.object({ name: z.string(), path: z.string() }).passthrough()), runId: z.string().min(1) }),
    outputSchema: z.object({ ready: z.boolean(), media: mediaSchema.optional() }),
    async execute({ files, runId }, { state, workspace, call, checkpoint, signal, wait = delay }) {
      const videos = files.filter(file => /\.mp4$/iu.test(file.name));
      if (videos.length !== 1) throw fault('XHS_VIDEO_REQUIRED', '请选择工作流并添加一个 MP4 视频');
      if (state.media) return { ready: true, media: mediaSchema.parse(state.media) };
      const file = await workspace.validatePhoneMediaPath(videos[0].path);
      let transfer = state.transfer;
      let job = transfer && await call('get_job', transfer).catch(error => {
        if (error.code !== 'NOT_FOUND') throw error;
        return null;
      });
      if (!job || !['queued', 'running', 'succeeded'].includes(job.status)) {
        transfer = await call('send_media', { files: [file.path], transferKey: runId }, '传入本次 MP4');
        state.transfer = transfer;
        await checkpoint();
        job = await call('get_job', transfer);
      }
      while (['queued', 'running'].includes(job.status)) {
        signal.throwIfAborted();
        await wait(500, undefined, { signal });
        job = await call('get_job', transfer);
      }
      const item = job.items?.length === 1 && job.items[0];
      if (job.status !== 'succeeded' || !item?.mediaUri || !item.filename) return { ready: false };
      const media = mediaSchema.parse({ filename: item.filename, durationSeconds: item.durationMs / 1000 || undefined,
        uri: item.mediaUri, albumName: item.albumName });
      state.media = media;
      await checkpoint();
      return { ready: true, media };
    },
  },
  verify_account: {
    title: '核对当前账号', preconditions: ['新读取的我的主页'], postconditions: ['账号标识完整匹配目标账号'],
    inputSchema: z.object({ observation: observationSchema, account: z.string().trim().min(1) }), outputSchema: z.object({ verified: z.boolean() }),
    execute({ observation, account }) {
      return { verified: recognizeXhsVideoPage(observation).id === 'profile' && observation.nodes.some(node =>
        node.bounds?.top < observation.height * 0.45 && [node.text, node.description].some(label =>
          same(String(label ?? '').replace(/^小红书号[:：]/u, '').trim(), account))) };
    },
  },
  recover_editor: {
    pages: [xhsComposePage.id],
    title: '保全已有草稿并返回', preconditions: ['本次会话尚未核对账号或编辑素材', '旧编辑页与保存入口均有唯一语义锚点'],
    postconditions: ['声明面板仅关闭', '旧草稿只保存不改写', '未知或丢弃提示不操作'],
    inputSchema: z.object({ observation: observationSchema }),
    outputSchema: planned.extend({ handled: z.boolean(), effect: z.string().optional() }),
    execute({ observation }, { state }) {
      const page = recognizeXhsVideoPage(observation);
      const stop = reason => ({ page, action: null, handled: true, reason });
      if (state.accountVerified || state.mediaVerified || state.mediaCandidate) return { page, action: null, handled: false };
      if (recognizeXhsComposePage(observation).page === 'declaration') {
        return { page: { ...page, id: 'declaration', title: '笔记内容声明' }, handled: true,
          action: { kind: 'back', label: '关闭旧草稿声明面板' } };
      }
      const confirmation = draftConfirmation(observation);
      if (confirmation) {
        const draft = state.recoveryDraft;
        if (!draft?.saveAttempted || draft.needsRevalidation) {
          if ((draft?.revalidationAttempts ?? 0) >= 1) return stop('已尝试取消并重核旧草稿，请手动确认保存状态后回到我的主页');
          return { page, handled: true, action: confirmation.cancel, effect: 'cancelForRevalidation' };
        }
        if (!draft.fingerprint || draft.confirmationAttempted) return stop('已请求保存旧草稿，请核对保存结果后回到我的主页');
        return { page, handled: true, action: confirmation.confirm, effect: 'confirmationAttempted' };
      }
      const fields = getXhsComposeFields(observation);
      const isForm = page.id === 'publish-form' && fields.length === 2;
      const label = node => [node.text, node.description].map(value => String(value ?? '').trim());
      const has = text => observation.nodes.some(node => label(node).includes(text));
      if (isForm) {
        const existing = fields.some((field, index) => field.text?.trim() && !(index ? emptyBody : emptyTitle).test(field.text.trim()));
        if (!existing) return { page, action: null, handled: false };
        const fingerprint = createHash('sha256').update(JSON.stringify(fields.map(field => field.text ?? ''))).digest('hex');
        if (state.recoveryDraft?.fingerprint && state.recoveryDraft.fingerprint !== fingerprint) return stop('旧草稿内容已变化，请手动保留草稿后回到我的主页');
        state.recoveryDraft ??= {};
        if (state.recoveryDraft.needsRevalidation) {
          if (!state.recoveryDraft.cancelledForRevalidation) {
            if ((state.recoveryDraft.revalidationAttempts ?? 0) >= 1) return stop('旧草稿恢复已重试一次，请手动保留后回到我的主页');
            state.recoveryDraft.revalidationAttempts = 1;
          }
          Object.assign(state.recoveryDraft, { needsRevalidation: false, cancelledForRevalidation: false,
            saveAttempted: false, confirmationAttempted: false, dialogAttempted: false });
        }
        state.recoveryDraft.fingerprint = fingerprint;
        if (state.recoveryDraft.saveAttempted) return stop('已点击存草稿，请确认旧草稿已保存并回到我的主页');
      } else {
        // This is only a continuation of a just-observed, unchanged old composer.
        // A resumed arbitrary dialog or a generic 保存 button is not sufficient evidence.
        if (!state.recoveryDraft?.fingerprint || state.recoveryDraft.dialogAttempted ||
            !isXhsComposeForeground(observation) ||
            !(has('继续编辑') || has('取消')) || !(has('存草稿') || has('保存草稿并退出'))) {
          return { page, action: null, handled: false };
        }
      }
      const targets = observation.nodes.filter(node => node.clickable === true && node.enabled !== false &&
        (isForm ? matchesXhsComposeControl(node, 'draft') : label(node).some(value => ['存草稿', '保存草稿并退出'].includes(value))) &&
        node.bounds && Object.values(node.bounds).every(Number.isFinite) && node.bounds.left >= 0 && node.bounds.top >= 0 &&
        node.bounds.right > node.bounds.left && node.bounds.bottom > node.bounds.top && node.bounds.right <= observation.width &&
        node.bounds.bottom <= observation.height && (!isForm || (node.bounds.top > observation.height * xhsComposePage.controls.draft.region.minTopRatio &&
          node.bounds.right <= observation.width * xhsComposePage.controls.draft.region.maxRightRatio)));
      if (targets.length !== 1) return isForm ? { page, action: null, handled: false } : stop('没有唯一的保留草稿退出入口，请手动保留草稿');
      const { left, right, top, bottom } = targets[0].bounds;
      return { page, handled: true, effect: isForm ? 'saveAttempted' : 'dialogAttempted',
        action: { kind: 'tap', x: Math.floor((left + right) / 2), y: Math.floor((top + bottom) / 2), label: '保留已有草稿并退出' } };
    },
  },
  navigate: {
    title: '进入创作或返回核对', preconditions: ['已识别的页面和唯一可操作控件'], postconditions: ['不产生发布、丢弃或保存旧草稿动作'],
    inputSchema: planSchema, outputSchema: planned,
    execute(input) {
      if (!['prepare', 'open-profile', 'return-to-account'].includes(input.options.phase)) throw fault('XHS_SKILL_INPUT', '导航阶段不受支持');
      return plan(input);
    },
  },
  select_media: {
    title: '核对并选择本次视频', preconditions: ['本次媒体 URI 与独立相册', '预览来源为本次点击的素材'],
    postconditions: ['预览时长匹配才确认素材', '多个已选素材不能前进'],
    inputSchema: planSchema, outputSchema: planned,
    execute(input) {
      const page = recognizeXhsVideoPage(input.observation);
      if (input.options.phase !== 'prepare' || !['album', 'album-filter', 'video-preview', 'video-selected', 'editor'].includes(page.id)) {
        return { page, action: null, reason: '当前页面或阶段不适合选择本次素材' };
      }
      return plan(input);
    },
  },
  prepare_cover: {
    pages: [xhsComposePage.id],
    title: '选择并核对封面', preconditions: ['当前视频身份已核对', '帧序号来自当前可见视频帧条'],
    postconditions: ['只选择当前帧或确认封面', '返回编辑页后才标记封面已保存'],
    inputSchema: planSchema, outputSchema: planned,
    execute(input) {
      if (!['open-cover', 'back-to-form', 'choose-cover-frame', 'confirm-cover'].includes(input.options.phase)) throw fault('XHS_SKILL_INPUT', '封面阶段不受支持');
      const page = recognizeXhsVideoPage(input.observation);
      if (!input.options.mediaVerified) return { page, action: null, reason: '请重新核对当前视频后设置封面' };
      if (page.id === 'publish-form' && inspectXhsVideoCopy(input.observation, input.options).conflict) {
        return { page, action: null, reason: '当前草稿与本次文案不符，请保留草稿后重新核对目标' };
      }
      return plan(input);
    },
  },
  prepare_copy: {
    pages: [xhsComposePage.id],
    title: '填写或核对编辑页文案', preconditions: ['本次视频身份已核对', '标题和正文角色唯一', '已有文本必须为空或与本次相同'],
    postconditions: ['冲突草稿不产生写入', '标题正文分别精确回读'],
    inputSchema: z.object({ observation: observationSchema, content: contentSchema, mediaVerified: z.boolean(), phase: z.string() }),
    outputSchema: planned.extend({ copy: z.object({ ready: z.boolean(), conflict: z.boolean() }).passthrough() }),
    execute({ observation, content, mediaVerified, phase }) {
      if (!['fill-title', 'fill-body', 'prepare'].includes(phase)) throw fault('XHS_SKILL_INPUT', '文案阶段不受支持');
      const copy = inspectXhsVideoCopy(observation, content);
      const page = recognizeXhsVideoPage(observation);
      if (!mediaVerified || copy.conflict) return { page, action: null, copy, reason: copy.reason ?? '请重新核对当前视频后填写文案' };
      return { ...planXhsVideoAction(observation, { ...content, phase }), copy };
    },
  },
  set_declaration: {
    pages: [xhsComposePage.id],
    title: '选择并回读内容声明', preconditions: ['已核对本次编辑页', '声明值与任务契约一致'],
    postconditions: ['重新打开声明面板核对选中状态', '返回编辑页'],
    inputSchema: z.object({ value: z.enum(DECLARATIONS) }).strict(), outputSchema: z.object({ ready: z.boolean() }),
    async execute({ value }, context) {
      if (!context.state?.accountVerified || !context.state?.mediaVerified) return { ready: false };
      return { ready: await prepareXhsDeclaration({ ...context, value,
        verifyTarget: observation => inspectXhsVideoCopy(observation, context.state.content).ready }) };
    },
  },
  verify_ready: {
    pages: [xhsComposePage.id],
    title: '发布前验收', preconditions: ['刚读取当前编辑页', '本次连续执行已核对账号、素材、封面与声明'],
    postconditions: ['标题正文分别匹配', '停在编辑页，绝不点击发布'],
    inputSchema: z.object({ observation: observationSchema, content: contentSchema, accountVerified: z.boolean(), mediaVerified: z.boolean(),
      coverSaved: z.boolean(), declarationDone: z.boolean() }), outputSchema: z.object({ ready: z.boolean() }),
    execute(input) {
      return { ready: input.accountVerified && input.mediaVerified && input.coverSaved && input.declarationDone &&
        inspectXhsVideoCopy(input.observation, input.content).ready };
    },
  },
};

export async function runXhsVideoSkill(name, input, context = {}) {
  const skill = Object.hasOwn(xhsVideoSkills, name) && xhsVideoSkills[name];
  if (!skill) throw fault('XHS_SKILL_UNKNOWN', '未找到小红书视频技能');
  const parsed = skill.inputSchema.parse(input);
  const output = skill.outputSchema.parse(await skill.execute(parsed, context));
  // Persist a compact trace, not screenshots/UI trees or coordinates that could be reused.
  if (context.state && context.checkpoint) {
    context.state.skill = { name, title: skill.title, outcome: output.ready === false || output.verified === false || output.page?.id === 'unknown' ||
      ('action' in output && !output.action) ? 'needs-check' : output.action ? 'planned' : 'checked' };
    await context.checkpoint();
  }
  return output;
}

export const xhsVideoSkillNames = Object.freeze(Object.keys(xhsVideoSkills));

/** Expected page families after one verified action; a surprise page invalidates identity. */
export function expectedXhsVideoPages(page, phase, action) {
  if (page === 'album-filter' && action.kind === 'swipe') return ['album-filter'];
  if (phase === 'return-to-account') return ['home', 'profile', 'album', 'album-filter', 'video-preview', 'video-selected', 'editor', 'publish-form', 'cover-preview', 'creation-menu'];
  if (phase === 'open-profile') return ['profile'];
  if (phase === 'open-cover') return ['cover-preview', 'cover-picker'];
  if (phase === 'choose-cover-frame') return ['cover-picker'];
  if (phase === 'confirm-cover') return ['cover-preview', 'publish-form'];
  if (phase === 'back-to-form' || action.kind === 'type_text') return ['publish-form'];
  return ({ home: ['creation-menu', 'album'], profile: ['creation-menu', 'album'], 'creation-menu': ['album'],
    album: ['album-filter', 'video-preview', 'video-selected'], 'album-filter': ['album'],
    'video-preview': ['video-selected'], 'video-selected': ['editor'], editor: ['publish-form'] })[page] ?? [];
}
