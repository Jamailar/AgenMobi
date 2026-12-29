import type { AgentApi, AgentAuth } from '../shared/agent-providers.mjs';

import type { CustomPlatform, PlatformId } from '../shared/platforms.mjs';

export type { PlatformId };
export type DeviceStatus = 'online' | 'offline' | 'unauthorized' | 'pending' | 'preparing' | 'unsupported';
export type ControlStatus = 'human' | 'ready' | 'ai' | 'group' | 'busy' | 'taking_over';
export type MirrorStatus = 'idle' | 'starting' | 'ready' | 'error';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'unknown' | 'cancelled';
export type JobKind = 'pictures' | 'videos' | 'install' | 'launch' | 'screenshot';
export type DeviceKey =
  | 'HOME' | 'BACK' | 'ENTER' | 'RECENTS' | 'DELETE' | 'FORWARD_DELETE'
  | 'SPACE' | 'TAB' | 'ARROW_UP' | 'ARROW_DOWN' | 'ARROW_LEFT' | 'ARROW_RIGHT'
  | 'MOVE_HOME' | 'MOVE_END' | 'PAGE_UP' | 'PAGE_DOWN'
  | 'VOLUME_UP' | 'VOLUME_DOWN'
  | 'SELECT_ALL' | 'COPY' | 'CUT' | 'UNDO' | 'REDO';

export interface Device {
  id: string;
  name: string;
  model: string;
  platform?: 'android' | 'ios';
  osVersion?: string;
  manufacturer?: string;
  androidVersion?: string;
  status: DeviceStatus;
  mirror: MirrorStatus;
  control: ControlStatus;
  rotation: number | null;
  connection?: 'usb' | 'wifi' | 'other' | null;
  address?: string | null;
  registered?: boolean;
  canReconnect?: boolean;
  error?: string;
  note?: string;
  context?: string;
  contextUpdatedAt?: string | null;
  sims?: Sim[];
  /** Platforms whose Android app is installed, from the last 「从手机读取」. */
  installedPlatforms?: PlatformId[];
  scannedAt?: string | null;
  sms?: { connected: boolean; receiveSms?: boolean; sendSms?: boolean; keyRejected?: boolean;
    count: number; latestId: string | null } | null;
  simBalances?: Record<number, SimBalance>;
}

export interface SmsMessage {
  id: string;
  sender?: string;
  body: string;
  code: string | null;
  slot: number | null;
  receivedAt: number;
}

export interface SimBalance {
  amountFen?: number;
  receivedAt?: number;
  balanceType?: 'remaining' | 'account';
  status?: 'sending' | 'waiting' | 'no_reply' | 'failed';
  error?: string;
  destination?: string;
  command?: string;
}

export interface Sim { slot: number; carrier: string; number: string; note: string }

/** A signed-in platform account. Posting happens per account; deviceId says which phone holds it. */
export interface Account {
  id: string;
  platform: PlatformId;
  handle: string;
  name: string;
  deviceId: string | null;
  simSlot: number | null;
  note: string;
  context?: string;
  source: 'manual' | 'detected';
  createdAt: string;
  updatedAt?: string | null;
}

export interface Group { id: string; name: string; deviceIds: string[] }

export interface JobItem { label: string; status: JobStatus; error?: string }
export interface JobTarget { deviceId: string; status: JobStatus; error?: string; items?: JobItem[] }
export interface Job { id: string; kind: JobKind; packageName?: string; createdAt: string; retryable: boolean; targets: JobTarget[] }

export type PublishTaskStatus = 'running' | 'published' | 'blocked' | 'unknown' | 'cancelled' | 'failed';
export interface PublishTask {
  taskId: string;
  deviceId: string;
  platform: string;
  account: string;
  status: PublishTaskStatus;
  createdAt: string;
  message?: string;
}

export interface AgentModel { id: string; name: string }
export interface AgentProvider {
  id: string;
  presetId: string;
  name: string;
  api: AgentApi;
  baseUrl: string;
  modelsUrl: string;
  auth: AgentAuth;
  credential: 'saved' | 'environment' | 'missing' | 'none';
  models: AgentModel[];
}
export interface AgentState {
  providers: AgentProvider[];
  route: { providerId: string; modelId: string } | null;
  ready: boolean;
  tasks: PublishTask[];
}

