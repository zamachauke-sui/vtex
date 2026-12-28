export type ConnectionPhase =
  | 'disconnected'
  | 'waiting_for_qr'
  | 'qr_generated'
  | 'waiting_for_pairing_code'
  | 'pairing_code_generated'
  | 'connecting'
  | 'connected'
  | 'reconnecting';

export type PermissionLevel = 'owner' | 'admin' | 'member';

export type CommandCategory = 'general' | 'moderation' | 'utility' | 'music' | 'casino';

export interface BotAccount {
  id: string;
  phone: string;
  name: string;
}

export interface BotConnectionState {
  status: ConnectionPhase;
  qrCodeDataUrl: string | null;
  qrUpdatedAt: number | null;
  pairingCode: string | null;
  pairingPhone: string | null;
  pairingUpdatedAt: number | null;
  account: BotAccount | null;
  lastError: string | null;
  reconnectAttempts: number;
  nextRetryAt: number | null;
  retryDelaySeconds: number;
  botEnabled: boolean;
  hasSavedSession: boolean;
  uptimeStartedAt: number | null;
  connectedAt: number | null;
  lastRestartAt: number | null;
}

export interface GroupSettings {
  groupId: string;
  name: string;
  description: string;
  memberCount: number;
  adminCount: number;
  botIsAdmin: boolean;
  welcomeEnabled: boolean;
  welcomeMessage: string;
  goodbyeEnabled: boolean;
  goodbyeMessage: string;
  antispamEnabled: boolean;
  antilinkEnabled: boolean;
  muted: boolean;
  rules: string;
  messagesCount: number;
  commandsCount: number;
  lastActiveAt: number;
  updatedAt: number;
}

export interface WarningRecord {
  id: number;
  groupId: string;
  groupName: string;
  userId: string;
  userPhone: string;
  userName: string;
  reason: string;
  issuedBy: string;
  createdAt: number;
}

export interface WarningSummary {
  groupId: string;
  groupName: string;
  userId: string;
  userPhone: string;
  userName: string;
  count: number;
  lastReason: string;
  lastAt: number;
}

export interface ReportRecord {
  id: number;
  groupId: string;
  groupName: string;
  reportedUserId: string;
  reportedBy: string;
  reason: string;
  status: 'open' | 'resolved' | 'dismissed';
  createdAt: number;
}

export type LogLevel = 'info' | 'success' | 'warn' | 'error' | 'command';

export interface ActivityLog {
  id: number;
  level: LogLevel;
  category: string;
  groupId: string | null;
  groupName: string | null;
  actor: string | null;
  message: string;
  createdAt: number;
}

export interface CommandDefinition {
  name: string;
  aliases?: string[];
  category: CommandCategory;
  usage: string;
  description: string;
  permission: PermissionLevel;
  requiresBotAdmin?: boolean;
  usageCount: number;
}

export interface MusicTrack {
  id: string;
  title: string;
  artist: string;
  durationSec: number;
  source: 'audius' | 'archive' | 'local';
  streamUrl: string;
  localFile?: string;
  artworkUrl?: string;
  licenseNote: string;
  requestedBy: string;
  groupId: string;
  addedAt: number;
  sizeBytes?: number;
}

export interface MusicQueueState {
  groupId: string;
  groupName: string;
  nowPlaying: MusicTrack | null;
  status: 'idle' | 'playing' | 'paused';
  queue: MusicTrack[];
}

export interface LocalAudioAsset {
  filename: string;
  title: string;
  artist: string;
  sizeBytes: number;
  uploadedAt: number;
}

export interface GlobalBotSettings {
  botName: string;
  ownerName: string;
  ownerNumber: string;
  prefix: string;
  maxWarnings: number;
  spamLimitPerWindow: number;
  spamWindowSeconds: number;
  commandCooldownMs: number;
  maxAudioSizeMb: number;
  autoStart: boolean;
  autoReconnect: boolean;
  allowMembersMusic: boolean;
  defaultWelcomeMessage: string;
  defaultGoodbyeMessage: string;
  defaultRules: string;
}

export interface DailyActivityPoint {
  date: string;
  messages: number;
  commands: number;
  warnings: number;
}

export interface DashboardSnapshot {
  connection: BotConnectionState;
  settings: GlobalBotSettings;
  groups: GroupSettings[];
  warnings: WarningSummary[];
  warningLogs: WarningRecord[];
  reports: ReportRecord[];
  logs: ActivityLog[];
  commands: CommandDefinition[];
  musicQueues: MusicQueueState[];
  localTracks: LocalAudioAsset[];
  stats: {
    totalGroups: number;
    totalMembers: number;
    totalMessages: number;
    totalCommands: number;
    activeWarnings: number;
    openReports: number;
    dailyActivity: DailyActivityPoint[];
    topCommands: Array<{ name: string; category: CommandCategory; count: number }>;
    memoryRssMb: number;
    nodeVersion: string;
    platform: string;
    serverStartedAt: number;
  };
}

export interface AuthStatusResponse {
  authenticated: boolean;
  needsSetup: boolean;
  envPasscodeConfigured: boolean;
}

export interface BotTestEvent {
  kind: 'text' | 'delete' | 'poll' | 'audio' | 'moderation' | 'system';
  text: string;
  meta?: string;
}

export interface BotTestResponse {
  ok: boolean;
  handled: boolean;
  role: PermissionLevel;
  events: BotTestEvent[];
  latencyMs: number;
}
