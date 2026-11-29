import { fault } from '../shared/contracts.mjs';
import { fillTemplate, workflowText } from '../shared/agent-template.mjs';
import { DECLARATIONS } from './xhs-compose-actions.mjs';

const key = value => String(value ?? '').normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
const aliases = new Map([
  ...DECLARATIONS.map(label => [key(label), label]),
  ...['我的内容无需声明', '我的内容无需任何声明', '无须声明'].map(alias => [alias, '无需声明']),
  ...['ai声明', 'ai合成', 'ai合成内容', 'ai生成', 'ai生成内容'].map(alias => [alias, '含 AI 合成内容']),
  ['虚构演绎', '含虚构演绎内容'], ['转载', '内容为转载'], ['自行拍摄', '内容为自行拍摄'],
]);
const sources = new Map([
  ...aliases,
  ['ai制作', '含 AI 合成内容'], ['人工智能生成', '含 AI 合成内容'], ['虚拟演绎', '含虚构演绎内容'],
  ['网络转载', '内容为转载'], ['从网上转载', '内容为转载'], ['本人拍摄', '内容为自行拍摄'],
  ['营销', '内容含营销信息'], ['营销信息', '内容含营销信息'], ['个人观点', '个人观点，仅供参考'],
  ['符合无需声明条件', '无需声明'],
]);

function optionsPattern(labels) {
  return [...labels].sort((a, b) => b.length - a.length).map(label => label
    .replace(/[，,]/gu, '[，,]').replace(/ai/gu, '[ \\t]*AI[ \\t]*')).join('|');
}

const options = optionsPattern(aliases.keys());
const directive = () => new RegExp(
  `((?:声明[ \\t]*(?:选项[ \\t]*)?(?:设置为|设为|改为|选择|为|是|用|默认|[：:])|(?:选择|选中|选用|勾选|设为|改为|标注为|点击|点|选|使用))[ \\t]*)[「『“"']?[ \\t]*(${options})[ \\t]*[」』”"']?`, 'giu');
const alternative = new RegExp(`^[ \\t]*(?:或者|或|以及|和|[、/，,])[ \\t]*[「『“"']?[ \\t]*(${options})`, 'iu');
const factualSource = new RegExp(`^(?:(?:本次|本条|这段|这条|这个|该|此|本)?(?:视频|内容|素材)(?:的?来源)?|实际来源)[ \\t]*(?:(?<negative>并非|不是|非)|是|为|由|[：:])?[ \\t]*(?:(?:使用|采用|用)[ \\t]*)?(?<source>${optionsPattern(sources.keys())})(?:的)?(?:$|[。！？!?.；;，,])`, 'iu');
const conditional = /如果|假如|假设|倘若|若|仅当|只要|已知为|是否|可能|不确定|视情况|^\s*(?:则|就|如(?!实))/u;
const negated = /(?:不要|不用|无需|不得|不能|不应|不可以|禁止|别|避免|而非|不)[ \t]*(?:再|去|误)?[ \t]*$/u;
const clauses = /[^。！？!?；;\n]+[。！？!?；;]?/gu;
const sourcePolicy = /(?:按|依据|根据|以)(?:本次|内容|素材)?(?:的)?(?:真实|实际)来源|(?:如果|若|已知为).{0,30}(?:如实|声明)/u;
const xhsPlatform = /小红书|xiaohongshu|rednote|\bxhs\b|com\.xingin\.xhs/iu;
const publishAction = /(?<!已)发布(?:到|一条|一篇|小红书|图文|视频|笔记|帖子)|确认并发布|发小红书(?:图文|视频|笔记)|(?:^|\n|\d+\.\s*)发布(?:$|[\n。；])/u;

