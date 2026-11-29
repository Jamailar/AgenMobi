const deliveryAction = /发布|發[布佈]|群[发發]|[发發](?:送|出|给|給|帖|文|表|消息|微信|邮件|郵件|朋友圈|[一这這](?:条|條|篇|封|则|則)|[个個]消息|(?=[到往至]))|寄出|\b(?:publish|post|send|submit|reply)\b/giu;
const nonDeliveryContext = /(?:不要|不必|不用|不需要|无需|無須|不|勿|禁止|避免|别|別|没有|沒有|尚未|未|已)(?:再|实际|實際|直接|立即|真正|重复|重複|点(?:击)?|點(?:擊)?|按下|确认|確認|最终|最終|真的|去|对外|對外|正式|进行|進行|帮我|幫我|本次|这次|這次|只|要|\s)*$|\b(?:do not|don't|never|without|before|already|not yet)\s+(?:\w+\s+){0,2}$/iu;
const nonDeliveryTarget = /^(?:按钮|按鈕|入口|页面|頁面)?(?:之前|以前|前)|^(?:页面?|頁面?|界面|介面|编辑页|編輯頁|表单|表單)|^(?:按钮|按鈕|入口)(?:先)?(?:不要|不用|不必|别|別|勿)|^(?:到|至)(?:这台|這台|指定|当前|當前)?(?:手机|手機|设备|設備)(?:端|相册|相冊)?|^\s+(?:to\s+(?:the\s+)?(?:phone|device)|preview\b)/iu;
const rawDeliveryWrites = new Set(['tap', 'long_press', 'swipe', 'press_key', 'type_text']);

export function hasDeliveryIntent(prompt) {
  const text = String(prompt ?? '').normalize('NFKC');
  return [...text.matchAll(deliveryAction)].some(match => {
    const before = text.slice(Math.max(0, match.index - 45), match.index);
    const after = text.slice(match.index + match[0].length);
    return !nonDeliveryContext.test(before) && !nonDeliveryTarget.test(after);
  });
}

/** Tracks which post-action screen has actually reached a new model generation. */
export function createPhoneOutcome(prompt) {
  const needsDeliveryEvidence = hasDeliveryIntent(prompt);
  let hadWrite = false;
  let mayHaveDelivered = false;
  let pendingScreen;
  let visibleScreen;

  function beginModelStep() {
    if (pendingScreen) {
      visibleScreen = pendingScreen;
      pendingScreen = undefined;
    }
  }

  function invalidateScreen() {
    pendingScreen = undefined;
    visibleScreen = undefined;
  }

  function markWrite(name, { deliveryAttempt = rawDeliveryWrites.has(name) } = {}) {
    hadWrite = true;
    invalidateScreen();
    if (needsDeliveryEvidence && deliveryAttempt) mayHaveDelivered = true;
  }

  function observeScreen(snapshotId) {
    pendingScreen = snapshotId;
  }

  function uncertainOutcome() {
    return mayHaveDelivered ? { status: 'unknown', message: '可能已发布或发送，结果尚未核实。请在手机上核对结果。' } : null;
  }

  function finish({ status, message, evidenceSnapshotId }) {
    if (mayHaveDelivered) {
      if (status === 'succeeded' && visibleScreen && evidenceSnapshotId === visibleScreen) return { status, message };
      return uncertainOutcome();
    }
    if (needsDeliveryEvidence && status === 'succeeded') {
      return { status: 'blocked', message: '还未执行发布或发送操作。' };
    }
    if (status === 'succeeded' && hadWrite && !visibleScreen) {
      return { status: 'unknown', message: '最后一次操作后的新画面尚未核对，请在手机上查看结果。' };
    }
    return { status, message };
  }

  return { needsDeliveryEvidence, beginModelStep, invalidateScreen, markWrite, observeScreen, finish, uncertainOutcome };
}
