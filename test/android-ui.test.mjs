import assert from 'node:assert/strict';
import test from 'node:test';
import { runAdb } from '../src/main/adb.mjs';
import { parseUiHierarchy, readAndroidUiTree } from '../src/main/android-ui.mjs';

const xml = `UI hierchary dumped to: /dev/tty\r\n<hierarchy rotation="0"><node text="" bounds="[0,0][1080,2400]" clickable="false" enabled="true"><node text="发布" content-desc="提交" resource-id="com.example:id/publish" class="android.widget.Button" bounds="[500,1000][900,1100]" clickable="true" enabled="true" selected="false" checked="false"/></node></hierarchy>`;

test('maps UI hierarchy bounds to screenshot coordinates', () => {
  const tree = parseUiHierarchy(xml, 540, 1200, 1080, 2400);
  assert.equal(tree.rotation, 0);
  assert.deepEqual(tree.nodes[1], {
    text: '发布', description: '提交', resourceId: 'com.example:id/publish', className: 'android.widget.Button',
    bounds: { left: 250, top: 500, right: 450, bottom: 550 },
    clickable: true, enabled: true, focused: false, selected: false, checked: false,
  });
});

test('focused system overlay takes precedence over resumed app', async () => {
  let checks = 0;
  const result = await readAndroidUiTree({ transportId: 7, width: 540, height: 1200,
    sourceWidth: 1080, sourceHeight: 2400, rotation: 0, check: () => { checks++; },
    dump: async () => xml,
    shell: async ({ args }) => args[1] === 'window'
      ? 'mCurrentFocus=Window{123 u0 com.android.permissioncontroller/.permission.ui.GrantPermissionsActivity}'
      : 'topResumedActivity=ActivityRecord{123 u0 com.example/.MainActivity t5}',
  });
  assert.equal(result.packageName, 'com.android.permissioncontroller');
  assert.equal(result.activity, 'com.android.permissioncontroller.permission.ui.GrantPermissionsActivity');
  assert.equal(result.windowInstance, undefined);
  assert.equal(result.nodes.length, 2);
  assert.ok(checks >= 3);
});

test('picker continuity requires live matching window, resumed activity, Android user and tree package', async () => {
  const activity = 'com.xingin.xhs/.VideoCoverChooseActivity';
  const inspect = async (windowToken = 'abc', record = 'def', user = 0, marker = 'topResumedActivity=', treePackage = 'com.xingin.xhs') =>
    (await readAndroidUiTree({ width: 540, height: 1200, sourceWidth: 1080, sourceHeight: 2400, rotation: 0,
      dump: async () => xml.replace('<node text=""', `<node package="${treePackage}" text=""`),
      shell: async ({ args }) => args[1] === 'window' ? `mCurrentFocus=Window{${windowToken} u0 ${activity}}` :
        `${marker}ActivityRecord{${record} u${user} ${activity} t505}`,
    })).windowInstance;
  const original = await inspect();
  assert.match(original, /^[0-9a-f]{64}$/u);
  assert.equal(await inspect(), original);
  assert.notEqual(await inspect('abc1'), original);
  assert.notEqual(await inspect('abc', 'def1'), original);
  assert.equal(await inspect('abc', 'def', 10), undefined);
  assert.equal(await inspect('abc', 'def', 0, 'mLastResumedActivity='), undefined);
  assert.equal(await inspect('abc', 'def', 0, 'topResumedActivity=', 'other.app'), undefined);
});

test('rejects changed rotation before foreground lookup', async () => {
  await assert.rejects(readAndroidUiTree({ transportId: 7, width: 540, height: 1200,
    sourceWidth: 1080, sourceHeight: 2400, rotation: 1, dump: async () => xml,
    shell: async () => { throw new Error('must not query after rotation mismatch'); },
  }), { code: 'SNAPSHOT_STALE' });
});

test('an animated Android view retains its foreground identity when the tree is busy', async () => {
  const result = await readAndroidUiTree({ transportId: 7, width: 540, height: 1200,
    sourceWidth: 1080, sourceHeight: 2400, rotation: 0,
    dump: async () => 'ERROR: could not get idle state.',
    shell: async ({ args }) => args[1] === 'window'
      ? 'mCurrentFocus=Window{1 u0 com.xingin.xhs/com.xingin.capa.video_edit.VideoEditActivityV3}'
      : '',
  });
  assert.equal(result.activity, 'com.xingin.capa.video_edit.VideoEditActivityV3');
  assert.equal(result.treeUnavailable, true);
  assert.deepEqual(result.nodes, []);
});

test('ADB subprocess deadline produces a typed error', async () => {
  await assert.rejects(runAdb(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 25 }),
    { code: 'ADB_TIMEOUT', message: /25 毫秒内未响应/u });
});

test('a dump deadline returns only a live, matched window identity without stale UI nodes', async () => {
  const activity = 'com.xingin.xhs/com.xingin.capa.videotool.VideoEditActivityV3';
  const shell = async ({ args }) => args[1] === 'window'
    ? `mCurrentFocus=Window{abc u0 ${activity}}`
    : `topResumedActivity=ActivityRecord{def u0 ${activity} t505}`;
  const inspect = (dump, shellOverride = shell) => readAndroidUiTree({ width: 540, height: 1200,
    sourceWidth: 1080, sourceHeight: 2400, rotation: 0, dump, shell: shellOverride });
  const timeout = async () => { throw Object.assign(new Error('synthetic timeout'), { code: 'ADB_TIMEOUT' }); };
  const timedOut = await inspect(timeout);
  const complete = await inspect(async () => xml.replace('<node text=""', '<node package="com.xingin.xhs" text=""'));
  assert.equal(timedOut.activity, 'com.xingin.capa.videotool.VideoEditActivityV3');
  assert.equal(timedOut.treeReadError, 'ADB_TIMEOUT');
  assert.equal(timedOut.treeUnavailable, true);
  assert.deepEqual(timedOut.nodes, []);
  assert.match(complete.windowInstance, /^[a-f0-9]{64}$/u);
  assert.equal(timedOut.windowInstance, complete.windowInstance);
  const overlay = await inspect(timeout, args => args.args[1] === 'window'
    ? 'mCurrentFocus=Window{fed u0 NotificationShade}' : shell(args));
  assert.equal(overlay.packageName, 'com.android.systemui');
  assert.equal(overlay.windowInstance, undefined);
  const fallback = await inspect(timeout, args => args.args[1] === 'window' ? 'mCurrentFocus=null' : shell(args));
  assert.equal(fallback.windowInstance, undefined);
  await assert.rejects(inspect(async () => { throw new Error('device transport disconnected'); }), /transport disconnected/u);
});

test('reports SystemUI when NotificationShade covers the resumed app', async () => {
  const systemXml = xml.replace('<node text="" bounds=', '<node package="com.android.systemui" text="" bounds=');
  const result = await readAndroidUiTree({ transportId: 7, width: 540, height: 1200,
    sourceWidth: 1080, sourceHeight: 2400, rotation: 0, dump: async () => systemXml,
    shell: async ({ args }) => args[1] === 'window'
      ? 'mCurrentFocus=Window{123 u0 NotificationShade}'
      : 'mResumedActivity: ActivityRecord{123 u0 com.example/.MainActivity t5}',
  });
  assert.equal(result.packageName, 'com.android.systemui');
  assert.equal(result.activity, 'NotificationShade');
});
