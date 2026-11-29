import { setTimeout as delay } from 'node:timers/promises';
import { fault } from '../shared/contracts.mjs';
import { appOperations } from './app-operations.mjs';
import { DECLARATIONS, planXhsComposeAction, recognizeXhsComposePage } from './xhs-compose-actions.mjs';
import { resolveXhsDeclaration } from './xhs-declaration.mjs';
import { planXhsPostAction } from './xhs-post-actions.mjs';
import { planXhsVideoAction, recognizeXhsVideoPage, XHS_PACKAGE } from './xhs-video-pages.mjs';

import { observe, act, progress, keyboardDone, prepareXhsDeclaration } from './xhs-compose-skills.mjs';
export { prepareXhsDeclaration } from './xhs-compose-skills.mjs';

const postIntent = { xhs_prepare_edit: 'edit', xhs_prepare_product: 'product', xhs_prepare_delete: 'delete' };
const labels = {
  compose: '笔记编辑页', declaration: '笔记内容声明', 'topic-picker': '话题建议',
  detail: '笔记详情', 'share-sheet': '笔记操作菜单', edit: '已发布笔记编辑页',
  'component-picker': '添加组件', 'product-source': '商品来源选择', unknown: '未识别的小红书页面',
};
const norm = value => String(value ?? '').normalize('NFKC').replace(/\s+/gu, '');

export function startXhsAppOperation(run, operation, input) {
  const state = { operation, input, page: '手机', next: appOperations[operation].title };
  if (operation === 'xhs_prepare_video') {
    const source = /^(?<declaration>(?:(?:内容声明|声明|内容来源|素材来源)[：:][^\r\n]+\r?\n)*)目标账号[：:](?<account>[^\n]+)\r?\n标题[：:](?<title>[^\n]+)\r?\n正文[：:](?<body>[\s\S]+)$/u.exec(run.prompt.trim())?.groups;
    if (!source || run.templateId || !['account', 'title', 'body'].every(key => source[key].trim() === input[key]) ||
        run.attachments?.files.filter(file => /\.mp4$/i.test(file.name)).length !== 1) {
      throw fault('XHS_INPUT_REQUIRED', '请在设备对话中分行填写「目标账号」「标题」「正文」，每项加冒号，并添加一个 MP4。');
    }
    // The declaration is optional; when one is given in the header it must be the run's own value.
    const requested = source.declaration ? resolveXhsDeclaration({ message: source.declaration }) : undefined;
    if (run.declaration && !DECLARATIONS.includes(run.declaration)) throw fault('XHS_DECLARATION', `不支持的内容声明「${run.declaration}」`);
    if (requested && requested !== run.declaration) throw fault('XHS_DECLARATION', '声明行与本次任务的声明不一致');
    state.content = input;
    state.declarationValue = run.declaration;
  }
  if (operation === 'xhs_set_declaration') {
    // The option must be the one this run's instruction names, so the model cannot pick one on its own.
    const requested = run.declaration ?? resolveXhsDeclaration({ message: run.prompt });
    if (!DECLARATIONS.includes(requested) || input.declaration !== requested) {
      throw fault('XHS_DECLARATION', requested ? `本次指令要求的声明是「${requested}」` : '本次指令没有指定要设置的声明选项');
    }
    state.authorizedDeclaration = requested;
  }
  if (operation === 'xhs_add_topic' && !norm(run.prompt).includes(norm(input.topic.replace(/^#/u, '')))) {
    throw fault('XHS_INPUT_REQUIRED', '请提供要添加的话题名称');
  }
  if (postIntent[operation] && ![input.account, input.noteTitle].every(value => norm(run.prompt).includes(norm(value)))) {
    throw fault('XHS_INPUT_REQUIRED', '请在要求中提供当前笔记的账号和完整标题');
  }
  return state;
}

const result = (state, status) => ({ status, message: `当前停在「${state.page}」。${state.next.replace(/[。！？]$/u, '')}。${
  status === 'blocked' ? '接手完成后，输入「继续」。' : ''
}` });

export async function runXhsAppOperation({ run, signal, call, checkpoint, verify }) {
  const state = run.presetState;
  const { operation, input } = state;
  if (operation === 'xhs_set_declaration') {
    const value = state.authorizedDeclaration;
    if (!DECLARATIONS.includes(value) || input.declaration !== value) {
      throw fault('XHS_DECLARATION', '检查点缺少本次核准的声明选项，请重新明确指定');
    }
    // A resumed/manual session must read back a fresh selection.
    state.declaration = {};
    const done = await prepareXhsDeclaration({ call, state, checkpoint, signal, verify, value });
    if (done) await progress(state, checkpoint, '笔记编辑页', `已回读确认选中「${value}」，可以核对其余设置`);
    return result(state, done ? 'succeeded' : 'blocked');
  }
  const attempts = new Map();
  let topicReads = 0;
  for (let step = 0; step < 16; step++) {
    signal.throwIfAborted();
    const { shot, view } = await observe(call);
    const compose = recognizeXhsComposePage(view);
    const video = recognizeXhsVideoPage(view);
    let decision;
    if (operation === 'xhs_inspect_page') {
      const page = compose.page !== 'unknown' ? compose :
        video.id !== 'unknown' ? { page: video.title, next: video.instruction } : planXhsPostAction(view, { intent: 'inspect' });
      await progress(state, checkpoint, labels[page.page] ?? page.page, page.next);
      return result(state, view.packageName === XHS_PACKAGE ? 'succeeded' : 'blocked');
    }
    if (operation === 'xhs_open_cover') {
      const planned = planXhsVideoAction(view, { phase: 'open-cover' });
      decision = { page: video.title, next: planned.reason ?? video.instruction,
        action: video.id === 'cover-picker' ? null : planned.action, done: video.id === 'cover-picker' };
    } else if (operation === 'xhs_add_topic') {
      const selectionAttempted = state.topicSelectionAttempted;
      const phase = selectionAttempted ? 'verify' : compose.page === 'topic-picker' ? 'select' : 'open';
      const planned = planXhsComposeAction(view, { intent: 'topic', phase, value: input.topic, selectionAttempted });
      decision = { ...planned, page: labels[planned.page] ?? planned.page };
      if (selectionAttempted && !decision.done && !decision.action) {
        decision.action = keyboardDone(view);
      }
      if (phase === 'select' && !decision.action && topicReads++ < 2) {
        await delay(900, undefined, { signal });
        continue;
      }
      if (phase === 'select' && !decision.action) {
        decision.next = '请核对话题建议。若没有唯一同名候选，可清掉正文末尾本次输入的搜索词';
      }
    } else {
      decision = planXhsPostAction(view, { intent: postIntent[operation], ...input, targetVerified: state.targetVerified });
    }
    if (decision.targetVerified) state.targetVerified = true;
    const { next, action } = decision;
    const page = labels[decision.page] ?? decision.page;
    await progress(state, checkpoint, page, action?.label ?? next);
    if (!action) return result(state, decision.done ? 'succeeded' : 'blocked');
    const key = JSON.stringify([page, action.kind, action.label, action.x, action.y, action.x1]);
    const count = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, count);
    if (count > (action.kind === 'swipe' ? 3 : 1)) {
      await progress(state, checkpoint, page, next);
      return result(state, 'blocked');
    }
    await act(call, shot, action);
    if (decision.effects?.topicSelectionAttempted) {
      state.topicSelectionAttempted = decision.effects.topicSelectionAttempted;
      await checkpoint();
    }
    await delay(500, undefined, { signal });
  }
  return result(state, 'blocked');
}
