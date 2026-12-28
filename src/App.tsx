import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, getAuthToken, setAuthToken } from './lib/api.ts';
import { AuthGate } from './components/AuthGate.tsx';
import { Sidebar, type NavSection } from './components/Sidebar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { HomeView } from './components/HomeView.tsx';
import { ConnectionView } from './components/ConnectionView.tsx';
import { GroupsView } from './components/GroupsView.tsx';
import { CommandsView } from './components/CommandsView.tsx';
import { TesterView } from './components/TesterView.tsx';
import { MusicView } from './components/MusicView.tsx';
import { WarningsView } from './components/WarningsView.tsx';
import { LogsView } from './components/LogsView.tsx';
import { StatsView } from './components/StatsView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import type {
  ActivityLog,
  AuthStatusResponse,
  BotConnectionState,
  DashboardSnapshot,
  MusicQueueState,
} from './shared/types.ts';

interface ToastState {
  message: string;
  isError: boolean;
}

export default function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [activeSection, setActiveSection] = useState<NavSection>('home');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((message: string, isError = false) => {
    setToast({ message, isError });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 4000);
  }, []);

  const checkAuth = useCallback(async () => {
    try {
      const status = await api.getAuthStatus();
      setAuthStatus(status);
    } catch {
      setAuthStatus({
        authenticated: false,
        needsSetup: false,
        envPasscodeConfigured: false,
      });
    }
  }, []);

  const refreshDashboard = useCallback(async () => {
    try {
      const data = await api.getDashboard();
      setSnapshot(data);
    } catch (err) {
      if ((err as { status?: number })?.status === 401) {
        setAuthToken(null);
        setSnapshot(null);
        void checkAuth();
      }
    }
  }, [checkAuth]);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    if (!authStatus?.authenticated) {
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      return;
    }

    void refreshDashboard();

    const token = getAuthToken();
    const socket = io({
      path: '/socket.io',
      auth: { token },
      reconnection: true,
      reconnectionDelay: 1000,
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      socket.emit('dashboard:requestSync');
    });

    socket.on('dashboard:snapshot', (data: DashboardSnapshot) => {
      setSnapshot(data);
    });

    socket.on('bot:state', (state: BotConnectionState) => {
      setSnapshot((prev) => (prev ? { ...prev, connection: state } : prev));
    });

    socket.on('music:queues', (musicQueues: MusicQueueState[]) => {
      setSnapshot((prev) => (prev ? { ...prev, musicQueues } : prev));
    });

    socket.on('activity:new', (entry: ActivityLog) => {
      setSnapshot((prev) => {
        if (!prev) return prev;
        // Idempotent guard against duplicate log IDs after reconnect
        if (prev.logs.some((l) => l.id === entry.id)) return prev;
        return {
          ...prev,
          logs: [entry, ...prev.logs].slice(0, 120),
        };
      });
    });

    socket.on('connect_error', (err) => {
      if (err.message === 'Authentication required') {
        setAuthToken(null);
        setSnapshot(null);
        void checkAuth();
      }
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [authStatus?.authenticated, refreshDashboard, checkAuth]);

  async function runAction(fn: () => Promise<unknown>, successMessage?: string) {
    setBusy(true);
    try {
      await fn();
      await refreshDashboard();
      if (successMessage) showToast(successMessage);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Action failed.', true);
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    try {
      await api.logoutOwner();
    } catch {
      // Ignore logout network error
    }
    setAuthToken(null);
    setSnapshot(null);
    void checkAuth();
  }

  if (!authStatus) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#080c0a] text-sm text-zinc-400">
        Loading GroupGuide AI...
      </div>
    );
  }

  if (!authStatus.authenticated) {
    return (
      <AuthGate
        needsSetup={authStatus.needsSetup}
        envPasscodeConfigured={authStatus.envPasscodeConfigured}
        onAuthenticated={() => {
          setAuthStatus({ ...authStatus, authenticated: true, needsSetup: false });
        }}
      />
    );
  }

  return (
    <div className="min-h-screen w-full flex bg-[#080c0a] text-zinc-100">
      <Sidebar
        active={activeSection}
        onSelect={setActiveSection}
        connectionStatus={snapshot?.connection.status || 'disconnected'}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onSignOut={handleSignOut}
      />

      <div className="flex-1 min-w-0 flex flex-col min-h-screen">
        <TopBar
          active={activeSection}
          connection={
            snapshot?.connection || {
              status: 'disconnected',
              qrCodeDataUrl: null,
              qrUpdatedAt: null,
              pairingCode: null,
              pairingPhone: null,
              pairingUpdatedAt: null,
              account: null,
              lastError: null,
              reconnectAttempts: 0,
              nextRetryAt: null,
              retryDelaySeconds: 10,
              botEnabled: false,
              hasSavedSession: false,
              uptimeStartedAt: null,
              connectedAt: null,
              lastRestartAt: null,
            }
          }
          busy={busy}
          onOpenMobile={() => setMobileMenuOpen(true)}
          onStartBot={() => runAction(() => api.startBot(), 'Starting WhatsApp bot...')}
          onStopBot={() => runAction(() => api.stopBot(), 'Bot stopped.')}
          onRestartBot={() => runAction(() => api.restartBot(), 'Restarting WhatsApp bot...')}
        />

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-[1440px] w-full mx-auto">
          {!snapshot ? (
            <div className="space-y-4">
              <div className="h-44 rounded-2xl bg-white/[0.03] animate-pulse" />
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="h-24 rounded-xl bg-white/[0.03] animate-pulse" />
                ))}
              </div>
            </div>
          ) : activeSection === 'home' ? (
            <HomeView
              data={snapshot}
              onNavigate={setActiveSection}
              onSyncGroups={() =>
                runAction(() => api.syncGroups(), 'Synced participating WhatsApp groups.')
              }
              onBroadcastOnline={() =>
                runAction(async () => {
                  const res = await api.broadcastOnline();
                  showToast(
                    res.targetCount > 0
                      ? `Broadcasting online status to ${res.targetCount} group(s)...`
                      : 'Broadcasting online status to paired account and syncing groups...'
                  );
                })
              }
              onStartBot={() => runAction(() => api.startBot(), 'Starting WhatsApp bot...')}
              onStopBot={() => runAction(() => api.stopBot(), 'Bot stopped.')}
              onRestartBot={() => runAction(() => api.restartBot(), 'Restarting WhatsApp bot...')}
              onToggleAutoStart={() =>
                runAction(
                  () => api.updateSettings({ autoStart: !snapshot.settings.autoStart }),
                  `Auto Start turned ${!snapshot.settings.autoStart ? 'ON' : 'OFF'}.`
                )
              }
              onDownloadZip={() =>
                runAction(() => api.downloadProjectZip(), 'Downloading groupguide-ai-project.zip...')
              }
              busy={busy}
            />
          ) : activeSection === 'connection' ? (
            <ConnectionView
              connection={snapshot.connection}
              autoStart={snapshot.settings.autoStart}
              busy={busy}
              onStartBot={() => runAction(() => api.startBot(), 'Starting WhatsApp bot...')}
              onStopBot={() => runAction(() => api.stopBot(), 'Bot stopped.')}
              onRestartBot={() => runAction(() => api.restartBot(), 'Restarting WhatsApp bot...')}
              onToggleAutoStart={() =>
                runAction(
                  () => api.updateSettings({ autoStart: !snapshot.settings.autoStart }),
                  `Auto Start turned ${!snapshot.settings.autoStart ? 'ON' : 'OFF'}.`
                )
              }
              onGenerateQr={() =>
                runAction(() => api.generateQr(), 'Generating fresh WhatsApp QR code...')
              }
              onRequestPairingCode={(phone) =>
                runAction(
                  () => api.requestPairingCode(phone),
                  'Pairing code generated! Enter it in WhatsApp > Linked Devices.'
                )
              }
              onReconnect={() => runAction(() => api.reconnectBot(), 'Reconnecting...')}
              onLogout={() =>
                runAction(() => api.logoutBot(), 'Logged out and cleared saved session.')
              }
            />
          ) : activeSection === 'groups' ? (
            <GroupsView
              groups={snapshot.groups}
              isConnected={snapshot.connection.status === 'connected'}
              onSyncGroups={() => runAction(() => api.syncGroups(), 'Groups synced.')}
              onRefresh={refreshDashboard}
              onToast={showToast}
            />
          ) : activeSection === 'commands' ? (
            <CommandsView commands={snapshot.commands} prefix={snapshot.settings.prefix} />
          ) : activeSection === 'tester' ? (
            <TesterView botName={snapshot.settings.botName} prefix={snapshot.settings.prefix} />
          ) : activeSection === 'music' ? (
            <MusicView
              groups={snapshot.groups}
              queues={snapshot.musicQueues}
              localTracks={snapshot.localTracks}
              isConnected={snapshot.connection.status === 'connected'}
              maxAudioSizeMb={snapshot.settings.maxAudioSizeMb}
              onRefresh={refreshDashboard}
              onToast={showToast}
            />
          ) : activeSection === 'warnings' ? (
            <WarningsView
              groups={snapshot.groups}
              warnings={snapshot.warnings}
              reports={snapshot.reports}
              maxWarnings={snapshot.settings.maxWarnings}
              onRefresh={refreshDashboard}
              onToast={showToast}
            />
          ) : activeSection === 'logs' ? (
            <LogsView
              logs={snapshot.logs}
              onRefresh={refreshDashboard}
              onToast={showToast}
            />
          ) : activeSection === 'stats' ? (
            <StatsView data={snapshot} />
          ) : (
            <SettingsView
              settings={snapshot.settings}
              onRefresh={refreshDashboard}
              onToast={showToast}
            />
          )}
        </main>
      </div>

      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-xl text-xs font-medium shadow-2xl border max-w-sm ${
            toast.isError
              ? 'bg-[#1f1011] border-red-500/35 text-red-200'
              : 'bg-[#0e1b14] border-emerald-500/35 text-emerald-200'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
