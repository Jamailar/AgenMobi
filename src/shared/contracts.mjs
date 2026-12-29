import { z } from 'zod';
import { platformIds } from './platforms.mjs';

export function fault(code, message) {
  return Object.assign(new Error(message), { code });
}

export const id = z.string().min(1).max(100);
export const ids = z.array(id).max(64);
export const localeSchema = z.enum(['en', 'zh-CN']);
export const customPlatformId = z.string().regex(/^custom-[a-z0-9-]+$/).max(64);
export const accountPlatformId = z.union([z.enum(platformIds), customPlatformId]);
/** Keys an MCP agent may press. DELETE is Backspace (KEYCODE_DEL). */
export const key = z.enum(['HOME', 'BACK', 'ENTER', 'RECENTS', 'DELETE']);
export const deviceKey = z.enum([
  'HOME', 'BACK', 'ENTER', 'RECENTS', 'DELETE', 'FORWARD_DELETE',
  'SPACE', 'TAB', 'ARROW_UP', 'ARROW_DOWN', 'ARROW_LEFT', 'ARROW_RIGHT',
  'MOVE_HOME', 'MOVE_END', 'PAGE_UP', 'PAGE_DOWN',
  'VOLUME_UP', 'VOLUME_DOWN',
  'SELECT_ALL', 'COPY', 'CUT', 'UNDO', 'REDO',
]);
export const text = z.string().min(1).max(4096);
export const pixel = z.number().int().min(0).max(16384);
/** An Android package name or an iOS bundle identifier (which may contain hyphens). */
export const packageName = z.string().max(200).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+$/);
export const device = { deviceId: id };
const deviceRef = { deviceId: id.describe('list_devices 返回的 deviceId。它绑定到这台手机的硬件身份，断线、换 IP、USB 与无线切换后保持不变。') };
const snapshotRef = id.describe('同一设备最近一次 get_screen 返回的 snapshotId，只能使用一次。');
const coordinate = name => pixel.describe(`${name}，单位为 get_screen 返回图片的像素，原点在左上角。`);
const screen = { ...deviceRef, snapshotId: snapshotRef };
/** Default screenshot bound: most vision models downscale larger images, which would skew the coordinates they read. */
export const screenshotDefaults = { maxSize: 1568, maxPixels: 1_150_000 };

// Files refer to the local desktop only. HTTP tools use opaque upload IDs.
const absolutePath = z.string().max(4096).regex(/^(?:\/|[a-z]:[\\/])[^\0\r\n]+$/i);
const imagePaths = z.array(absolutePath).min(1).max(64)
  .refine(files => JSON.stringify(files).length <= 60_000);

export const deviceContextFields = {
  note: z.string().trim().max(200).optional().describe('一句话设备定位/分工简介。'),
  context: z.string().max(32_000).optional().describe('自由格式的设备详细上下文（支持 Markdown）。'),
};

export const accountSaveFields = {
  platform: accountPlatformId.optional().describe('平台 ID（新建必填，如 xiaohongshu、douyin、wechat、x、youtube、other 等）。'),
  handle: z.string().trim().min(1).max(120).optional().describe('账号 ID、手机号或邮箱（新建必填）。'),
  name: z.string().trim().max(60).optional().describe('昵称。'),
  deviceId: id.nullable().optional().describe('绑定的设备 deviceId，传 null 表示暂不绑定/解绑。'),
  simSlot: z.number().int().min(1).max(4).nullable().optional().describe('注册卡槽 1-4，传 null 清除。'),
  note: z.string().trim().max(200).optional().describe('一句话简介或分工摘要（显示在列表中）。'),
  context: z.string().max(32_000).optional().describe('自由格式的运营规划、内容方向、发布规范与要求（支持 Markdown）。传空字符串清空。'),
};

