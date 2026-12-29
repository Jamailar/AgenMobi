import { shellAdb } from './adb.mjs';
import { readCarrierAppBalance } from './carrier-app-balance.mjs';
import { fault } from '../shared/contracts.mjs';

const REPLY_WAIT_MS = 90_000;
const LATE_REPLY_MS = 5 * 60_000;
const operators = [
  { carrier: /中国联通|china\s*unicom/i, sender: '10010', command: '102' },
  { carrier: /中国电信|china\s*telecom/i, sender: '10001', command: '102' },
  { carrier: /中国移动|china\s*mobile/i, sender: '10086', command: '102' },
];
const carrierOf = sim => operators.find(operator => operator.carrier.test(sim?.carrier ?? ''));

const labels = [
  '账户可用余额|可用话费余额|可用余额|可用话费|账户可用金额',
  '通用话费余额|话费余额|账户余额|当前余额|实时余额|剩余话费',
  '(?:^|(?<=[,;。\n，：:]|您的|您当前))余额',
];
export function parseAvailableBalance(body) {
  const normalized = body.normalize('NFKC');
  for (const label of labels) {
    const pattern = new RegExp(`(?:${label})\\s*(?:为|还有|剩余|约)?\\s*[:：]?\\s*[¥￥]?\\s*([+-]?\\d{1,9}(?:\\.\\d{1,2})?)\\s*元`, 'g');
    const amounts = new Set();
    for (const match of normalized.matchAll(pattern)) {
      const before = normalized.slice(Math.max(0, match.index - 12), match.index);
      if (/(?:赠送|欠费|冻结|专款|专用|信用|不可用|套餐|上月|期初|月初|预估|预计|翼支付)\s*$/.test(before)) continue;
      amounts.add(Math.round(Number(match[1]) * 100));
    }
    if (amounts.size) return amounts.size === 1 ? amounts.values().next().value : null;
  }
  return null;
}

function phoneNumber(raw) {
  const trimmed = String(raw ?? '').trim().replace(/[\s()-]/g, '');
  const match = trimmed.match(/^(?:\+86)?(1\d{10})$/);
  return match?.[1];
}

function resolvedSim(device, message) {
  const sender = message.sender?.trim();
  const numbers = new Set([...message.body.matchAll(/(?<!\d)(?:\+86)?(1\d{10})(?!\d)/g)].map(match => match[1]));
  let sims = (device.sims ?? []).filter(sim => phoneNumber(sim.number) && carrierOf(sim)?.sender === sender);
  if (message.slot !== null) sims = sims.filter(sim => sim.slot === message.slot);
  else if (!numbers.size) return null;
  if (numbers.size) sims = sims.filter(sim => numbers.has(phoneNumber(sim.number)));
  return sims.length === 1 ? sims[0] : null;
}

