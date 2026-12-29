import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { carrierApps, readCarrierBalanceFromXml, readCarrierBalanceFromOcr } from '../src/main/carrier-app-balance.mjs';
import { activeSubscription, createSimBalances, parseAvailableBalance } from '../src/main/sim-balances.mjs';

test('resolves Android subscription IDs from active physical slots', () => {
  const dump = [
    ' ActiveSubInfoList:',
    '  {id=10 iccId=[masked] simSlotIndex=0}',
    '  {id=3 iccId=[masked] simSlotIndex=1}',
    '+++++++++++++++++',
    ' AllSubInfoList:',
    '  {id=12 iccId=[masked] simSlotIndex=0}',
  ].join('\n');
  assert.equal(activeSubscription(dump, 1), '10');
  assert.equal(activeSubscription(dump, 2), '3');
  assert.equal(activeSubscription(dump, 3), undefined);
  assert.equal(activeSubscription(dump.replace('simSlotIndex=1', 'simSlotIndex=0'), 1), undefined);
  assert.equal(activeSubscription('Logical SIM slot sub id mapping:\n  Logical SIM slot 0: subId=2\n', 1), '2');
});

test('extracts spendable phone credit and excludes wallet and credit limit amounts', () => {
  assert.equal(parseAvailableBalance('通用话费余额：97.55元；已授信用额度：20元；当前翼支付余额：0元'), 9755);
  assert.equal(parseAvailableBalance('账户余额 38 元，账户可用余额：０.００元'), 0);
  assert.equal(parseAvailableBalance('您的余额：-0.01元'), -1);
  assert.equal(parseAvailableBalance('尊敬的客户，您本月产生话费83.00元，当前可用余额3.24元。详情请点击 https://dx.10086.cn/example 。【中国移动】'), 324);
  assert.equal(parseAvailableBalance('当前翼支付余额：5元；冻结话费余额：22元'), null);
  assert.equal(parseAvailableBalance('话费余额10元；话费余额20元'), null);
});

test('updates the matching registered card and keeps the newest receipt', async t => {
  const device = { id: 'phone', sims: [
    { slot: 1, number: '13000000001', carrier: '中国联通' },
    { slot: 2, number: '13000000002', carrier: '中国联通' },
  ] };
  const state = { devices: [device] };
  const balances = createSimBalances({
    store: { read: () => state, update: async change => change(state) },
    changed: () => {},
  });
  t.after(balances.stop);
  const receipt = { sender: '10010', slot: 2, body: '余额：35.14元', receivedAt: 100 };
  await balances.receive(device.id, { ...receipt, slot: null });
  await balances.receive(device.id, { ...receipt, sender: '10001' });
  await balances.receive(device.id, { ...receipt, body: '13000000001，话费余额35.14元' });
  assert.equal(state.simBalances, undefined);
  await balances.receive(device.id, receipt);
  await balances.receive(device.id, { ...receipt, receivedAt: 99, body: '余额：50元' });
  await balances.receive(device.id, { ...receipt, slot: null, body: '13000000001，话费余额：5元' });
  assert.equal(balances.view(device)[2].amountFen, 3514);
  assert.equal(balances.view(device)[1].amountFen, 500);
  device.sims[1].number = '13000000003';
  assert.equal(balances.view(device)[2].amountFen, undefined);
});