export const tools = {
  list_devices: {
    description: '目标级任务先读 agenmobi://agent-card（同机默认 http://127.0.0.1:47380/.well-known/agent-card.json，实际地址以卡为准），匹配已声明 skill 后直接 A2A SendMessage；其次 run_workflow，需要精细操作时才直接控制。列出已登记的安卓手机和 iPhone：deviceId、platform（android 或 ios）、名称、型号、系统版本、连接方式、方向、设备简介 note、是否有详细说明 hasContext、挂载账号摘要 accounts，以及占用/排队状态（aiAvailable、unavailableReason、queuedWaiters）。',
    params: z.object({}).strict(), read: true,
  },
  list_accounts: {
    description: '列出登记的平台账号及其所在设备、分工简介 note、是否有详细运营规划 hasContext。支持按 platform、deviceId 或关键词 query（匹配账号、昵称、简介、运营文档和设备名）筛选；需要一次带出完整 context 时可传 includeContext: true。',
    params: z.object({
      platform: accountPlatformId.optional(),
      deviceId: id.optional(),
      query: z.string().trim().max(200).optional(),
      includeContext: z.boolean().optional(),
    }).strict(), read: true,
  },
  get_device_context: {
    description: '读取指定手机的完整上下文档案：设备用途简介 note、自由格式详细说明 context（支持 Markdown）、SIM 卡，以及这台手机上全部绑定账号及其完整运营规划与规范。',
    params: z.object(deviceRef).strict(), read: true,
  },
  update_device_context: {
    description: '编辑指定手机的上下文档案（局部更新：只覆盖传入的 note 或 context，支持自由格式 Markdown 记录设备定位、环境要求、注意事项等；传空字符串清空）。',
    params: z.object({ ...deviceRef, ...deviceContextFields }).strict()
      .refine(value => value.note !== undefined || value.context !== undefined, '请至少提供 note 或 context'),
  },
  get_account: {
    description: '读取单个账号的完整档案，包含所在设备、SIM 卡、简介 note 以及完整的自由格式运营规划/内容方向/规范文档 context。',
    params: z.object({ accountId: id }).strict(), read: true,
  },
  save_account: {
    description: '新增或编辑平台账号及其运营规划、内容方向与规范文档。传入 accountId 为局部更新（只修改传入字段）；省略 accountId 为新建账号（需 platform 和 handle）。',
    params: z.object({
      accountId: id.optional().describe('传入则更新已有账号；省略则新建账号。'),
      ...accountSaveFields,
    }).strict().refine(value => Boolean(value.accountId) || (Boolean(value.platform) && Boolean(value.handle)), '新建账号时必须提供 platform 和 handle'),
  },
  delete_account: {
    description: '删除 AgenMobi 里的一条账号记录（不影响手机上已登录的 App）。',
    params: z.object({ accountId: id }).strict(), destructive: true,
  },
  acquire_device: {
    description: '排队获取并独占指定手机的 MCP 控制权（多 Agent 协同防止冲突）。若设备正被其他 AI 或任务占用，会按先来先服务排队等待，直到获得控制权或超时；被人工接管时立即返回 CONTROL_DENIED。用完后调用 release_device 立即释放。',
    params: z.object({
      ...deviceRef,
      timeoutMs: z.number().int().min(1000).max(25_000).default(20_000)
        .describe('排队等待的最长毫秒数，默认 20000（最大 25000）。'),
    }).strict(),
  },
  release_device: {
    description: '立即释放当前 MCP 会话对指定手机的独占控制权，让排队中的下一个 Agent 接手。',
    params: z.object(deviceRef).strict(),
  },
  get_screen: {
    description: '获取指定设备当前画面的 PNG 截图和单次使用的 snapshotId。返回的 width/height 就是 tap、swipe、long_press 的坐标空间。'
      + `默认把长边缩到 ${screenshotDefaults.maxSize} 像素以内且总像素不超过 ${screenshotDefaults.maxPixels}，以免模型再次缩放导致坐标偏差；`
      + 'screenWidth/screenHeight 是手机原始分辨率。首次调用会让当前 MCP 会话占用该设备。',
    params: z.object({
      ...deviceRef,
      maxSize: z.number().int().min(256).max(4096).optional()
        .describe('截图长边上限（像素）。指定后只按此值缩放；不指定时使用默认上限。'),
    }).strict(), read: true,
  },
  tap: {
    description: '在截图像素坐标 (x, y) 点击一次。坐标必须在 0 ≤ x < width、0 ≤ y < height 内。成功后 snapshotId 失效，需重新 get_screen 确认结果。',
    params: z.object({ ...screen, x: coordinate('横坐标'), y: coordinate('纵坐标') }).strict(),
  },
  long_press: {
    description: '在截图像素坐标 (x, y) 长按，默认 800 毫秒。用于弹出菜单、拖动前选中等。成功后 snapshotId 失效。',
    params: z.object({ ...screen, x: coordinate('横坐标'), y: coordinate('纵坐标'),
      durationMs: z.number().int().min(300).max(3000).default(800).describe('按住时长，毫秒。') }).strict(),
  },
  swipe: {
    description: '在截图像素坐标中从 (fromX, fromY) 滑动到 (toX, toY)。向上滑动内容向下滚动。成功后 snapshotId 失效。',
    params: z.object({
      ...screen, fromX: coordinate('起点横坐标'), fromY: coordinate('起点纵坐标'),
      toX: coordinate('终点横坐标'), toY: coordinate('终点纵坐标'),
      durationMs: z.number().int().min(80).max(3000).default(300).describe('滑动时长，毫秒。越短越像快速甩动。'),
    }).strict(),
  },
  type_text: {
    description: '把文本粘贴到手机当前聚焦的输入框，不会自动回车。先 tap 输入框使其获得焦点。snapshotId 可省略：省略时只要求本会话已通过 get_screen 占用该设备。',
    params: z.object({ ...deviceRef, snapshotId: snapshotRef.optional(), text }).strict(),
  },
  press_key: {
    description: '按下系统按键：HOME 主页、BACK 返回、ENTER 回车、RECENTS 最近任务、DELETE 删除光标前一个字符。iPhone 没有返回键，BACK 会从屏幕左缘向右滑动，RECENTS 会连按两次主屏幕。snapshotId 可省略，规则同 type_text。',
    params: z.object({ ...deviceRef, snapshotId: snapshotRef.optional(), key }).strict(),
  },
  launch_app: {
    description: '按 Android 包名或 iPhone 的 Bundle ID（如 com.apple.mobilesafari）启动指定设备的应用，并让当前会话占用该设备。包名可用 list_apps 查询。之后需 get_screen 查看画面。',
    params: z.object({ ...deviceRef, packageName }).strict(),
  },
  list_apps: {
    description: '列出指定设备上可从桌面启动的应用包名（iPhone 上是 Bundle ID），userApp 为 true 表示用户安装的应用。需要设备可用；此工具不占用设备。',
    params: z.object(deviceRef).strict(), read: true,
  },
  get_ui_tree: {
    description: '在 get_screen 后读取 Android 当前应用、活动页和控件树。坐标与截图对齐，不消费 snapshotId。',
    params: z.object(screen).strict(), read: true,
  },
  send_media: {
    description: '把桌面主机上的一条 MP4，或按顺序排列的 JPEG、PNG、WebP 图片导入 Android 独立相册。files 为本机绝对路径。返回 jobId。用 get_job 确认已入库，再打开发布页选择对应相册。',
    params: z.object({ ...deviceRef, files: imagePaths.max(32) }).strict(),
  },
  send_images: {
    description: '把本机图片按传入顺序送到指定设备的相册。返回 jobId；用 get_job 确认相册索引完成后再打开图片选择器。',
    params: z.object({ ...device, files: imagePaths }).strict(),
  },
  get_job: {
    description: '查询本次传图或传视频的状态、相册、文件名和媒体 URI。succeeded 表示已入库。unknown 请先核对，避免重复发送。',
    params: z.object({ ...device, jobId: id }).strict(), read: true,
  },
  retry_job: {
    description: '补做媒体传输中明确失败且可重试的条目。已成功或结果未知的条目不会重复发送。',
    params: z.object({ ...device, jobId: id }).strict(),
  },
};

