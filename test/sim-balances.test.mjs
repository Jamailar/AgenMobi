import assert from 'node:assert/strict';
import test from 'node:test';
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
