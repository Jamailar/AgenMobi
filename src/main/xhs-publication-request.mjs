import { createHash } from 'node:crypto';
import { workflowText } from '../shared/agent-template.mjs';
import { fault } from '../shared/contracts.mjs';
import { validateXhsPublication, videoTaskFields } from './video-task.mjs';
import { resolveWorkflowDeclaration, resolveXhsDeclaration } from './xhs-declaration.mjs';
import { resolveVideoTask } from './workflow-targets.mjs';

const MAX_PUBLICATION_BYTES = 200 * 1024 * 1024;

/** Compile the saved workflow policy before staging any attachments or contacting the device. */
export function prepareXhsPublication({ request, template, accounts, operation = 'xhs_publish_video' }) {
  const { deviceIds, accountIds, attachments, publicationId, xhsAccountId } = request;
  const images = operation === 'xhs_publish_images';
  if (template?.approval === 'before_phone') {
    throw fault('CONTROL_DENIED', '工作流要求先在 AgenMobi 批准计划，不能直接用于 A2A 自动发布。');
  }
  const fixed = template ? resolveWorkflowDeclaration(template) : undefined;
  if (/(?:可见范围|仅自己可见|仅本人可见|仅好友可见|仅粉丝可见|私密(?:发布|笔记)|定时发布|预约发布|(?:保存|存入|暂存|仅存|只存)[^。；;\n]{0,10}草稿)/u.test(workflowText(template))) {
    throw fault('INVALID_ARGUMENT', '该工作流要求设置可见范围、定时发布或保存草稿，当前发布预设无法核对这些要求。');
  }
  const variables = videoTaskFields(request.variables);
  const target = resolveVideoTask({ deviceIds, accountIds, variables }, accounts);
  // The dispatch's own declaration overrides the workflow's; neither is required.
  const requiredDeclaration = resolveXhsDeclaration({ variables }) ?? fixed;
  const publication = { operation, ...(template ? { workflowId: template.id } : {}), requiredDeclaration, publicationId, xhsAccountId, mediaKey: 'pending' };
  validateXhsPublication(publication, variables);
  const media = (attachments ?? []).map(attachment => Buffer.from(attachment.base64 ?? '', 'base64'));
  const total = media.reduce((sum, item) => sum + item.length, 0);
  if (!media.every(item => item.length) || total > MAX_PUBLICATION_BYTES || (images
    ? media.length < 1 || media.length > 9 || attachments.some(item => !/\.(?:png|jpe?g|webp)$/iu.test(item.name))
    : media.length !== 1 || !/\.mp4$/iu.test(attachments[0].name))) {
    throw fault('INVALID_ARGUMENT', images ? '图文发布需要按原顺序提供 1–9 张 PNG、JPG 或 WebP，合计最多 200 MB。'
      : '自动发布须提供本次唯一的 MP4 原文件，大小不超过 200 MB。');
  }
  const hashes = media.map(item => createHash('sha256').update(item).digest('hex'));
  if (images && new Set(hashes).size !== hashes.length) throw fault('INVALID_ARGUMENT', '图文素材中有重复图片，无法唯一核对选片顺序。');
  const identity = images ? ['pictures', xhsAccountId?.toLowerCase(), hashes.toSorted()] : [xhsAccountId?.toLowerCase(), hashes[0]];
  publication.mediaKey = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  if (images) publication.imageCount = media.length;
  return { publication, variables, target };
}