export const internalPhoneTools = {
  send_media: { params: z.object({ ...device, files: imagePaths.length(1), transferKey: z.uuid() }).strict() },
  send_image_set: { params: z.object({ ...device, files: imagePaths.max(9), transferKey: z.uuid() }).strict() },
};

const profileText = z.string().trim().normalize();
const androidPackageName = z.string().max(200).regex(/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/);

export const publishFields = {
  ...device,
  requestId: z.uuid(),
  platform: profileText.min(1).max(40),
  account: profileText.min(1).max(120),
  packageName: androidPackageName,
  content: z.string().max(12_000),
  instructions: z.string().trim().min(1).max(4_000),
};

export const publishTools = {
  submit_publish_task: {
    description: '把已获用户授权的单条发布任务交给 AgenMobi 内置 Agent。指定可供 AI 操作的 Android 设备、平台、登录账号、Android 包名、文案、发布要求及可选的本机图片绝对路径。调用立即返回 taskId；网络重试时复用同一个 requestId，避免重复发布。',
    params: z.object({ ...publishFields, files: imagePaths.optional() }).strict(),
  },
  get_publish_task: {
    description: '查询内置 Agent 发布任务的状态。unknown 需要在手机上核对，请勿重新提交同一内容。',
    params: z.object({ taskId: z.uuid() }).strict(), read: true,
  },
  cancel_publish_task: {
    description: '停止内置 Agent 继续操作手机。已点过发布的任务可能需要在手机上核对结果。',
    params: z.object({ taskId: z.uuid() }).strict(),
  },
};

