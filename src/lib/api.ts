import type {
  AuthStatusResponse,
  BotTestResponse,
  DashboardSnapshot,
  GlobalBotSettings,
  GroupSettings,
  MusicTrack,
  PermissionLevel,
} from '../shared/types.ts';

// Held strictly in JS memory — never persisted to localStorage or sessionStorage.
let memoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (memoryToken) {
    headers.Authorization = `Bearer ${memoryToken}`;
  }
  if (init?.body && !(init.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const msg =
      (data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : null) || `Request failed (${res.status})`;
    const err = new Error(msg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export const api = {
  getAuthStatus: () => request<AuthStatusResponse>('/api/auth/status'),
  setupOwner: (password: string) =>
    request<{ token: string }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  loginOwner: (password: string) =>
    request<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  logoutOwner: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  getDashboard: () => request<DashboardSnapshot>('/api/dashboard'),

  startBot: () => request('/api/bot/start', { method: 'POST' }),
  stopBot: () => request('/api/bot/stop', { method: 'POST' }),
  restartBot: () => request('/api/bot/restart', { method: 'POST' }),
  generateQr: () => request('/api/bot/qr', { method: 'POST' }),
  requestPairingCode: (phoneNumber: string) =>
    request<{ ok: boolean; code: string; state: unknown }>('/api/bot/pairing-code', {
      method: 'POST',
      body: JSON.stringify({ phoneNumber }),
    }),
  reconnectBot: () => request('/api/bot/reconnect', { method: 'POST' }),
  logoutBot: () => request('/api/bot/logout', { method: 'POST' }),
  syncGroups: () => request<{ ok: boolean; count: number }>('/api/bot/sync-groups', { method: 'POST' }),
  broadcastOnline: () =>
    request<{ ok: boolean; targetCount: number }>('/api/bot/broadcast-online', {
      method: 'POST',
    }),
  testBotMessage: (input: {
    message: string;
    role: PermissionLevel;
    botIsAdmin: boolean;
    antilinkEnabled: boolean;
    simulateQuoted: boolean;
  }) =>
    request<BotTestResponse>('/api/bot/test-command', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateSettings: (patch: Partial<GlobalBotSettings>) =>
    request<{ ok: boolean; settings: GlobalBotSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  updateGroup: (
    groupId: string,
    patch: Partial<
      Pick<
        GroupSettings,
        | 'welcomeEnabled'
        | 'welcomeMessage'
        | 'goodbyeEnabled'
        | 'goodbyeMessage'
        | 'antispamEnabled'
        | 'antilinkEnabled'
        | 'rules'
        | 'name'
      >
    >
  ) =>
    request<{ ok: boolean; group: GroupSettings }>(`/api/groups/${encodeURIComponent(groupId)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  setGroupMuted: (groupId: string, muted: boolean) =>
    request(`/api/groups/${encodeURIComponent(groupId)}/mute`, {
      method: 'POST',
      body: JSON.stringify({ muted }),
    }),

  announceGroup: (groupId: string, message: string) =>
    request(`/api/groups/${encodeURIComponent(groupId)}/announce`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),

  addWarning: (input: { groupId: string; userPhone: string; userName?: string; reason: string }) =>
    request('/api/warnings', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  resetWarnings: (groupId: string, userId: string) =>
    request('/api/warnings/reset', {
      method: 'POST',
      body: JSON.stringify({ groupId, userId }),
    }),

  updateReportStatus: (id: number, status: 'open' | 'resolved' | 'dismissed') =>
    request(`/api/reports/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ status }),
    }),

  clearLogs: () => request('/api/logs', { method: 'DELETE' }),

  searchMusic: (q: string, groupId: string) =>
    request<{ tracks: MusicTrack[] }>(
      `/api/music/search?q=${encodeURIComponent(q)}&groupId=${encodeURIComponent(groupId)}`
    ),

  uploadMp3: (formData: FormData) =>
    request<{ ok: boolean; filename: string }>('/api/music/upload', {
      method: 'POST',
      body: formData,
    }),

  deleteLocalMp3: (filename: string) =>
    request(`/api/music/local/${encodeURIComponent(filename)}`, { method: 'DELETE' }),

  sendMusicTrack: (groupId: string, track: MusicTrack) =>
    request('/api/music/send', {
      method: 'POST',
      body: JSON.stringify({ groupId, track }),
    }),

  controlMusic: (groupId: string, action: 'skip' | 'stop' | 'pause' | 'resume') =>
    request('/api/music/control', {
      method: 'POST',
      body: JSON.stringify({ groupId, action }),
    }),

  downloadProjectZip: async (): Promise<void> => {
    const headers: Record<string, string> = {};
    if (memoryToken) {
      headers.Authorization = `Bearer ${memoryToken}`;
    }
    const res = await fetch('/api/export/project', { headers });
    if (!res.ok) {
      throw new Error(`Export failed (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'groupguide-ai-project.zip';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};
