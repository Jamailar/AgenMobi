import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { fault, id } from '../shared/contracts.mjs';

const modelId = z.string().trim().min(1).max(250);
const name = z.string().trim().min(1).max(120);
const connection = {
  api: z.enum(['responses', 'chat', 'anthropic', 'gemini']),
  baseUrl: z.string().trim().min(1).max(2000),
  modelsUrl: z.string().trim().max(2000),
  auth: z.enum(['key', 'none']),
  apiKey: z.string().trim().max(4096).nullable().optional(),
};
const route = z.object({ providerId: id, modelId }).strict();

export const agentProviderCommands = {
  saveAgentProvider: z.object({ id: id.optional(), presetId: id, name, ...connection,
    models: z.array(z.object({ id: modelId, name }).strict()).max(500) }).strict(),
  deleteAgentProvider: z.object({ providerId: id }).strict(),
  setAgentModel: route,
  fetchAgentModels: z.object({ providerId: id.optional(), presetId: id.optional(), ...connection }).strict(),
  testAgentModel: route,
};

const APIS = new Set(['responses', 'chat', 'anthropic', 'gemini']);
const DEFAULT_BASES = {
  responses: 'https://api.openai.com/v1', chat: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1', gemini: 'https://generativelanguage.googleapis.com/v1beta',
};
const MAX_CATALOG_BYTES = 2 * 1024 * 1024;

function string(value, label, max = 500) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw fault('INVALID_PROVIDER', `${label}无效`);
  }
  return value.trim();
}

function url(value, base = false) {
  let parsed;
  try { parsed = new URL(string(value, 'API 地址', 2048)); }
  catch { throw fault('INVALID_PROVIDER_URL', '请输入完整的 HTTP 或 HTTPS 地址'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || value.includes('?') || value.includes('#')) {
    throw fault('INVALID_PROVIDER_URL', 'API 地址不能包含账号、密码、查询参数或片段');
  }
  let path = parsed.pathname.replace(/\/+$/, '');
  if (base) path = path.replace(/\/(?:chat\/completions|responses|messages|models)$/, '');
  parsed.pathname = path || '/';
  return parsed.toString().replace(/\/$/, '');
}

function models(value, limit = 500) {
  if (!Array.isArray(value) || value.length > limit) throw fault('INVALID_MODELS', '模型列表无效');
  const unique = new Map();
  for (const item of value) {
    const id = string(item?.id, '模型 ID', 250);
    unique.set(id, { id, name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : id.slice(0, 120) });
  }
  return [...unique.values()];
}

function provider(input, previous) {
  if (!APIS.has(input.api)) throw fault('INVALID_PROVIDER_API', '请选择支持的 API 格式');
  if (!['key', 'none'].includes(input.auth)) throw fault('INVALID_PROVIDER_AUTH', '请选择认证方式');
  return {
    id: previous?.id ?? randomUUID(), presetId: string(input.presetId, '供应商'),
    name: string(input.name, '供应商名称'), api: input.api,
    baseUrl: url(input.baseUrl ?? DEFAULT_BASES[input.api], true),
    modelsUrl: input.modelsUrl === undefined || input.modelsUrl === null || input.modelsUrl === '' ? '' : url(input.modelsUrl), auth: input.auth,
    models: models(input.models),
  };
}

function sameOrigin(left, right) { return new URL(left).origin === new URL(right).origin; }

function environmentAllowed(item) {
  return item.presetId === 'openai' && ['chat', 'responses'].includes(item.api)
    && item.baseUrl === 'https://api.openai.com/v1' && item.auth === 'key';
}

async function catalogBody(response) {
  if (Number(response.headers.get('content-length')) > MAX_CATALOG_BYTES) {
    await response.body?.cancel();
    throw fault('CATALOG_TOO_LARGE', '模型列表过大，请手动添加模型');
  }
  if (!response.body) throw fault('INVALID_CATALOG', '供应商没有返回模型列表');
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_CATALOG_BYTES) {
        await reader.cancel();
        throw fault('CATALOG_TOO_LARGE', '模型列表过大，请手动添加模型');
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw fault('INVALID_CATALOG', '供应商返回的模型列表格式无效，请手动添加模型'); }
}

