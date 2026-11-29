import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { ToolLoopAgent, isStepCount, tool } from 'ai';
import { z } from 'zod';
import { fault } from '../shared/contracts.mjs';

export function modelOptions(api) {
  return api === 'responses'
    ? { openai: { parallelToolCalls: false, store: false, include: ['reasoning.encrypted_content'] } }
    : undefined;
}

export function createAgentModel({ api, baseUrl: baseURL, apiKey }, modelId, fetcher = fetch) {
  const options = { baseURL, apiKey: apiKey ?? '', fetch: (url, init) => {
    const headers = new Headers(init?.headers);
    if (!apiKey) for (const header of ['authorization', 'x-api-key', 'x-goog-api-key']) headers.delete(header);
    return fetcher(url, { ...init, headers, redirect: 'error' });
  } };
  switch (api) {
    case 'responses': return createOpenAI(options).responses(modelId);
    case 'chat': return createOpenAICompatible({ ...options, name: 'compatible' }).chatModel(modelId);
    case 'anthropic': return createAnthropic(options)(modelId);
    case 'gemini': return createGoogleGenerativeAI(options)(modelId);
  }
}

// Chat Completions transports tool results as text. Put the current screenshot
// in a user image part, while retaining the tool call ID and metadata.
export function chatImages({ messages }) {
  const next = [];
  for (const message of messages) {
    if (message.role !== 'tool') { next.push(message); continue; }
    const images = [];
    const content = message.content.map(part => {
      if (part.type !== 'tool-result' || part.output.type !== 'content') return part;
      const text = [];
      for (const item of part.output.value) {
        if (item.type === 'text') text.push(item);
        if (item.type === 'file' && item.mediaType.startsWith('image/') && item.data.type === 'data') {
          images.push({ type: 'file', data: item.data.data, mediaType: item.mediaType });
        }
      }
      return { ...part, output: { type: 'content', value: text } };
    });
    next.push({ ...message, content });
    if (images.length) next.push({ role: 'user', content: images });
  }
  // Only the newest screenshot is required for the next touch operation.
  let found = false;
  for (let index = next.length - 1; index >= 0; index--) {
    const message = next[index];
    if (message.role !== 'user' || !Array.isArray(message.content) || !message.content.length ||
        !message.content.every(item => item.type === 'file' && item.mediaType.startsWith('image/'))) continue;
    if (found) next.splice(index, 1);
    found = true;
  }
  return { messages: next };
}

export function modelError(error) {
  error = error?.lastError ?? error;
  if (error?.statusCode === 401 || error?.statusCode === 403) return '供应商拒绝了请求，请检查 API 密钥和模型权限。';
  if (error?.statusCode === 404) return '未找到模型或接口，请检查供应商地址、API 格式和模型 ID。';
  if (error?.statusCode === 429) return '供应商请求受限，请检查额度或稍后重试。';
  return '模型调用未完成，请检查供应商配置、模型能力或网络。';
}

export async function testAgentModel(connection, model = createAgentModel(connection, connection.modelId)) {
  // Generated test fixtures, independent of devices and user content.
  const images = {
    red: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeUlEQVR4nO3PQQkAMAzAwEqpf20TMRF7HINABFzm7H7dcEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFj11zscEPSAIgfAAAAABJRU5ErkJggg==',
    blue: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAe0lEQVR4nO3PUQkAIBTAwBfFOPbPYQhD+HEIgwW4zdrn64YLGtCCBrSgAS1oQAsa0IIGtKABLWhACxrQgga0oAEtaEALGtCCBrSgAS1oQAsa0IIGtKABLWhACxrQgga0oAEtaEALGtCCBrSgAS1oQAsa0IIGtKABLXjsAnsXQTyAq1edAAAAAElFTkSuQmCC',
  };
  const expected = Math.random() < 0.5 ? 'red' : 'blue';
  let submitted = false;
  const agent = new ToolLoopAgent({
    model, maxRetries: 0, maxOutputTokens: 512, stopWhen: isStepCount(3), toolCallConcurrency: 1,
    providerOptions: modelOptions(connection.api),
    prepareStep: connection.api === 'chat' ? chatImages : undefined,
    instructions: '这是视觉和工具调用测试。先调用 read_image 获取一张纯色图。根据图片颜色调用 acknowledge_image。',
    tools: {
      read_image: tool({
        description: '返回测试图片。', inputSchema: z.object({}).strict(), execute: () => images[expected],
        toModelOutput: ({ output }) => ({ type: 'content', value: [
          { type: 'text', text: '请查看随附的纯色图，报告红色或蓝色。' },
          { type: 'file', mediaType: 'image/png', data: { type: 'data', data: output } },
        ] }),
      }),
      acknowledge_image: tool({
        description: '报告测试图片颜色。', inputSchema: z.object({ color: z.enum(['red', 'blue']) }).strict(), execute: ({ color }, { messages }) => {
          submitted = color === expected && messages.some(message => message.role === 'tool' && message.content.some(part => part.type === 'tool-result' && part.toolName === 'read_image'));
          return { received: submitted };
        },
      }),
    },
  });
  try { await agent.generate({ prompt: '开始测试。', abortSignal: AbortSignal.timeout(30_000) }); }
  catch (error) { throw fault('MODEL_TEST_FAILED', modelError(error)); }
  if (!submitted) throw fault('MODEL_TEST_FAILED', '模型没有完成截图和工具调用测试，请检查模型能力。');
}
