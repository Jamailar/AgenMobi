export type AgentApi = 'responses' | 'chat' | 'anthropic' | 'gemini';
export type AgentAuth = 'key' | 'none';
export const agentProviderPresets: readonly {
  id: string;
  name: string;
  api: AgentApi;
  baseUrl: string;
  auth: AgentAuth;
}[];