/** Input for triggering a saved workflow from outside (MCP or the local HTTP API). */
export const workflowRunFields = {
  workflow: z.string().trim().min(1).max(100).describe('工作流的 id 或名称，用 list_workflows 查看。'),
  deviceIds: z.array(id).min(1).max(20).optional()
    .describe('要执行的手机，list_devices 返回的 deviceId。多台时各自独立执行，最多 2 台同时进行，其余排队。不填时用 accountIds 所在的手机，再不填用工作流的默认设备。'),
  accountIds: z.array(id).min(1).max(20).optional()
    .describe('按账号定向：list_accounts 返回的 accountId。会在账号所在的手机上执行，并告诉 AI 使用这个账号。'),
  message: z.string().trim().max(4000).optional().describe('本次输入：要发布的文字、补充要求等。会附在工作流说明后交给手机上的 AI。'),
  variables: z.record(z.string().min(1).max(40), z.string().max(500)).optional().describe('工作流里 {{变量名}} 的取值。'),
  files: z.array(absolutePath).max(20).optional().describe('本机文件的绝对路径（图片、HTML、文本等），会复制给 AI 作为材料。'),
  urls: z.array(z.url({ protocol: /^https?$/ }).max(4000)).max(20).optional().describe('要 AI 阅读的网页链接。'),
  requestId: z.uuid().optional().describe('幂等键。网络重试时复用同一个值，不会重复执行。'),
  callbackUrl: z.url({ protocol: /^https?$/ }).max(2000).optional()
    .describe('选填。运行开始、需要回答问题、等待批准或结束时 POST JSON：{ event, run, eventId, seq, createdAt }。通知持久保存并在失败后重试；用 eventId 去重，seq 是同一运行内的顺序。'),
};

const runRef = { runId: z.uuid().describe('run_workflow 返回的 runId。') };
export const videoTaskDeclarationFields = {
  declaration: z.string().trim().min(1).max(100).optional().describe('可选。指定的小红书内容声明选项，指定后照此设置；不指定则不设置声明。'),
  contentSource: z.string().trim().min(1).max(100).optional().describe('可选。素材来源（例如“转载”“AI 生成”“自行拍摄”），据此选择对应声明；不指定则不设置声明。'),
  cover: z.string().trim().min(1).max(400).optional().describe('可选。封面要求（例如“第3帧”或画面描述），指定后才设置封面；不指定保留默认封面。'),
};
export const videoTaskAnswerFields = {
  topic: z.string().trim().min(1).max(4000).optional().describe('本次内容的主题或素材说明。'),
  title: z.string().trim().min(1).max(100).optional().describe('用户指定的标题。'),
  body: z.string().trim().min(1).max(4096).optional().describe('用户指定的正文。'),
  ...videoTaskDeclarationFields,
};
export const structuredVideoTaskAnswer = z.object(videoTaskAnswerFields).strict()
  .refine(value => Object.keys(value).length > 0, '请至少填写一个回答字段');
