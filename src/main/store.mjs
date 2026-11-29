import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

const initial = { version: 1, devices: [], groups: [], jobs: [], accounts: [], adbPath: null };

export async function openStore(path) {
  let data;
  try { data = JSON.parse(await readFile(path, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    data = structuredClone(initial);
  }
  if (data.version !== 1 || !Array.isArray(data.devices) || !Array.isArray(data.groups) || !Array.isArray(data.jobs)) {
    throw new Error('不支持的 AgenMobi 数据格式');
  }
  // Added after version 1 shipped; older files simply have no accounts yet.
  if (!Array.isArray(data.accounts)) data.accounts = [];

  let writes = Promise.resolve();
  const store = {
    read: () => data,
    update(mutate) {
      const write = writes.then(async () => {
        const draft = structuredClone(data);
        const result = mutate(draft);
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        const temp = path + '.' + randomUUID();
        try {
          const file = await open(temp, 'wx', 0o600);
          try {
            await file.writeFile(JSON.stringify(draft));
            await file.sync();
          } finally {
            await file.close();
          }
          await rename(temp, path);
          data = draft;
        } finally {
          await unlink(temp).catch(() => {});
        }
        return result;
      });
      writes = write.catch(() => {});
      return write;
    },
  };
  // Migrate the Watcha accounts registered before custom columns were available.
  const isLegacyWatcha = account => account.platform === 'other' && account.name === '观猹' && account.note?.startsWith('观猹 · ');
  if (data.accounts.some(isLegacyWatcha)) {
    await store.update(draft => {
      draft.customPlatforms ??= [];
      let column = draft.customPlatforms.find(item => item.id === 'custom-watcha' || item.name === '观猹');
      if (!column) {
        column = { id: 'custom-watcha', name: '观猹', packageName: 'cn.watcha.android', accountTypes: [] };
        draft.customPlatforms.push(column);
      }
      for (const account of draft.accounts.filter(isLegacyWatcha)) {
        const duplicate = draft.accounts.some(item => item.platform === column.id
          && item.deviceId === account.deviceId && item.handle.toLowerCase() === account.handle.toLowerCase());
        if (!duplicate) account.platform = column.id;
      }
    });
  }
  return store;
}
