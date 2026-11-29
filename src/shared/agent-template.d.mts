export function templateVariables(text: string): string[];
export function fillTemplate(text: string, values?: Record<string, string>): { prompt: string; missing: string[] };
export const MAX_STEPS: number;
export function workflowText(workflow: { prompt?: string; steps?: { title: string; detail?: string }[] }): string;