function instructions(text) {
  const mask = match => match.replace(/[^\r\n]/g, ' ');
  return String(text ?? '').replace(/(?:标题|正文|文案)[ \t]*(?:用|写为|为|[：:])[ \t]*(?:「[^」]*」|『[^』]*』|“[^”]*”|《[^》]*》|"[^"]*")/gu, mask)
    .replace(/(^|[。；;])[ \t]*(?:正文|文案)[ \t]*[：:][^\r\n]*(?:\r?\n(?![ \t]*(?:\r?$|\d+\.|(?:内容声明|内容来源)[ \t]*[：:]))[^\r\n]+)*/gmu,
      (match, boundary) => boundary + mask(match.slice(boundary.length)))
    .replace(/^[ \t]*标题[ \t]*[：:].*$/gmu, mask);
}

export { instructions as xhsInstructionText };

function declarationDirectives(text) {
  return [...text.matchAll(clauses)].flatMap(part => [...part[0].matchAll(directive())].map(match => {
    const prefix = part[0].slice(0, match.index);
    const current = prefix.split(/[，,]/u).at(-1);
    const other = alternative.exec(part[0].slice(match.index + match[0].length));
    return { index: part.index + match.index, length: match[0].length, action: match[1],
      value: aliases.get(key(match[2])), alternative: other && aliases.get(key(other[1])),
      conditional: conditional.test(prefix), negated: negated.test(current) };
  }));
}

function declaredValue(value, map, label) {
  if (value === undefined) return undefined;
  const result = map.get(key(value));
  if (!result) throw fault('INVALID_ARGUMENT', `无法识别${label}「${String(value).slice(0, 50)}」。请提供一个小红书可用声明选项或明确的素材来源。`);
  return result;
}

/** Kept for callers that still surface a declaration question; the executor never blocks on it. */
export const xhsDeclarationRequired = '如需设置小红书内容声明，请指定一个声明选项；不指定则不设置声明。';

/**
 * Resolve the declaration this request asks for. Instruction-following order:
 * an explicit variable wins, then the last directive written in the request text.
 * Nothing here judges whether the choice is "true"; an absent choice means "do not set a declaration".
 */
export function resolveXhsDeclaration({ message, variables = {} } = {}) {
  const explicit = [variables.内容声明, variables.declaration].map(value => declaredValue(value, aliases, '声明')).find(Boolean)
    ?? [variables.内容来源, variables.contentSource].map(value => declaredValue(value, sources, '内容来源')).find(Boolean);
  if (explicit) return explicit;
  const text = instructions(message);
  const facts = [...text.matchAll(clauses)].flatMap(part => part[0].split(/[，,]/u).flatMap(clause => {
    if (conditional.test(clause)) return [];
    const match = factualSource.exec(clause.trim())?.groups;
    return match && !match.negative ? [{ index: part.index, value: sources.get(key(match.source)) }] : [];
  }));
  const statements = [...declarationDirectives(text).filter(action => !action.conditional && !action.negated), ...facts]
    .sort((a, b) => a.index - b.index);
  return statements.at(-1)?.value ?? aliases.get(key(text).replace(/^[「『“"']|[」』”"']$/gu, ''));
}

export function isXhsDeclarationRequest(text) {
  const current = instructions(text);
  return xhsPlatform.test(text) && (declarationDirectives(current).length > 0 || sourcePolicy.test(current) ||
    publishAction.test(current) || /(?:选择|勾选|设置|填写|修改|更新).*(?:声明|内容来源)|声明选项/u.test(current));
}

/** The declaration a saved workflow fixes, if any. The last unconditional directive wins; nothing is rejected. */
export function resolveWorkflowDeclaration(template) {
  const actions = declarationDirectives(instructions(workflowText(template)))
    .filter(action => !action.conditional && !action.negated && !action.alternative);
  return actions.at(-1)?.value;
}

/** This invocation's explicit choice overrides the workflow's saved value. */
export function resolveBoundXhsDeclaration(requiredDeclaration, { message, variables } = {}) {
  return resolveXhsDeclaration({ message, variables }) ?? requiredDeclaration;
}

/** A saved workflow supplies the process. This invocation may override the declaration it names. */
export function prepareWorkflowPrompt(template, { message, variables, xiaohongshu = false } = {}) {
  const text = workflowText(template);
  const filled = fillTemplate(text, variables);
  if (filled.missing.length) throw fault('INVALID_ARGUMENT', `请填写变量：${filled.missing.join('、')}`);
  let prompt = filled.prompt;
  let declaration;
  if (xiaohongshu || xhsPlatform.test([template.name, instructions(prompt), instructions(message)].join('\n'))) {
    declaration = resolveBoundXhsDeclaration(resolveWorkflowDeclaration(template), { message, variables });
    const actions = declarationDirectives(instructions(text));
    if (declaration && actions.length) {
      // Rewrite the template's own declaration commands to this run's value before substituting
      // variables, which may contain captions or other literal data.
      let updated = text;
      for (const action of actions.toReversed()) {
        if (action.negated || (action.value === declaration && !action.alternative)) continue;
        updated = `${updated.slice(0, action.index)}${action.action}「${declaration}」${updated.slice(action.index + action.length)}`;
      }
      prompt = fillTemplate(updated, variables).prompt;
    }
    if (declaration) prompt += `\n\n本次内容声明：「${declaration}」。以此为准，覆盖工作流中其他声明要求。`;
  }
  return { prompt: message ? `${prompt}\n\n本次输入：\n${message}` : prompt, declaration };
}