export function activeSubscription(dump, slot) {
  const logical = [...dump.matchAll(/^[ \t]*Logical SIM slot (\d+): subId=(\d+)\b/gm)]
    .filter(match => Number(match[1]) + 1 === slot);
  if (logical.length) return logical.length === 1 ? logical[0][2] : undefined;
  const active = dump.match(/^[ \t]*ActiveSubInfoList:[ \t]*\r?\n((?:[ \t]+\{[^\n]+\r?\n)*)/m)?.[1] ?? '';
  const ids = [...active.matchAll(/\{id=(\d+)\b[^\n]*?\bsimSlotIndex=(\d+)\b/g)]
    .filter(match => Number(match[2]) + 1 === slot);
  return ids.length === 1 ? ids[0][1] : undefined;
}

export function balanceView(device, stored = {}, queries = new Map()) {
  return Object.fromEntries((device.sims ?? []).flatMap(sim => {
    const number = phoneNumber(sim.number);
    if (!number) return [];
    const operator = carrierOf(sim);
    const value = stored[number];
    const query = queries.get(number);
    return [[sim.slot, {
      ...(value && value.sender === operator?.sender ? {
        amountFen: value.amountFen, receivedAt: value.receivedAt, balanceType: value.balanceType,
      } : {}),
      ...(query && query.sender === operator?.sender ? { status: query.status, error: query.error } : {}),
      ...(operator ? { destination: operator.sender, command: operator.command } : {}),
    }]];
  }));
}

export function createSimBalances({ store, getAdbPath, changed, ocrPath, readApp = readCarrierAppBalance }) {
  const queries = new Map();
  const inFlight = new Set();

  const expiry = setInterval(() => {
    const now = Date.now();
    let updated = false;
    for (const query of queries.values()) {
      if (query.status === 'waiting' && query.deadline <= now) {
        query.status = 'no_reply';
        updated = true;
      }
      if (['waiting', 'no_reply'].includes(query.status) && !query.checking
          && query.phoneStart && now <= query.deadline + LATE_REPLY_MS && now >= (query.nextCheck ?? 0)) {
        query.checking = true;
        query.nextCheck = now + (query.status === 'no_reply' ? 15_000 : 4_000);
        void checkInbox(query).catch(() => {}).finally(() => { query.checking = false; });
      }
    }
    if (updated) changed();
  }, 4_000);
  expiry.unref();

  const view = device => balanceView(device, store.read().simBalances, queries);

  async function queryBalance(device, slot, { transportId, assertCurrent }) {
    const adbPath = getAdbPath();
    if (device.platform !== 'android' || !transportId || !adbPath) {
      throw fault('DEVICE_OFFLINE', '请连接已登记的安卓手机');
    }
    const record = data => data.devices.find(item => item.id === device.id);
    const slotSim = data => record(data)?.sims?.find(item => item.slot === slot);
    const sim = slotSim(store.read());
    const number = phoneNumber(sim?.number);
    const operator = carrierOf(sim);
    if (!number || !operator) throw fault('INVALID_ARGUMENT', '这个卡槽需要登记手机号和支持的运营商');
    const eligibleSim = data => {
      const current = slotSim(data);
      return carrierOf(current)?.sender === operator.sender ? current : null;
    };
    const check = () => {
      assertCurrent();
      if (phoneNumber(eligibleSim(store.read())?.number) !== number) {
        throw fault('INVALID_ARGUMENT', 'SIM 卡资料已变化，请重新查询');
      }
    };
    const previous = queries.get(number);
    if (inFlight.has(number) || previous?.status === 'sending' || previous?.status === 'waiting') return 'pending';
    inFlight.add(number);
    try {
      check();
      const knownNumbers = store.read().devices.flatMap(item => (item.sims ?? []).map(sim => phoneNumber(sim.number))).filter(Boolean);
      const app = await readApp({ adbPath, transportId, carrier: operator.sender, number, knownNumbers,
        assertCurrent: check, ocrPath }).catch(() => null);
      check();
      if (app) {
        await saveBalance(number, { ...app, sender: operator.sender, source: 'carrier-app', receivedAt: Date.now() }, eligibleSim);
        check();
        queries.delete(number);
        changed();
        return 'app';
      }
      if (!record(store.read())?.smsPairing) throw fault('UNAVAILABLE', '营业厅未查到余额，请配对短信助手后重试');
      await sendSms(device, slot, { adbPath, transportId, check, number, operator });
      return 'sms';
    } finally {
      inFlight.delete(number);
    }
  }

  async function sendSms(device, slot, { adbPath, transportId, check, number, operator }) {
    const adb = { adbPath, transportId };
    const subscriptions = await shellAdb({ ...adb, args: ['dumpsys', 'isub'], timeoutMs: 4_000, maxBytes: 128 * 1024 });
    const subscription = activeSubscription(subscriptions, slot);
    if (!subscription) throw fault('UNAVAILABLE', `无法核对 SIM ${slot} 的有效订阅`);
    const clockRequestedAt = Date.now();
    const phoneClock = await shellAdb({ ...adb, args: ['date', '+%s%3N'],
      timeoutMs: 2_000, maxBytes: 128 }).catch(() => '');
    const localStart = Math.round((clockRequestedAt + Date.now()) / 2);
    const phoneStart = /^\d{13}$/.test(phoneClock) ? Number(phoneClock) : null;
    check();
    const query = { device, epoch: device.epoch, number, slot, subscription, sender: operator.sender,
      localStart, phoneStart, deadline: Date.now() + REPLY_WAIT_MS, status: 'sending' };
    queries.set(number, query);
    changed();
    const result = await shellAdb({ ...adb, args: [
      'content', 'call', '--uri', 'content://app.agenmobi.sms.balance', '--method', 'queryBalance',
      '--arg', operator.sender, '--extra', `subscription:i:${subscription}`,
    ], timeoutMs: 10_000, maxBytes: 8192 }).catch(() => null);
    if (queries.get(number) !== query) return;
    const code = result?.match(/\bstatus=(\d+)\b/)?.[1];
    if (result === null || code === '1' || code === '2') {
      query.status = 'waiting';
      changed();
      return;
    }
    const radioError = result.match(/\bradioCode=(\d+)\b/)?.[1];
    query.status = 'failed';
    query.error = code === '4' ? '短信助手需要发送短信权限'
      : code === '3' ? `手机发送失败${radioError ? `（Android ${radioError}）` : ''}`
        : '手机未执行查询，请检查短信助手版本和后台运行权限';
    changed();
    throw fault('UNAVAILABLE', query.error);
  }

  // Some stock messaging apps receive carrier replies without forwarding the SMS broadcast.
  // Read only this query's carrier, subscription and time window, and keep only the amount.
  async function checkInbox(query) {
    const { device, epoch, number, slot, sender, phoneStart, localStart } = query;
    const adbPath = getAdbPath();
    const transportId = device.row?.transportId;
    const current = () => {
      const sim = store.read().devices.find(record => record.id === device.id)?.sims?.find(sim => sim.slot === slot);
      return queries.get(number) === query && ['waiting', 'no_reply'].includes(query.status)
        && device.epoch === epoch && device.row?.transportId === transportId
        && phoneNumber(sim?.number) === number && carrierOf(sim)?.sender === sender;
    };
    if (!adbPath || !transportId || !current()) return;
    const options = { adbPath, transportId, timeoutMs: 10_000 };
    const subscriptions = await shellAdb({ ...options, args: ['dumpsys', 'isub'], maxBytes: 128 * 1024 });
    const subscription = activeSubscription(subscriptions, slot);
    if (!subscription || subscription !== query.subscription || !current()) return;
    const result = await shellAdb({ ...options, args: ['content', 'query', '--uri', 'content://sms/inbox',
      '--projection', 'date:body', '--where', `address='${sender}' AND sub_id=${subscription} AND date>=${phoneStart}`,
      '--sort', 'date DESC'], maxBytes: 32 * 1024 });
    for (const row of result.split(/\r?\n(?=Row: \d+ date=)/)) {
      const match = row.match(/^Row: \d+ date=(\d+), body=([\s\S]+)$/);
      if (!match || !current()) continue;
      const receivedAt = Number(match[1]) - phoneStart + localStart;
      if (receivedAt < localStart || receivedAt > Date.now() + 5_000) continue;
      await receive(device.id, { sender, slot, body: match[2], receivedAt });
    }
  }

  async function saveBalance(number, value, resolveSim) {
    let saved = false;
    await store.update(draft => {
      if (phoneNumber(resolveSim(draft)?.number) !== number) return;
      draft.simBalances ??= {};
      if (draft.simBalances[number]?.receivedAt >= value.receivedAt) return;
      draft.simBalances[number] = value;
      saved = true;
    });
    return saved;
  }

  async function receive(deviceId, message) {
    if (!operators.some(operator => operator.sender === message.sender?.trim())) return;
    const amountFen = parseAvailableBalance(message.body);
    if (amountFen === null) return;
    const record = store.read().devices.find(device => device.id === deviceId);
    const sim = record && resolvedSim(record, message);
    if (!sim) return;
    const number = phoneNumber(sim.number);
    const sender = message.sender.trim();
    const saved = await saveBalance(number, { sender, amountFen, receivedAt: message.receivedAt }, draft => {
      const current = draft.devices.find(device => device.id === deviceId);
      return current && resolvedSim(current, message);
    });
    if (!saved) return;
    const query = queries.get(number);
    if (!query || message.receivedAt >= query.localStart) queries.delete(number);
    changed();
  }

  return { view, queryBalance, receive, stop: () => clearInterval(expiry) };
}