test('reads carrier homepage balances only for the matching account and currency field', () => {
  const phone = '13000005678';
  const page = (carrier, content) => {
    const node = (id, value, inner = '', bounds = '[0,0][100,100]') =>
      `<node package="${carrierApps[carrier]}" resource-id="${id}" text="${value}" bounds="${bounds}">${inner}</node>`;
    return `<hierarchy>${node('', '', content(node))}</hierarchy>`;
  };
  const unicom = page('10010', node => node('home_card_member_num', '130****5678')
    + node('', '', node('home_header_long_remain_tv', '剩余话费') + node('home_header_long_tv', '−90.80元')));
  assert.equal(readCarrierBalanceFromXml(unicom, '10010', phone), -9080);
  assert.equal(readCarrierBalanceFromXml(unicom, '10010', '13100005678'), null);
  assert.equal(readCarrierBalanceFromXml(unicom, '10010', phone, [phone, '13099995678']), null);
  assert.equal(readCarrierBalanceFromXml(unicom.replace('剩余话费', '积分'), '10010', phone), null);
  const mobile = page('10086', node => node('tv_info_account', '130****5678') + node('', '',
    node('new_code_table_item_title', '话费余额') + node('new_code_table_item_value', '52.24') + node('new_code_table_item_unit', '元')));
  assert.equal(readCarrierBalanceFromXml(mobile, '10086', phone), 5224);
  const line = (text, x, y, width = 0.18) => ({ text, x, y, width, height: 0.02 });
  const telecom = [line('130****5678〉', 0.04, 0.07, 0.23), line('48.55元', 0.06, 0.22),
    line('¥ 账户余额', 0.07, 0.26), line('100元', 0.55, 0.22), line('账户余额', 0.55, 0.26)];
  assert.equal(readCarrierBalanceFromOcr(telecom, '10001', phone), 4855);
  assert.equal(readCarrierBalanceFromOcr(telecom.filter(item => item.text !== '48.55元'), '10001', phone), null);
  assert.equal(readCarrierBalanceFromOcr(telecom, '10001', '13100005678'), null);
  const unicomOcr = [line('130****5678', 0.70, 0.29), line('截至 2026/12/06 12:49', 0.03, 0.29, 0.25),
    line('剩余话费', 0.06, 0.33), line('-90.80元', 0.04, 0.36), line('100元', 0.55, 0.36)];
  assert.equal(readCarrierBalanceFromOcr(unicomOcr, '10010', phone), -9080);
  assert.equal(readCarrierBalanceFromOcr(unicomOcr.slice(2), '10010', phone), null);
});

test('stores the app result without SMS pairing and falls back once when the app has no result', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'agenmobi-sim-query-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const adb = join(dir, 'adb');
  const log = join(dir, 'sms.log');
  await writeFile(adb, `#!/bin/sh
case "$4" in
  *isub*) echo 'Logical SIM slot 0: subId=9' ;;
  *date*) echo 1796500000000 ;;
  *queryBalance*) echo sent >> '${log}'; echo 'Result: Bundle[{status=1}]' ;;
esac
`, { mode: 0o700 });
  const device = { id: 'phone', sims: [{ slot: 1, number: '13000005678', carrier: '中国联通' }] };
  const state = { devices: [device] };
  let app = { amountFen: -9080, balanceType: 'remaining' };
  const runtime = { id: device.id, platform: 'android', epoch: 1 };
  const transport = { transportId: 7, assertCurrent() {} };
  const balances = createSimBalances({
    store: { read: () => state, update: async change => change(state) },
    getAdbPath: () => adb,
    changed() {},
    readApp: async () => app,
  });
  t.after(balances.stop);
  assert.equal(await balances.queryBalance(runtime, 1, transport), 'app');
  assert.equal(balances.view(device)[1].amountFen, -9080);
  assert.equal(state.simBalances[device.sims[0].number].source, 'carrier-app');
  await assert.rejects(readFile(log), { code: 'ENOENT' });
  app = null;
  await assert.rejects(balances.queryBalance(runtime, 1, transport), { code: 'UNAVAILABLE' });
  device.smsPairing = 'paired';
  assert.equal(await balances.queryBalance(runtime, 1, transport), 'sms');
  assert.equal(await balances.queryBalance(runtime, 1, transport), 'pending');
  assert.equal(await readFile(log, 'utf8'), 'sent\n');
  assert.equal(balances.view(device)[1].status, 'waiting');
  assert.equal(balances.view(device)[1].amountFen, -9080);
});
