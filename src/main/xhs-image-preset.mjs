import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fault } from '../shared/contracts.mjs';
import { DECLARATIONS, recognizeXhsComposePage } from './xhs-compose-actions.mjs';
import { act, observe, prepareXhsDeclaration } from './xhs-compose-skills.mjs';
import { planXhsImagePicker, referencePatches } from './xhs-image-picker.mjs';
import { albumList, planXhsVideoAction, recognizeXhsVideoPage, revealXhsProfileHeader, XHS_PACKAGE } from './xhs-video-pages.mjs';
import { submitXhsVideo, verifyXhsPublishAccount } from './xhs-video-publish.mjs';
import { inspectXhsVideoCopy } from './xhs-video-skills.mjs';

function indexedSet(run, job, files) {
  const albumName = 'AgenMobi-' + run.id.replaceAll('-', '').slice(0, 12);
  if (job?.status !== 'succeeded' || job.deviceId !== run.deviceId || job.items?.length !== files.length) return null;
  const items = [];
  for (const [i, file] of files.entries()) {
    const item = job.items[i];
    const filename = 'agenmobi-' + String(i + 1).padStart(2, '0') + '-' + run.id + extname(file.name).toLowerCase();
    if (item.status !== 'succeeded' || item.label !== file.name || item.albumName !== albumName || item.filename !== filename ||
        !/^content:\/\/media\/external\/images\/media\/[1-9]\d*$/u.test(item.mediaUri)) return null;
    items.push({ label: file.name, filename, uri: item.mediaUri });
  }
  if (new Set(items.map(item => item.uri)).size !== items.length) return null;
  const digest = createHash('sha256').update(JSON.stringify([run.id, run.deviceId, albumName, items])).digest('hex');
  return { albumName, items, uri: 'agenmobi:image-set:' + digest };
}

async function stageImages({ run, call, checkpoint, signal, wait }) {
  const state = run.presetState, input = run.attachments?.files;
  if (!input?.length || input.length !== run.videoTask.imageCount || input.length > 9) return null;
  const files = await Promise.all(input.map(file => run.workspace.validatePhoneMediaPath(file.path)));
  if (files.some(f => f.kind !== 'image') || new Set(files.map(f => f.path)).size !== files.length) return null;
  let job = state.transfer && await call('get_job', state.transfer).catch(error => {
    if (error.code === 'NOT_FOUND') return null;
    throw error;
  });
  if (!job || ['failed', 'cancelled', 'unknown'].includes(job.status)) {
    state.transfer = await call('send_image_set', { files: files.map(f => f.path), transferKey: run.id }, '按附件顺序导入本次图片相册');
    await checkpoint();
    job = await call('get_job', state.transfer);
  }
  while (['queued', 'running'].includes(job.status)) {
    await wait(450, undefined, { signal });
    job = await call('get_job', state.transfer);
  }
  const media = indexedSet(run, job, files);
  if (!media) return null;
  Object.assign(state, { media });
  await checkpoint();
  return files;
}

const validWindow = view => /^[a-f0-9]{64}$/u.test(view.windowInstance ?? '');
const sameShot = (shot, view, deviceId) => shot?.snapshotId && shot.pngBase64 && view && shot.deviceId === deviceId &&
  view.deviceId === deviceId && view.snapshotId === shot.snapshotId && view.width === shot.width && view.height === shot.height &&
  view.width > 0 && view.height > 0 && !view.treeUnavailable && Array.isArray(view.nodes);
const isAlbum = view => view.packageName === XHS_PACKAGE && /(?:^|\.)CapaAlbumActivity$/u.test(view.activity);
function imageEditorNext(view) {
  if (view.packageName !== XHS_PACKAGE || !/(?:^|\.)(?:[A-Za-z]*(?:Image|Photo|Picture)[A-Za-z]*Edit[A-Za-z]*|[A-Za-z]*Edit(?:Image|Photo|Picture)[A-Za-z]*)Activity(?:V\d+)?$/u.test(view.activity)) return null;
  const labels = view.nodes.flatMap(n => [n.text, n.description]);
  if (!labels.includes('滤镜') || !['贴纸', '裁剪', '文字'].some(label => labels.includes(label)) ||
      labels.some(label => ['发布笔记', '确认并发布'].includes(label))) return null;
  const matches = view.nodes.filter(n => (n.text === '下一步' || n.description === '下一步') && n.clickable && n.enabled !== false &&
    n.bounds?.top > view.height * 0.75 && n.bounds.left >= 0 && n.bounds.right > n.bounds.left &&
    n.bounds.right <= view.width && n.bounds.bottom > n.bounds.top && n.bounds.bottom <= view.height);
  if (matches.length !== 1) return null;
  const b = matches[0].bounds;
  return { kind: 'tap', label: '进入图文笔记编辑页', x: Math.floor((b.left + b.right) / 2), y: Math.floor((b.top + b.bottom) / 2) };
}