export function createAgentProviderConfig({ store, safeStorage, changed, fetcher = fetch }) {
  function read(data = store.read()) {
    const settings = data.agentSettings ?? {};
    if (Array.isArray(settings.providers)) return { providers: settings.providers, route: settings.route ?? null };
    const model = settings.model || 'gpt-5.4-mini';
    return {
      providers: [{ id: 'openai-default', presetId: 'openai', name: 'OpenAI', api: 'responses',
        baseUrl: DEFAULT_BASES.responses, modelsUrl: '', auth: 'key', models: [{ id: model, name: model }],
        ...(settings.encryptedKey ? { encryptedKey: settings.encryptedKey } : {}) }],
      route: { providerId: 'openai-default', modelId: model },
    };
  }

  function environmentKey(item) { return environmentAllowed(item) ? process.env.OPENAI_API_KEY?.trim() : undefined; }

  function credential(item) {
    if (item.auth === 'none') return 'none';
    if (item.encryptedKey && safeStorage.isEncryptionAvailable()) return 'saved';
    return environmentKey(item) ? 'environment' : 'missing';
  }

  function secret(item) {
    if (item.auth === 'none') return undefined;
    if (item.encryptedKey && safeStorage.isEncryptionAvailable()) {
      try {
        const value = safeStorage.decryptString(Buffer.from(item.encryptedKey, 'base64')).trim();
        if (value) return value;
      } catch { /* Use an explicitly applicable environment credential if available. */ }
    }
    const value = environmentKey(item);
    if (value) return value;
    throw fault('CREDENTIAL_MISSING', '请先配置此供应商的 API Key');
  }

  function state() {
    const config = read();
    const providers = config.providers.map(item => {
      const { encryptedKey, ...publicItem } = item;
      return { ...structuredClone(publicItem), credential: credential(item) };
    });
    const selected = providers.find(item => item.id === config.route?.providerId);
    const ready = Boolean(selected?.models.some(item => item.id === config.route?.modelId)
      && selected.credential !== 'missing');
    return { providers, route: structuredClone(config.route), ready };
  }

  async function write(mutate) {
    await store.update(draft => {
      const config = read(draft);
      mutate(config);
      draft.agentSettings ??= {};
      Object.assign(draft.agentSettings, config);
      delete draft.agentSettings.model;
      delete draft.agentSettings.encryptedKey;
    });
    changed?.();
    return state();
  }

  async function save(input) {
    let encryptedKey;
    if (input.apiKey !== undefined && input.apiKey !== null && typeof input.apiKey !== 'string') {
      throw fault('INVALID_CREDENTIAL', 'API Key 格式无效');
    }
    if (input.auth === 'key' && input.apiKey?.trim()) {
      const value = string(input.apiKey, 'API Key', 16384);
      if (!safeStorage.isEncryptionAvailable()) throw fault('CREDENTIAL_UNAVAILABLE', '系统加密暂不可用，请先解锁钥匙串');
      encryptedKey = safeStorage.encryptString(value).toString('base64');
    }
    return write(config => {
      const previous = input.id ? config.providers.find(item => item.id === input.id) : undefined;
      if (input.id && !previous) throw fault('PROVIDER_NOT_FOUND', '供应商已被删除，请刷新设置');
      const hadUsableProvider = config.providers.some(current => current.models.length && credential(current) !== 'missing');
      const selected = config.providers.find(current => current.id === config.route?.providerId);
      const placeholderSelected = selected?.id === 'openai-default' && selected.models.length === 1
        && selected.models[0].id === 'gpt-5.4-mini' && credential(selected) === 'missing';
      const item = provider(input, previous);
      if (item.auth === 'key') {
        if (encryptedKey) item.encryptedKey = encryptedKey;
        else if (input.apiKey !== null && previous?.encryptedKey && sameOrigin(previous.baseUrl, item.baseUrl)) {
          item.encryptedKey = previous.encryptedKey;
        }
      }
      config.providers = previous ? config.providers.map(current => current.id === item.id ? item : current) : [...config.providers, item];
      const removedActiveModel = config.route?.providerId === item.id && !item.models.some(model => model.id === config.route.modelId);
      if (removedActiveModel) config.route = null;
      if (!removedActiveModel && ((!config.route && !hadUsableProvider) || placeholderSelected)
        && item.models.length && credential(item) !== 'missing') config.route = { providerId: item.id, modelId: item.models[0].id };
    });
  }

  function remove(providerId) {
    return write(config => {
      config.providers = config.providers.filter(item => item.id !== providerId);
      if (config.route?.providerId === providerId) config.route = null;
    });
  }

  function setRoute(route) {
    return write(config => {
      const item = config.providers.find(item => item.id === route?.providerId);
      if (!item?.models.some(model => model.id === route.modelId)) throw fault('MODEL_NOT_FOUND', '请选择已配置的模型');
      config.route = { providerId: item.id, modelId: route.modelId };
    });
  }

  function resolve(optionalRoute) {
    const config = read();
    const route = optionalRoute ?? config.route;
    const item = config.providers.find(item => item.id === route?.providerId);
    if (!item?.models.some(model => model.id === route.modelId)) throw fault('MODEL_NOT_FOUND', '请先选择 Agent 使用的模型');
    return { providerId: item.id, modelId: route.modelId, api: item.api, baseUrl: item.baseUrl,
      apiKey: secret(item), name: item.name };
  }

  async function fetchModels(input) {
    const previous = read().providers.find(item => item.id === input.providerId);
    if (input.providerId && !previous) throw fault('PROVIDER_NOT_FOUND', '供应商已被删除，请刷新设置');
    const item = provider({ ...previous, ...input, presetId: input.presetId ?? previous?.presetId ?? 'custom',
      name: previous?.name ?? 'Custom', models: [] }, previous);
    if (input.apiKey !== undefined && input.apiKey !== null && typeof input.apiKey !== 'string') throw fault('INVALID_CREDENTIAL', 'API Key 格式无效');
    const explicitKey = input.apiKey?.trim();
    if (item.auth === 'key' && input.apiKey !== null && previous?.encryptedKey && sameOrigin(previous.baseUrl, item.baseUrl)) {
      item.encryptedKey = previous.encryptedKey;
    }
    const endpoint = item.modelsUrl || `${item.baseUrl}/models`;
    if (item.auth === 'key' && !sameOrigin(item.baseUrl, endpoint) && !explicitKey) {
      throw fault('CREDENTIAL_ORIGIN_MISMATCH', '模型列表地址与 API 地址不同，请使用同源地址或重新输入此请求使用的 API Key');
    }
    const apiKey = item.auth === 'none' ? undefined : explicitKey || secret(item);
    if (item.auth === 'key' && !apiKey) throw fault('CREDENTIAL_MISSING', '请先配置此供应商的 API Key');
    const headers = { Accept: 'application/json' };
    if (item.api === 'anthropic') {
      headers['anthropic-version'] = '2023-06-01';
      if (apiKey) headers['x-api-key'] = apiKey;
    } else if (item.api === 'gemini') {
      if (apiKey) headers['x-goog-api-key'] = apiKey;
    } else if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    let response;
    let payload;
    try {
      response = await fetcher(endpoint, { method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(15_000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw fault('CATALOG_REQUEST_FAILED', `获取模型失败（HTTP ${response.status}），可手动添加模型`);
      }
      payload = await catalogBody(response);
    } catch (error) {
      if (error.code && ['CATALOG_REQUEST_FAILED', 'CATALOG_TOO_LARGE', 'INVALID_CATALOG'].includes(error.code)) throw error;
      throw fault('CATALOG_REQUEST_FAILED', '无法获取模型，请检查地址、密钥和网络，或手动添加模型');
    }
    const entries = payload?.data ?? payload?.models ?? payload?.output?.models;
    if (!Array.isArray(entries)) throw fault('INVALID_CATALOG', '供应商没有返回模型列表，可手动添加模型');
    const descriptors = entries.slice(0, 5000).flatMap(entry => {
      const rawId = typeof entry === 'string' ? entry : entry?.id ?? entry?.model ?? entry?.name;
      if (typeof rawId !== 'string' || !rawId.trim()) return [];
      const id = item.api === 'gemini' ? rawId.replace(/^models\//, '') : rawId;
      if (id.trim().length > 250) return [];
      return [{ id, name: entry?.displayName ?? entry?.display_name ?? id }];
    });
    return models(descriptors, 5000).sort((left, right) => left.id.localeCompare(right.id));
  }

  return { state, save, remove, setRoute, fetchModels, resolve };
}
