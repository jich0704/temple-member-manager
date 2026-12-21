import type { Member, SendSMSPayload, SendSMSResponse, Settings, SmsHistoryItem } from './types/member';
import type { LabelItem, LabelConfig, LabelConnection, LabelStatus } from './types/label';

export {};

export interface RosterSummary {
  count: number;
  source: 'mdb' | 'excel' | 'mixed' | 'other';
  names: string[];
}

export interface RestorePreview {
  current: RosterSummary;
  previous: (RosterSummary & { savedAt: string | null }) | null;
  token: string | null;
}

export interface MdbSyncConfig {
  filePath?: string;
  password?: string;
  keyword?: string;
  enabled?: boolean;
  pollIntervalSeconds?: number;
  updateScanIntervalSeconds?: number;
  hasPassword?: boolean;
}

export interface MdbSyncStatus {
  autoChanged?: boolean;
  canSend?: boolean;
  state: 'idle' | 'syncing' | 'error';
  message: string;
  syncedAt?: string;
  rowCount?: number;
  elapsedMs?: number;
  error?: string;
}

export interface UpdateCheckResult {
  state: 'none' | 'checking' | 'waiting' | 'done';
  message: string;
  corrected: number;
  backup: boolean;
  checkedAt?: string;
  autoPaused?: boolean;
  needsConnection?: boolean;
}

export interface MdbConnectionResult {
  ok: boolean;
  tableCount?: number;
  memberCount?: number;
  driver?: string;
  error?: string;
}

export interface MdbSyncResult {
  config?: MdbSyncConfig;
  warning?: string;
  ok: boolean;
  rowCount?: number;
  sourceRows?: number;
  newRows?: number;
  correctionRows?: number;
  correctionTotal?: number;
  elapsedMs?: number;
  syncedAt?: string;
  tooManyRows?: boolean;
  total?: number;
  maxRows?: number;
  keyword?: string;
  incremental?: boolean;
  updateScanRan?: boolean;
  maxReceiveMemberId?: number;
  error?: string;
}

