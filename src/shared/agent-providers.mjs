export const agentProviderPresets = [
  { id: 'openai', name: 'OpenAI', api: 'responses', baseUrl: 'https://api.openai.com/v1', auth: 'key' },
  { id: 'anthropic', name: 'Anthropic', api: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', auth: 'key' },
  { id: 'gemini', name: 'Gemini', api: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', auth: 'key' },
  { id: 'openrouter', name: 'OpenRouter', api: 'chat', baseUrl: 'https://openrouter.ai/api/v1', auth: 'key' },
  { id: 'dashscope', name: '阿里云百炼', api: 'chat', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', auth: 'key' },
  { id: 'siliconflow', name: '硅基流动', api: 'chat', baseUrl: 'https://api.siliconflow.cn/v1', auth: 'key' },
  { id: 'ollama-local', name: 'Ollama', api: 'chat', baseUrl: 'http://127.0.0.1:11434/v1', auth: 'none' },
  { id: 'lmstudio-local', name: 'LM Studio', api: 'chat', baseUrl: 'http://127.0.0.1:1234/v1', auth: 'none' },
  { id: 'vllm-local', name: 'vLLM', api: 'chat', baseUrl: 'http://127.0.0.1:8000/v1', auth: 'none' },
  { id: 'custom', name: '自定义供应商', api: 'chat', baseUrl: '', auth: 'key' },
];
