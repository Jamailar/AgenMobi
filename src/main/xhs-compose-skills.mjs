import { setTimeout as delay } from 'node:timers/promises';
import { fault } from '../shared/contracts.mjs';
import { DECLARATIONS, planXhsComposeAction, recognizeXhsComposePage } from './xhs-compose-actions.mjs';
const labels = { compose: '笔记编辑页', declaration: '笔记内容声明', 'topic-picker': '话题建议' };

export async function observe(call) {
  const shot = await call('get_screen', {});
  const view = await call('get_ui_tree', { snapshotId: shot.snapshotId });
  return { shot, view };
}

export async function act(call, shot, action) {
  const snapshotId = shot.snapshotId;
  if (action.kind === 'tap') return call('tap', { snapshotId, x: action.x, y: action.y }, action.label);
  if (action.kind === 'swipe') return call('swipe',
    { snapshotId, fromX: action.x1, fromY: action.y1, toX: action.x2, toY: action.y2, durationMs: action.durationMs }, action.label);
  if (action.kind === 'type_text') return call('type_text', { snapshotId, text: action.text }, action.label);
  if (action.kind === 'back') return call('press_key', { snapshotId, key: 'BACK' }, action.label);
  throw fault('XHS_ACTION', '无法识别当前安全动作');
}

export async function progress(state, checkpoint, page, next) {
  Object.assign(state, { page, next });
  await checkpoint();
}


export function keyboardDone(view) {
  const controls = view.nodes.filter(node => node.text === '完成' && node.clickable && node.enabled &&
    node.bounds.left > view.width * 0.8 && node.bounds.top > view.height * 0.5 && node.bounds.bottom < view.height * 0.75);
  if (!/\.CapaPostNotePlatformActivity$/u.test(view.activity) || controls.length !== 1) return null;
  const { left, top, right, bottom } = controls[0].bounds;
  return { kind: 'tap', x: (left + right) >> 1, y: (top + bottom) >> 1, label: '完成文字输入' };
}

/** Keep the phase after the exact declaration tap. Reopening the sheet verifies the persisted selection. */
export async function prepareXhsDeclaration({ call, state, checkpoint, signal, verify, verifyTarget, value }) {
  if (!DECLARATIONS.includes(value)) throw fault('XHS_DECLARATION', '需要明确指定可用的声明选项');
  state.declaration ??= {};
  for (let i = 0; i < 8; i++) {
    signal.throwIfAborted();
    const { shot, view } = await observe(call);
    const page = recognizeXhsComposePage(view).page;
    if (page === 'compose' && verifyTarget && !verifyTarget(view)) {
      await progress(state, checkpoint, '笔记编辑页', '当前草稿内容已变化，请保留草稿后重新核对本次视频与文案');
      return false;
    }
    if (page === 'compose' && state.declaration.verified === value) return true;
    let decision;
    if (page === 'declaration') {
      const checked = planXhsComposeAction(view, { intent: 'declaration', phase: 'verify', value });
      const attempted = state.declaration.attempted === value;
      const verified = checked.done || (attempted && checked.optionLabel && await verify?.(shot,
        `在小红书笔记内容声明面板，「${checked.optionLabel}」同一行右侧是否有已选中的实心圆和白色勾？只核对这行，未看清就回答否。`));
      if (verified) {
        state.declaration.verified = value;
        decision = { action: { kind: 'back', label: '关闭已核对的声明面板' } };
      } else if (attempted) {
        await progress(state, checkpoint, '笔记内容声明', `请确认「${value}」右侧已勾选，停在声明面板后继续`);
        return false;
      } else {
        decision = planXhsComposeAction(view, { intent: 'declaration', phase: 'select', value });
      }
    } else {
      decision = planXhsComposeAction(view, { intent: 'declaration', phase: 'open', value });
      if (!decision.action && [ 'compose', 'topic-picker' ].includes(page)) {
        decision = { ...decision, action: keyboardDone(view) };
      }
    }
    await progress(state, checkpoint, labels[page] ?? page, decision.action?.label ?? decision.next ?? '请回到笔记编辑页');
    if (!decision.action) return false;
    await act(call, shot, decision.action);
    if (page === 'declaration' && decision.action.kind === 'tap') {
      state.declaration.attempted = value;
      await checkpoint();
    }
    await delay(700, undefined, { signal });
  }
  return false;
}