const workflowResponse = z.object({ ...runRef,
  interactionId: z.uuid().optional().describe('当前 confirmation.id，防止回答错误的问题。'),
  revision: z.number().int().positive().optional().describe('当前 confirmation.revision。'),
  replyId: z.uuid().optional().describe('本次回应的幂等键，网络重试复用同一值。'),
  approved: z.boolean().optional(),
  answer: z.union([z.string().trim().min(1).max(4000), structuredVideoTaskAnswer]).optional(),
}).strict().refine(value => value.approved !== undefined || value.answer !== undefined, '请提供 approved 或 answer')
  .refine(value => [value.interactionId, value.revision, value.replyId].every(item => item === undefined)
    || [value.interactionId, value.revision, value.replyId].every(item => item !== undefined), 'interactionId、revision、replyId 必须一起提供');

export const workflowTools = {
  list_workflows: {
    description: '目标级任务先读 agenmobi://agent-card（同机默认 http://127.0.0.1:47380/.well-known/agent-card.json，实际地址以卡为准），匹配已声明 skill 后直接 A2A SendMessage；A2A 不适用时再 run_workflow，需要精细操作时才直接控制。列出用户在 AgenMobi 里保存的工作流：id、名称、用途、说明、操作步骤、需要填写的变量、默认设备和确认策略。工作流是固定的操作规范，交给手机上的内置 AI 按步骤执行。',
    params: z.object({}).strict(), read: true,
  },
  run_workflow: {
    description: '定向运行一个工作流：指定工作流（id 或名称），以及在哪些手机（deviceIds）或哪些账号（accountIds）上执行，都不填时用工作流的默认设备。可附带本次输入的文字、变量、本机文件和链接。手机上的内置 AI 会先在 Mac 上处理材料，再按工作流步骤操作手机。调用立即返回每台手机的 runId，用 get_workflow_run 查询进度和结果。',
    params: z.object(workflowRunFields).strict(),
  },
  get_workflow_run: {
    description: '查询一次工作流运行的状态（queued、running、succeeded、blocked、failed、cancelled、unknown）、结果说明、执行计划和步骤记录。带 confirmation 时表示在等待：kind 为 question 是 AI 在提问，用 respond_workflow_run 回答；kind 为 plan 或其他是等待批准。unknown 需要在手机上核对，请勿重新运行同一内容。',
    params: z.object(runRef).strict(), read: true,
  },
  respond_workflow_run: {
    description: '回应正在等待的运行：从 get_workflow_run 的 confirmation 读取 id 和 revision，作为 interactionId、revision，并生成 replyId（重试复用）。AI 提问时传 answer 文本或 {topic,title,body,declaration,contentSource}；等待批准时传 approved（true 批准，false 拒绝）。只有工作流开启了「允许外部调用方批准」才能用 approved: true，否则请让用户在 AgenMobi 里批准。旧调用仍可只传 answer 或 approved。',
    params: workflowResponse,
  },
  resume_workflow_run: {
    description: '完成运行提示的手机操作（如解锁、切换账号、关闭弹窗）后，从已保存的检查点继续同一次运行。先 get_workflow_run 查看等待原因；问题用 respond_workflow_run 回答，计划须批准后继续。不要重新 run_workflow，以免重复执行。',
    params: z.object(runRef).strict(),
  },
  list_workflow_run_events: {
    description: '读取一次运行持久保存的事件和通知投递状态；afterSeq 可增量读取。callback 重试使用相同 eventId，接收端据此去重。',
    params: z.object({ ...runRef, afterSeq: z.number().int().min(0).optional() }).strict(), read: true,
  },
  list_workflow_runs: {
    description: '列出最近的工作流运行，可按工作流（id 或名称）或 deviceId 筛选，最新的在前。',
    params: z.object({ workflow: z.string().trim().min(1).max(100).optional(), deviceId: id.optional(),
      limit: z.number().int().min(1).max(50).optional() }).strict(), read: true,
  },
  cancel_workflow_run: {
    description: '停止一次工作流运行。已经操作过手机的运行可能需要在手机上核对结果。',
    params: z.object(runRef).strict(),
  },
};
