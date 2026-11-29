import { extname } from 'node:path';
import { fault } from '../shared/contracts.mjs';
import { workflowText } from '../shared/agent-template.mjs';
import { xhsInstructionText } from './xhs-declaration.mjs';
import { xhsVideoPreset } from './xhs-video-preset.mjs';

const xhs = /小红书|xiaohongshu|rednote|\bxhs\b/iu;
const video = /视频|短片|动画|\.mp4\b|\bvideo\b/iu;
const videoTypes = new Set(['.mp4', '.mov', '.m4v', '.webm', '.avi', '.mkv']);
const publishCommands = [
  /(?:实际|正式|完成|直接|授权|立即|确认并|点击|点下|点击一次|仅点一次|然后|随后|最后|再|并|核对后)\s*[「“"]?发布(?![」”"]?\s*(?:页|界面|设置|之前|前))/u,
  /发布(?:到|一[条篇个]|小红书|视频|笔记|帖子|草稿|这[条篇个]|所附|附件|当前|现有)|发小红书|发(?:一条|一篇|这个|这条|所附的?)视频/u,
  /^\s*(?:\d+\.\s*)?发布\s*$/u,
  /\b(?:publish|post)\s+(?:(?:a|the|this)\s+)?(?:video|draft)|\b(?:click|tap)\s+publish\b/iu,
];
const prepare = /(?:停(?:下|留)?在|停止在|做到)\s*(?:点击)?[「“"]?发布[」”"]?(?:之前|前)|在(?:点击)?[「“"]?发布[」”"]?(?:之前|前)\s*(?:停下|停止)|(?:先|只|仅)\s*(?:准备|编辑|制作).{0,18}(?:视频|短片|笔记|草稿)|(?:准备|编辑|新建|创建).{0,12}(?:视频|短片)|(?:保存|停留在|留在)\s*草稿|\b(?:prepare|edit)\s+(?:(?:a|the|this|xiaohongshu|rednote)\s+){0,2}(?:video|draft)|\bstop\s+before\s+publishing\b/iu;
const onlyDraft = /(?:只|仅)\s*(?:发布|发).{0,20}草稿|(?:发布|发)\s*(?:手机里的|手机上|当前|现有|已有|已备|已经?准备好|刚才准备好的).{0,12}草稿/u;
const materialRequired = /(?:使用|用|上传|传入|导入|选择|添加|附上).{0,18}(?:附件|素材|视频)|所附|附件里的/u;
const uploadMaterial = /(?:上传|传入|导入|添加|附上).{0,12}(?:附件|素材|视频)/u;

const intent = value => xhsInstructionText(value).normalize('NFKC');

function withoutNegatedPublish(text) {
  return text.replace(/(?:不要|无需|暂不|不|别|勿|禁止)\s*(?:(?:实际|正式|公开|再|重复|点击|点)\s*)*[「“"]?发布[^，,。！？；;\n]*/gu, ' ')
    .replace(/\b(?:do not|don't|never)\s+(?:(?:click|tap|actually)\s+)?(?:publish|post)[^,.;!?\n]*/giu, ' ');
}

function wantsPublish(text) {
  return text.split(/[\n。！？；]/u).some(clause => publishCommands.some(command => command.test(clause)));
}

const attachMP4 = '请附上本次要使用的一个 MP4 视频，提供目标账号、标题和正文。准备完成后请在手机核对。';
const prepareMP4 = '这个工作流无法核对新视频与发布页里的素材绑定。请先用本次 MP4 运行小红书的视频准备操作，核对后在手机手动发布。';
const reviewDraft = '请在手机核对登录账号、已备草稿及其中的视频，再手动发布。';

/** Decide the operation before allowing a model to see any of the raw phone tools. */
export function resolveXhsVideoRoute({ templateId, workflowTemplate, prompt, message, files = [], urls = [], videoTask, xiaohongshu }) {
  const filesAreVideo = files.filter(path => videoTypes.has(extname(path).toLowerCase()));
  const mp4 = filesAreVideo.find(path => extname(path).toLowerCase() === '.mp4');
  const typed = templateId === xhsVideoPreset.id || Boolean(videoTask);
  const standing = workflowTemplate ? intent([workflowTemplate.name, workflowText(workflowTemplate)].join('\n')) : '';
  const current = intent(workflowTemplate ? message : prompt);
  const text = `${standing}\n${current}`;
  const hasVideo = filesAreVideo.length || video.test(text);
  const currentActions = withoutNegatedPublish(current);
  const explicitDraft = onlyDraft.test(currentActions);
  const isXhs = xiaohongshu || xhs.test(text);
  const currentPublish = explicitDraft || wantsPublish(currentActions);
  const currentPrepare = prepare.test(current);
  const standingPublish = wantsPublish(withoutNegatedPublish(standing));
  const prepareOnly = currentPrepare || (!currentPublish && !standingPublish && prepare.test(standing));

  if (!typed && (!isXhs || !(hasVideo || explicitDraft))) {
    if (isXhs && !files.length && !urls.length && (uploadMaterial.test(text) || (materialRequired.test(text) && (currentPublish || standingPublish)))) {
      throw fault('INVALID_ARGUMENT', '缺少本次发布要使用的素材。请添加工作流要求的附件或素材链接，再重新运行。');
    }
    return undefined;
  }
  if (!typed && explicitDraft && !filesAreVideo.length) throw fault('INVALID_ARGUMENT', reviewDraft);
  // An attachment used for reading does not give this run a video preparation or publishing action.
  if (!typed && !prepareOnly && !currentPublish && !standingPublish && !uploadMaterial.test(text)) return undefined;
  if (!mp4 || filesAreVideo.length !== 1) {
    const note = filesAreVideo.length > 1 ? '本次有多个视频，无法确定要用哪一个。' : '';
    throw fault('INVALID_ARGUMENT', note + attachMP4);
  }
  if (!typed && (!prepareOnly || currentPublish)) throw fault('INVALID_ARGUMENT', prepareMP4);
  return { file: mp4 };
}

/** Accept structured fields and simple labelled lines in a direct preparation request. */
export function xhsVideoRouteVariables(variables = {}, message, account) {
  const result = { ...variables };
  const fields = new Map([['标题', '标题'], ['正文', '正文'], ['账号', '账号'], ['目标账号', '账号'], ['小红书账号', '账号'], ['文案', '正文']]);
  for (const line of String(message ?? '').split('\n')) {
    const match = /^\s*(目标账号|小红书账号|账号|标题|正文|文案)\s*[：:]\s*(\S.*?)\s*$/u.exec(line);
    if (match) result[fields.get(match[1])] ??= match[2].replace(/^[「『“"](.+)[」』”"]$/u, '$1');
  }
  result.账号 ??= result.account ?? account;
  result.标题 ??= result.title;
  result.正文 ??= result.body;
  return result;
}
