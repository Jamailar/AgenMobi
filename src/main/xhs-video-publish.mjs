import { setTimeout as delay } from 'node:timers/promises';
import { fault } from '../shared/contracts.mjs';
import { DECLARATIONS, planXhsComposeAction, recognizeXhsComposePage, xhsDeclarationTapIssue } from './xhs-compose-actions.mjs';
import { recognizeXhsVideoPage, XHS_PACKAGE } from './xhs-video-pages.mjs';
import { inspectXhsVideoCopy } from './xhs-video-skills.mjs';
import { isXhsPublication } from './video-task.mjs';

const clean = text => String(text ?? '').trim();
const labels = node => [...new Set([clean(node.text), clean(node.description)].filter(Boolean))];
const live = (node, view) => {
  const b = node.bounds;
  return node.enabled !== false && b && [b.left, b.top, b.right, b.bottom].every(Number.isFinite) &&
    b.left >= 0 && b.top >= 0 && b.right > b.left && b.bottom > b.top && b.right <= view.width && b.bottom <= view.height;
};
const matching = (view, text) => view.nodes.filter(node => live(node, view) && labels(node).includes(text));
const boundFrame = (run, { shot, observation }) => Boolean(shot?.snapshotId && shot.pngBase64 && shot.deviceId === run.deviceId &&
  observation?.deviceId === run.deviceId && observation.snapshotId === shot.snapshotId && observation.packageName === XHS_PACKAGE &&
  observation.width === shot.width && observation.height === shot.height && !observation.treeUnavailable && Array.isArray(observation.nodes));

// Older registrations can store the profile nickname in handle. It must match the
// nickname directly above the ID (the same header geometry used by account-profile).
export function verifyXhsPublishAccount(run, frame) {
  if (!boundFrame(run, frame) || recognizeXhsVideoPage(frame.observation).id !== 'profile') return null;
  const { videoTask: task, presetState: state } = run;
  if (!task?.accountId || !task.xhsAccountId || task.deviceId !== run.deviceId || !run.id || !state.media?.uri) return null;
  const view = frame.observation;
  const ids = view.nodes.filter(node => live(node, view) && node.bounds.bottom < view.height / 2 &&
    labels(node).some(label => /^小红书号\s*[:：]/u.test(label)));
  if (ids.length !== 1) return null;
  const idNode = ids[0];
  const values = labels(idNode).filter(label => /^小红书号\s*[:：]/u.test(label))
    .map(label => label.match(/^小红书号\s*[:：]\s*([a-z0-9_.-]{3,40})$/iu)?.[1]);
  const [actual] = values;
  if (!actual || !values.every(value => value === actual) || actual !== task.xhsAccountId) return null;
  const registeredId = clean(task.handle).replace(/^@/u, '');
  if (/^[a-z0-9_.-]{3,40}$/iu.test(registeredId) && registeredId !== actual) return null;
  const aliases = [task.handle, task.account].map(clean).filter(Boolean);
  if (!aliases.some(alias => alias.replace(/^@/u, '') === actual)) {
    const b = idNode.bounds;
    const names = view.nodes.filter(node => live(node, view) && /TextView$/u.test(node.className ?? '') &&
      clean(node.text) && node.bounds.left === b.left && node.bounds.bottom <= b.top &&
      b.top - node.bounds.bottom <= b.bottom - b.top);
    if (names.length !== 1 || !aliases.includes(clean(names[0].text))) return null;
  }
  return { runId: run.id, deviceId: run.deviceId, accountId: task.accountId, accountHandle: actual, mediaUri: state.media.uri };
}

function uniqueButton(view, text) {
  const nodes = matching(view, text);
  if (nodes.length !== 1) return null;
  const [node] = nodes;
  if (!node.clickable || node.bounds.top < view.height * 0.75 ||
      /EditText$/u.test(node.className ?? '')) return null;
  const b = node.bounds;
  const x = Math.floor((b.left + b.right) / 2), y = Math.floor((b.top + b.bottom) / 2);
  if (view.nodes.some(other => other !== node && live(other, view) && other.clickable && labels(other).length &&
      x >= other.bounds.left && x < other.bounds.right && y >= other.bounds.top && y < other.bounds.bottom)) return null;
  return { x, y, label: text };
}