/** One invocation is one uninterrupted chain from the actual profile through the ordered picker to this editor window. */
export async function runXhsImagePreset({ run, signal, call, checkpoint, savePlan, saveEvidence, markPublishAttempt,
  savePublishEvidence, verify, wait = delay }) {
  const state = run.presetState, task = run.videoTask;
  if (task?.operation !== 'xhs_publish_images' || task.deviceId !== run.deviceId || state.content?.account !== task.account ||
      (state.declarationValue && !DECLARATIONS.includes(state.declarationValue))) throw fault('XHS_IMAGE_TASK', '图文任务缺少目标账号、图片或内容声明。');
  const update = async fields => { Object.assign(state, fields); await checkpoint(); };
  const stop = async (page, next) => {
    await update({ page, next });
    return { status: 'blocked', message: '当前停在「' + page + '」。' + next };
  };
  await update({ accountVerified: false, mediaVerified: false, coverSaved: false, publishAccount: null,
    declaration: null, declarationDone: false, page: '传输图片', next: '等待本次图片全部入库' });
  if (!run.plan) await savePlan(state.content);
  const files = await stageImages({ run, call, checkpoint, signal, wait });
  if (!files) return stop('传输图片', '本次图片数量、文件名、顺序或入库结果不符。');

  const read = async () => {
    const { shot, view } = await observe(call);
    if (!sameShot(shot, view, run.deviceId)) throw fault('XHS_SCREEN', '无法将当前控件与这台手机的同一张截图对应。');
    return { shot, observation: view };
  };
  const tap = async (action, shot) => {
    const result = await act(call, shot, action);
    if (result?.dispatched === false) throw fault('XHS_ACTION', '手机未确认本次操作，请重新核对当前页面。');
  };
  const cursor = { count: 0, folderSeen: [], gridSeen: [] };
  let references, albumWindow, editorWindow, launched = false, profileScrolls = 0, choosingFolder = false;
  let returningToProfile = run.recoveringEmptyAlbum === true;
  let expected = returningToProfile ? ['image-album', 'profile', 'home'] : ['profile', 'home'];
  const seenFrames = new Set(), writes = new Set();
  for (let step = 0; step < 95; step++) {
    signal.throwIfAborted();
    const frame = await read(), { shot, observation: view } = frame;
    const page = recognizeXhsVideoPage(view);
    if (seenFrames.has(shot.snapshotId)) return stop(state.page, '手机返回了重复截图，请重新核对页面。');
    seenFrames.add(shot.snapshotId);
    if (!state.accountVerified && !launched && view.packageName !== XHS_PACKAGE &&
        !/permission|systemui|inputmethod/iu.test(view.packageName)) {
      launched = true;
      await call('launch_app', { packageName: XHS_PACKAGE }, '打开小红书');
      await wait(450, undefined, { signal });
      continue;
    }
    const imageEdit = cursor.forwarded && imageEditorNext(view);
    const id = isAlbum(view) ? 'image-album' : imageEdit ? 'image-edit' : page.id;
    const title = id === 'image-album' ? '图片相册' : id === 'image-edit' ? '图片编辑页' : page.title;
    if (id === 'unknown' && expected.includes('profile') && profileScrolls < 3) {
      const reveal = revealXhsProfileHeader(view);
      if (reveal) {
        profileScrolls += 1;
        await update({ page: '我的主页', next: reveal.label });
        await tap(reveal, shot);
        await wait(500, undefined, { signal });
        continue;
      }
    }
    if (!expected.includes(id)) return stop(title, '当前页面与上一步不一致，已保留当前草稿。');
    let action;
    if (returningToProfile && id === 'image-album') {
      returningToProfile = false;
      if (!albumList(view)) return stop(title, '无法确认本次相册筛选层，已停止恢复。');
      await tap({ kind: 'back', label: '关闭相册筛选层以重新核对账号' }, shot);
      await wait(400, undefined, { signal });
      const closed = await read();
      const cells = closed.observation.nodes ?? [];
      const uniqueClose = cells.filter(n => (n.text === '关闭' || n.description === '关闭') && n.clickable && n.enabled !== false &&
        n.bounds?.top >= 0 && n.bounds.bottom <= closed.observation.height * 0.2 && n.bounds.left >= 0 && n.bounds.right <= closed.observation.width &&
        n.bounds.right > n.bounds.left && n.bounds.bottom > n.bounds.top);
      const selected = cells.some(n => n.checked === true || /^(?:下一步|完成)[（(][1-9]\d*[）)]$/u.test(n.text ?? ''));
      if (!isAlbum(closed.observation) || albumList(closed.observation) || selected || uniqueClose.length !== 1 || closed.shot.snapshotId === shot.snapshotId) {
        return stop(title, '无法确认相册仍为空选，已停止恢复。');
      }
      const { left, top, right, bottom } = uniqueClose[0].bounds;
      await tap({ kind: 'tap', x: Math.floor((left + right) / 2), y: Math.floor((top + bottom) / 2), label: '退出未选图的相册以重新核对账号' }, closed.shot);
      expected = ['home', 'profile', 'creation-menu'];
      await wait(400, undefined, { signal });
      continue;
    }
    if (returningToProfile) returningToProfile = false;
    if (['profile', 'home', 'creation-menu'].includes(id)) {
      if (id === 'profile') {
        const proof = verifyXhsPublishAccount(run, frame);
        if (!proof) return stop(title, '当前主页未能匹配登记账号「' + task.account + '」及小红书号「' + task.xhsAccountId + '」。');
        await update({ accountVerified: true, publishAccount: proof });
      }
      if (id === 'creation-menu' && !state.accountVerified) {
        const controls = view.nodes.filter(node => (node.text === '取消' || node.description === '取消') && node.clickable && node.enabled !== false &&
          node.bounds?.top > view.height * 0.75 && node.bounds.bottom <= view.height && node.bounds.left >= 0 && node.bounds.right <= view.width);
        if (controls.length !== 1) return stop(title, '无法关闭创作入口以重新核对账号。');
        const { left, top, right, bottom } = controls[0].bounds;
        await tap({ kind: 'tap', x: Math.floor((left + right) / 2), y: Math.floor((top + bottom) / 2), label: '关闭创作入口以重新核对账号' }, shot);
        expected = ['home', 'profile'];
        await wait(400, undefined, { signal });
        continue;
      }
      action = planXhsVideoAction(view, { phase: id === 'home' ? 'open-profile' : 'prepare', accountVerified: state.accountVerified }).action;
      if (action?.requiresVisual && !await verify?.(shot, '点击位置 (' + action.x + ', ' + action.y + ') 是否准确落在' +
          (id === 'home' ? '底部最右侧「我」？' : '底部中央红色加号？'))) action = null;
      expected = id === 'home' ? ['profile'] : id === 'profile' ? ['creation-menu', 'image-album'] : ['image-album'];
    } else if (id === 'image-album') {
      const folderOverlay = choosingFolder && Boolean(albumList(view));
      if (!state.accountVerified || (!folderOverlay && (!validWindow(view) || (albumWindow && view.windowInstance !== albumWindow)))) {
        return stop(title, '选图窗口或账号已变化。');
      }
      if (!folderOverlay) albumWindow = view.windowInstance;
      let decision = planXhsImagePicker(frame, state.media, cursor, references);
      if (decision.needReferences) {
        references = await Promise.all(files.map(f => referencePatches(f.path).catch(() => null)));
        decision = planXhsImagePicker(frame, state.media, cursor, references);
      }
      if (!decision.action) return stop(title, decision.reason);
      if (decision.action.requiresVisual === 'album-folder') {
        const { visualRegion: area, x, y } = decision.action;
        if (!area || !await verify?.(shot, '截图区域 (' + area.left + ', ' + area.top + ') 到 (' + area.right + ', ' + area.bottom +
            ') 内，是否有唯一一行完整名称为「' + state.media.albumName + '」的相册，紧邻该名称的数量为 ' +
            files.length + '，并且坐标 (' + x + ', ' + y + ') 落在该行？任何一项看不清都回答否。')) {
          return stop(title, '无法从本次截图核对被系统裁切的相册名称和图片数量。');
        }
      }
      await update({ page: title, next: decision.action.label,
        ...(decision.patch?.pending ? { photoSelectionStarted: true } : {}) });
      await tap(decision.action, shot);
      if (decision.action.label === '切换到本次图片相册') choosingFolder = true;
      if (decision.patch?.folderOpened) choosingFolder = false;
      Object.assign(cursor, decision.patch);
      expected = cursor.forwarded ? ['image-edit', 'publish-form'] : ['image-album'];
      await wait(400, undefined, { signal });
      continue;
    } else if (id === 'image-edit') {
      action = imageEdit;
      expected = ['publish-form'];
    } else {
      if (!cursor.forwarded || !validWindow(view) || (editorWindow && view.windowInstance !== editorWindow)) {
        return stop(title, '无法确认这是本次图片进入的笔记编辑页。');
      }
      if (!editorWindow) {
        if (recognizeXhsComposePage(view).page !== 'compose') return stop(title, '未识别到完整的图文笔记编辑页。');
        editorWindow = view.windowInstance;
        await update({ mediaVerified: true, coverSaved: true });
      }
      const copy = inspectXhsVideoCopy(view, state.content, { exact: true });
      if (copy.conflict) return stop(title, copy.reason);
      if (!copy.ready) {
        const phase = copy.hasTitle ? 'fill-body' : 'fill-title';
        const fieldAction = planXhsVideoAction(view, { ...state.content, phase }).action;
        if (!fieldAction || writes.has(phase)) return stop(title, '页面中的标题或正文未能与本次输入逐字匹配。');
        await update({ page: title, next: fieldAction.label });
        await tap({ ...fieldAction, kind: 'tap' }, shot);
        const focused = await read();
        const target = planXhsVideoAction(focused.observation, { ...state.content, phase }).action;
        if (focused.shot.snapshotId === shot.snapshotId || focused.observation.windowInstance !== editorWindow ||
            !target || !focused.observation.nodes[target.nodeIndex]?.focused ||
            inspectXhsVideoCopy(focused.observation, state.content, { exact: true }).conflict) {
          return stop(title, '当前输入焦点或草稿已变化，无法确认本次文案的写入目标。');
        }
        await tap(fieldAction, focused.shot);
        writes.add(phase);
        await wait(400, undefined, { signal });
        expected = ['publish-form'];
        continue;
      }
      if (state.declarationValue && !state.declarationDone) {
        // Every declaration read must still be bound to a fresh screenshot of this phone.
        let declarationShot;
        const boundCall = async (name, args, label) => {
          const result = await call(name, args, label);
          if (name === 'get_screen') declarationShot = result;
          if (name === 'get_ui_tree' && (!sameShot(declarationShot, result, run.deviceId) || result.packageName !== XHS_PACKAGE)) {
            throw fault('XHS_SCREEN', '内容声明画面与本次截图不匹配。');
          }
          return result;
        };
        const ok = await prepareXhsDeclaration({ call: boundCall, state, checkpoint, signal, verify, value: state.declarationValue,
          verifyTarget: current => current.windowInstance === editorWindow && inspectXhsVideoCopy(current, state.content, { exact: true }).ready });
        if (!ok) return stop(state.page, state.next);
        await update({ declarationDone: true });
        expected = ['publish-form'];
        continue;
      }
      if (recognizeXhsComposePage(view).page !== 'compose') return stop(title, '当前缺少完整的编辑页声明和文案控件。');
      await saveEvidence({ shot, checks: { account: true, media: true, cover: true, title: true, body: true, declaration: state.declarationDone === true,
        publishNotInvoked: true, imageCount: files.length, orderedMediaUris: state.media.items.map(i => i.uri) } });
      const outcome = await submitXhsVideo({ run, frame, read, tap, markPublishAttempt, savePublishEvidence, signal, wait });
      if (outcome.status === 'blocked') return stop(title, outcome.message);
      await update({ page: '图文发布结果', next: outcome.message, phase: outcome.publishOutcome });
      return outcome;
    }
    if (!action) return stop(title, '未找到唯一可操作的入口。');
    await update({ page: title, next: action.label });
    await tap(action, shot);
    await wait(400, undefined, { signal });
  }
  return stop(state.page, '已达到选图核对上限。');
}