export type DeviceAgentStatus = 'queued' | 'running' | 'succeeded' | 'blocked' | 'failed' | 'cancelled' | 'unknown';
export interface DeviceAgentRun {
  id: string;
  deviceId: string;
  prompt: string;
  source: 'chat' | 'schedule' | 'batch' | 'external';
  status: DeviceAgentStatus;
  message?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  templateId?: string;
  scheduleId?: string;
  approval?: AgentApproval;
  attachments?: { files: { name: string; kind: string; size: number; path: string }[]; urls: string[] };
  plan?: AgentPlan;
  steps?: { at: string; tool: string; detail: string; error?: string }[];
  confirmation?: { id: string; summary: string; kind?: 'plan' | 'question' | 'action'; durable?: boolean; revision?: number;
    fields?: { name: string; label: string; required: boolean }[]; actions?: { id: string; label: string }[] };
  answers?: { question: string; answer: string | Record<string, string>; at?: string }[];
  checkpoint?: { page: string; next: string; resumable: boolean };
  result?: { operation: string; effect: string; status: DeviceAgentStatus; published: boolean | null; accountId?: string; account: string;
    stage: string; content?: { account: string; title: string; body: string }; declaration?: string; requestedDeclaration?: string;
    verifiedDeclaration?: string; page?: string; next?: string; confirmationId?: string };
}
export type AgentApproval = 'auto' | 'before_phone';
export interface AgentPlan {
  action: string;
  account?: string;
  title?: string;
  body?: string;
  declaration?: string;
  tags?: string[];
  media?: string[];
  notes?: string;
  submittedAt: string;
  approved?: boolean;
}
export interface WorkflowStep { title: string; detail?: string }
export interface AgentPromptTemplate {
  id: string;
  name: string;
  /** Standing instructions. */
  prompt: string;
  /** Ordered steps, drawn as a flow chart. */
  steps: WorkflowStep[];
  /** Where outside triggers run when they name no device or account. */
  deviceIds: string[];
  /** Outside callers may approve plans and confirmations. */
  externalApproval: boolean;
  description: string;
  pinned: boolean;
  approval: AgentApproval;
  variables: string[];
  createdAt?: string;
  updatedAt?: string;
  lastUsedAt?: string;
  useCount: number;
  builtIn?: boolean;
}
export interface AgentSchedule {
  id: string;
  deviceId: string;
  templateId: string;
  frequency: 'daily' | 'weekly';
  time: string;
  weekdays?: number[];
  variables?: Record<string, string>;
  enabled: boolean;
  nextRunAt?: string;
  lastRunAt?: string;
  lastStatus?: DeviceAgentStatus;
  lastMessage?: string;
}
export interface DeviceAgentState {
  runs: DeviceAgentRun[];
  templates: AgentPromptTemplate[];
  schedules: AgentSchedule[];
}

export type QrPairStatus = 'waiting' | 'pairing' | 'connecting' | 'connected' | 'paired' | 'error';
export interface QrPairState { id: string; image?: string; status: QrPairStatus; message: string }

export interface GroupSession { groupId: string; leaderId: string; memberIds: string[]; excluded: Record<string, string> }

export interface AirplayDevice {
  id: string;
  name: string;
  note?: string;
  context?: string;
  contextUpdatedAt?: string | null;
  controllerId?: string;
  status: 'idle' | 'waiting' | 'online' | 'error';
  password?: string;
  fresh: boolean;
  paired: boolean;
  verified: boolean;
  verificationReady: boolean;
  pointerReady?: boolean;
  pointerBusy?: boolean;
  pointerDragReady?: boolean;
  systemActionsReady?: boolean;
  error?: string;
}

export interface AirplayController {
  id: string;
  boardId?: string;
  transport?: 'macBluetooth' | 'c3';
  peerId?: string;
  label: string;
  path?: string;
  cardId?: string;
}

export interface AppState {
  host?: string;
  urls?: string[];
  fingerprint?: string;
  webEnabled?: boolean;
  webUnavailable?: boolean;
  platform?: string;
  devices: Device[];
  airplayDevices: AirplayDevice[];
  airplayControllers: AirplayController[];
  airplayMacBluetooth?: { state: 'starting' | 'ready' | 'unavailable' | 'permissionRequired'; detail?: string };
  groups: Group[];
  accounts: Account[];
  customPlatforms: CustomPlatform[];
  group: GroupSession | null;
  focusedId: string | null;
  jobs: Job[];
  agent: AgentState;
  deviceAgent: DeviceAgentState;
  mcp: { command: string; args: string[]; env: Record<string, string> };
  workflowApi?: WorkflowApiState;
  qrPair: QrPairState | null;
  adbPath?: string | null;
  version?: string;
  adbError?: string;
  ios?: IosStatus | null;
}

export interface WorkflowApiState {
  enabled: boolean;
  running: boolean;
  url: string | null;
  hasToken: boolean;
  tokenHint: string | null;
  error: string | null;
}

export interface IosStatus {
  state: 'checking' | 'ready' | 'unavailable' | 'error';
  error?: string;
  code?: string;
  version?: string;
  python?: string;
}

export interface VideoEvent { deviceId: string; generation: number; port: MessagePort }

export interface LaunchableApp { packageName: string; name?: string; userApp: boolean; devices: number }

export interface AgenMobiApi {
  web?: {
    ping(): Promise<void>;
    transfer(kind: Exclude<JobKind, 'launch'>, ids: string[]): Promise<boolean>;
    logout(): Promise<void>;
    issueCode(): Promise<string>;
    download(id: string, name: string): Promise<void>;
  };
  invoke<T = unknown>(name: string, payload?: unknown): Promise<T>;
  onState(fn: (state: AppState) => void): () => void;
}

declare global { interface Window { agenmobi: AgenMobiApi } }

export type Page = 'devices' | 'media' | 'accounts' | 'ai' | 'settings';
export type AiTab = 'templates' | 'schedules' | 'activity';
export type SettingsTab = 'general' | 'remote' | 'mcp' | 'model' | 'history';