const receipts = new Map([
  ['发布成功', 'published'], ['笔记发布成功', 'published'], ['笔记已发布', 'published'],
  ['笔记已提交', 'submitted'], ['提交成功', 'submitted'],
  ['笔记审核中', 'under_review'], ['已提交审核', 'under_review'], ['笔记已提交审核', 'under_review'],
  ['笔记发布失败', 'failed'], ['发布失败', 'failed'],
]);

// Only a dedicated publisher receipt, or a system Toast emitted inside the
// originating composer, can attest to a submission. Feed/profile/detail labels
// (including a matching old title and 审核中) are user-controlled content.
function readReceipt(view, content) {
  const compose = /(?:^|\.)CapaPostNotePlatformActivity$/u.test(view.activity);
  const resultActivity = /(?:^|\.)(?:[A-Za-z0-9_]*(?:Publish|Post)(?:Success|Result|Finish)Activity)$/u.test(view.activity);
  if (!compose && !resultActivity) return null;
  const nodes = view.nodes.filter(node => live(node, view));
  const ownToast = node => /^android\.widget\.Toast$/u.test(node.className ?? '');
  const receiptNodes = nodes.filter(node => (ownToast(node) || (resultActivity && !/EditText$/u.test(node.className ?? ''))) &&
    labels(node).every(label => label !== content.title && label !== content.body) && labels(node).some(label => receipts.has(label)));
  if (receiptNodes.length !== 1) return null;
  const states = new Set(receiptNodes.flatMap(node => labels(node).map(label => receipts.get(label)).filter(Boolean)));
  if (states.size !== 1) return null;
  const [outcome] = states;
  if (receiptNodes.some(ownToast)) return { outcome };
  const actions = outcome === 'failed' ? ['重新发布', '返回编辑'] : ['查看笔记', '分享笔记', '返回首页'];
  if (!actions.some(text => matching(view, text).some(node => node.clickable))) return null;
  const text = nodes.flatMap(labels).filter(label => label !== content.title && label !== content.body);
  const urls = [...new Set(text.filter(label =>
    /^https:\/\/www\.xiaohongshu\.com\/(?:explore|discovery\/item)\/[a-f\d]{24}$/iu.test(label)))];
  const ids = new Set([...urls.map(url => url.split('/').at(-1)),
    ...text.map(label => label.match(/^笔记\s*ID\s*[:：]\s*([a-f\d]{24})$/iu)?.[1]).filter(Boolean)]);
  if (ids.size > 1) return null;
  return { outcome, ...(ids.size === 1 ? { postId: [...ids][0] } : {}), ...(urls.length === 1 ? { postUrl: urls[0] } : {}) };
}

const outcomeText = {
  published: '小红书已显示本次笔记发布成功。',
  submitted: '小红书已接收本次笔记，公开状态待核实。',
  under_review: '小红书已接收本次笔记，正在审核。',
  failed: '小红书已显示本次笔记发布失败。',
  unknown: '已尝试提交，尚未取得可核实的本次发布结果，请在手机上核对。',
};