declare global {
  interface Window {
    api: {
      electronicLabelEnabled: () => Promise<boolean>;
      refreshLabelAccess: (token: string | null) => Promise<boolean>;
      replyPcCheck: (checkId: string) => Promise<boolean>;
      refreshSmsToken: (token: string) => Promise<void>;
      labelConfig: () => Promise<LabelConnection>;
      getLabelDesign: () => Promise<import('./types/label').LabelDesign | null>;
      saveLabelDesign: (design: import('./types/label').LabelDesign, template: LabelConfig) => Promise<void>;
      validateLabelTemplate: (template: LabelConfig) => Promise<string>;
      configureLabels: (value: LabelConfig | null) => Promise<LabelConnection>;
      probeLabels: (value: LabelConfig) => Promise<string[]>;
      sendLabels: (tokens: string[]) => Promise<{sent:number; remaining:number; queued?:number}>;
      cancelLabelRecovery: () => Promise<LabelConnection>;
      labelStatus: (revision: number) => Promise<LabelStatus | null>;
      resetLabelReceiver: () => Promise<LabelConnection>;
      stopLabelQueue: () => Promise<void>;
      sessionId: () => string | undefined;
      onSummaryClose: (finish: () => Promise<void>) => () => void;
      openTemple: (account: { uid: string; templeId?: string; token?: string; local?: boolean }) => Promise<boolean>;
      closeTemple: () => Promise<void>;
      addMembers: (data: Member[] | { data: Member[]; mode: 'append' }) => Promise<void>;
      deleteMembers: (data: Member[], options?: { summaryOnly: boolean }) =>
        Promise<Member[] | { blocked: false; deleted: number } | { blocked: true; message: string }>;
      loadMembers: () => Promise<Member[]>;
      getLabelsPageState: (memberIds: number[]) => Promise<LabelItem[]>;
      listLabelBindings: () => Promise<LabelItem[]>;
      saveLabelBinding: (binding: { token: string; deviceId: string }) => Promise<LabelItem>;
      unlinkLabelBinding: (binding: { token: string }) => Promise<boolean>;
      getMembersPage: (options: {
        page?: number;
        limit?: number;
        location?: string;
        statusFilter?: string;
        search?: string;
        sortKey?: string;
        sortDir?: 'asc' | 'desc';
        warningDays?: number;
        criticalDays?: number;
      }) => Promise<{ members: Member[]; totalCount: number; totalPages: number; currentPage: number }>;
      getLocationStats: (options?: { warningDays?: number; criticalDays?: number }) => Promise<Record<string, {
        total: number;
        active: number;
        expired: number;
        twoWeeks: number;
        oneMonth: number;
      }>>;
      sendSMS: (payload: SendSMSPayload) => Promise<SendSMSResponse>;
      getSolapiBalance: (keys: { apiKey: string; apiSecret: string }) => Promise<{ success: boolean; balance?: number | { balance?: number; point?: number }; error?: string }>;
      openExternal: (url: string) => Promise<boolean>;
      loadSettings: () => Promise<Settings>;
      setSolapiSession: (credentials: Pick<Settings, 'solapiApiKey' | 'solapiApiSecret' | 'solapiSenderNumber'> | null) => Promise<void>;
      saveSettings: (settings: Settings) => Promise<void>;
      getSmsHistory(options: { page: number; limit: number; filter: 'all' | 'success' | 'fail' }): Promise<{
        items: SmsHistoryItem[]; totalCount: number; page: number;
      }>;
      getSmsHistory(options: { latest: Partial<Member>[] }): Promise<Array<string | null>>;
      onHistoryWriteFailed: (callback: () => void) => () => void;
      clearSmsHistory: () => Promise<boolean>;
      getAutoSmsConfig: () => Promise<import('./components/ui/autoSmsSettingsModal').AutoSmsConfig | null>;
      autoSmsPc: () => Promise<import('./components/ui/autoSmsSettingsModal').SmsPc | null>;
      pauseAutoSms: () => Promise<boolean>;
      restoreAutoSmsPc: (state: {epoch:string;head:string}) => Promise<import('./components/ui/autoSmsSettingsModal').SmsPc>;
      saveAutoSmsConfig: (config: import('./components/ui/autoSmsSettingsModal').AutoSmsConfig) => Promise<boolean>;
      selectMdbFile: () => Promise<MdbSyncConfig | null>;
      getMdbConfig: () => Promise<MdbSyncConfig>;
      saveMdbConfig: (config: MdbSyncConfig) => Promise<MdbSyncConfig>;
      testMdbConnection: (config: MdbSyncConfig) => Promise<MdbConnectionResult>;
      syncMdbNow: (config: MdbSyncConfig) => Promise<MdbSyncResult>;
      getMdbSyncLogs: (options: { page: number; limit: number; type?: 'new' | 'update' | 'delete' }) => Promise<{
        logs: import('./components/ui/mdbSyncLogsModal').SyncLog[];
        totalCount: number;
        totalPages: number;
        currentPage: number;
      }>;
      clearMdbSyncLogs: () => Promise<boolean>;
      getMdbSyncStatus: () => Promise<MdbSyncStatus>;
      getUpdateCheck: () => Promise<UpdateCheckResult>;
      retryUpdateCheck: () => Promise<UpdateCheckResult>;
      onMdbSyncStatus: (callback: (status: MdbSyncStatus) => void) => () => void;
      clearMdbData: () => Promise<{ ok: boolean; error?: string; warning?: string }>;
      activateExcelSource: (members: Member[]) => Promise<{ ok: boolean; error?: string; warning?: string }>;
      getRestorePreview: () => Promise<RestorePreview>;
      restorePreviousMembers: (token: string) => Promise<{ ok: boolean; count?: number; error?: string; warning?: string }>;
      getAppVersion: () => Promise<string>;
      getDropboxReleaseInfo?: () => Promise<{
        configured: boolean;
        version?: string;
        size?: number | null;
        installerUrl?: string;
        error?: string;
      }>;
      checkForUpdates: () => Promise<{ ok: boolean; version?: string; message?: string }>;
    };
  }
}

