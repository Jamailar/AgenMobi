// Template variables are written as {{name}}. Names are free text (Chinese is
// fine) without braces or newlines, so they read naturally inside a prompt.
const VARIABLE = /\{\{\s*([^{}\n]{1,40}?)\s*\}\}/g;

/** Distinct variable names in order of first appearance. */
export function templateVariables(text) {
  const names = [];
  for (const match of String(text ?? '').matchAll(VARIABLE)) {
    if (!names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

/** Fills {{name}} placeholders. Returns the prompt and any names that still lack a value. */
export function fillTemplate(text, values = {}) {
  const missing = [];
  const prompt = String(text ?? '').replace(VARIABLE, (whole, name) => {
    const value = typeof values?.[name] === 'string' ? values[name].trim() : '';
    if (!value) {
      if (!missing.includes(name)) missing.push(name);
      return whole;
    }
    return value;
  });
  return { prompt, missing };
}


export const MAX_STEPS = 30;

/**
 * The text the device AI receives for a workflow: its standing instructions, then the
 * numbered steps. Steps are what the editor draws as a flow chart; the AI reads them as a list.
 */
export function workflowText(workflow) {
  const instructions = String(workflow?.prompt ?? '').trim();
  const steps = (Array.isArray(workflow?.steps) ? workflow.steps : [])
    .map(step => ({ title: String(step?.title ?? '').trim(), detail: String(step?.detail ?? '').trim() }))
    .filter(step => step.title);
  const list = steps.map((step, index) => `${index + 1}. ${step.title}${step.detail ? `\n   ${step.detail.replace(/\n/g, '\n   ')}` : ''}`);
  return [instructions, list.length ? `操作步骤（按顺序执行，每步之后读屏确认再继续）：\n${list.join('\n')}` : '']
    .filter(Boolean).join('\n\n');
}