export async function submitXhsVideo({ run, frame, read, tap, markPublishAttempt, savePublishEvidence, signal, wait = delay }) {
  const state = run.presetState;
  const proof = state.publishAccount;
  const task = run.videoTask;
  const blocked = message => ({ status: 'blocked', message });
  const images = task?.operation === 'xhs_publish_images';
  const items = state.media?.items ?? [];
  const expectedDeclaration = state.declarationValue;
  const coverRequired = Boolean(state.coverRequired || task?.variables?.封面);
  if (!isXhsPublication(task) || task.deviceId !== run.deviceId || !proof ||
      proof.runId !== run.id || proof.deviceId !== run.deviceId || proof.accountId !== task.accountId ||
      proof.accountHandle !== task.xhsAccountId || proof.mediaUri !== state.media?.uri || !state.accountVerified ||
      !state.mediaVerified || (coverRequired && !state.coverSaved) ||
      (expectedDeclaration && (!state.declarationDone || !DECLARATIONS.includes(expectedDeclaration) || state.declaration?.verified !== expectedDeclaration)) ||
      (images && (!Number.isInteger(task.imageCount) || task.imageCount < 1 || task.imageCount > 9 || items.length !== task.imageCount ||
        items.some(item => !item.uri) || new Set(items.map(item => item.uri)).size !== task.imageCount)) ||
      state.content?.account !== task.account ||
      !boundFrame(run, frame) || recognizeXhsComposePage(frame.observation).page !== 'compose' ||
      !inspectXhsVideoCopy(frame.observation, state.content, { exact: true }).ready) {
    return blocked('当前编辑页缺少本次账号、视频、文案、封面或声明的核对记录，请重新核对。');
  }
  const button = uniqueButton(frame.observation, '发布笔记');
  if (!button || matching(frame.observation, '确认并发布').length || matching(frame.observation, '声明内容来源').length) {
    return blocked('无法唯一识别当前编辑页的发布按钮，请核对手机页面。');
  }
  if (!markPublishAttempt || !savePublishEvidence) throw fault('XHS_EVIDENCE_REQUIRED', '需要可持久化的发布记录和回执存储');
  const mark = (phase, snapshotId) => markPublishAttempt({ phase, snapshotId, accountHandle: proof.accountHandle });
  signal.throwIfAborted();
  // "发布笔记" can be the *final* control. Persist before dispatch even on builds
  // that usually open a second sheet. No subsequent branch can repeat this tap.
  await mark('compose', frame.shot.snapshotId);
  const seen = new Set([frame.shot.snapshotId]);
  let latest, confirmed = false, selected = false;
  let result = { outcome: 'unknown' };
  const observeAfterTap = async () => {
    const current = await read().catch(() => null);
    if (!current || !boundFrame(run, current) || seen.has(current.shot.snapshotId)) return null;
    seen.add(current.shot.snapshotId);
    latest = current.shot;
    return current;
  };
  try {
    await tap({ kind: 'tap', ...button }, frame.shot);
    for (let i = 0; i < 30; i++) {
      signal.throwIfAborted();
      const current = await observeAfterTap();
      if (!current) break;
      const view = current.observation;
      const receipt = readReceipt(view, state.content);
      if (receipt) { result = receipt; break; }
      if (!confirmed && recognizeXhsComposePage(view).page === 'declaration' && matching(view, '声明内容来源').length === 1) {
        const confirm = uniqueButton(view, '确认并发布');
        if (!confirm) break;
        const value = state.declarationValue;
        // Without a requested declaration the sheet is confirmed as shown; with one, it must be selected first.
        const check = value ? planXhsComposeAction(view, { intent: 'declaration', phase: 'verify', value }) : { done: true };
        if (check.done) {
          if (value && xhsDeclarationTapIssue(view, { ...confirm, value })) break;
          // A fresh declaration sheet proves the first control opened this step.
          await mark('confirm', current.shot.snapshotId);
          confirmed = true;
          latest = null;
          await tap({ kind: 'tap', ...confirm }, current.shot);
          continue;
        }
        if (selected || !check.optionLabel) break;
        const { action } = planXhsComposeAction(view, { intent: 'declaration', phase: 'select', value });
        if (!action || xhsDeclarationTapIssue(view, { ...action, value })) break;
        selected = true;
        await tap(action, current.shot);
        continue;
      }
      const uploading = view.nodes.some(node => live(node, view) && labels(node).some(label => /^(?:视频上传中|正在上传视频|正在发布|发布中)(?:[.。…\s]*\d{1,3}%)?[.。…]*$/u.test(label)));
      if (i >= 4 && !uploading) break;
      await wait(uploading ? 2000 : 550, undefined, { signal });
    }
  } catch {
    // A transport exception may occur after delivery. Never replay either
    // posting control, including when a device fails to acknowledge its tap.
    if (!signal.aborted) {
      const current = await observeAfterTap().catch(() => null);
      if (current) result = readReceipt(current.observation, state.content) ?? result;
    }
  }
  if (latest) await savePublishEvidence({ shot: latest, ...result });
  const publishOutcome = result.outcome;
  return { status: publishOutcome === 'unknown' || publishOutcome === 'failed' ? publishOutcome : 'succeeded',
    message: outcomeText[publishOutcome], publishOutcome };
}
