import { wasWallScreen } from './lib/wallScreen';
import { KioskCare } from './components/layout/KioskCare';
import { useDelayed } from './hooks/useDelayed';
import { useSmartAccess } from './components/smart/useSmartAccess';
import { refreshParticipation } from './lib/participation';
import { lazyPage } from './lib/lazyPage';
import { Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { createBrowserRouter, RouterProvider, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { WebSocketProvider, useWebSocket } from './contexts/WebSocketContext';
import { IdleProvider } from './contexts/IdleContext';
import { LeaveGuard } from './components/layout/LeaveGuard';
import { Shell } from './components/layout/Shell';
import { Login } from './pages/Login';
import { MotionAlertTray } from './components/cameras/MotionAlert';
import { Screensaver } from './components/screensaver/Screensaver';
import { TimerAlarm } from './components/TimerAlarm';
import { ConfirmHost } from './components/ui/ConfirmHost';
import { Toaster } from './components/ui/Toaster';
import { Allowed } from './components/layout/Allowed';
import { titleFor } from './lib/pageTitle';
import { NotFound } from './pages/NotFound';
import { invalidateQueriesWithPrefix, setQueryData, useQuery } from './lib/query';
import { seedDashboard } from './lib/dashboardSeed';
import { seedDashboardCalendarEvents } from './lib/calendarQuery';
import { TimezoneProvider, useTimezone } from './lib/timezone';
import { api, type AccountWithMember, type DashboardPayload, type MotionAlert } from './api/client';

const Smart = lazyPage(() => import('./pages/Smart'));

const Flights = lazyPage(() => import('./pages/Flights').then((m) => ({ default: m.Flights })));

/** Flights come from the Smart connection, and follow who may see it. */
function FlightsRoute() {
  const { allowed, loading } = useSmartAccess();
  if (loading) return <RouteFallback />;
  return allowed ? <Flights /> : <Navigate to="/" replace />;
}

function SmartRoute() {
  const { user } = useAuth();
  const { allowed, loading, revision } = useSmartAccess();
  if (loading) return <RouteFallback />;
  return allowed ? <Smart key={user?.sessionId + ':' + revision} /> : <Navigate to="/" replace />;
}

const Cameras = lazyPage(() => import('./pages/Cameras').then((m) => ({ default: m.Cameras })));
const Cash = lazyPage(() => import('./pages/Cash').then((m) => ({ default: m.Cash })));
const CashKid = lazyPage(() => import('./pages/CashKid').then((m) => ({ default: m.CashKid })));
const RewardStore = lazyPage(() => import('./pages/RewardStore').then((m) => ({ default: m.RewardStore })));
const Integrations = lazyPage(() => import('./pages/Integrations').then((m) => ({ default: m.Integrations })));
const Settings = lazyPage(() => import('./pages/Settings').then((m) => ({ default: m.Settings })));
const Homelab = lazyPage(() => import('./pages/Homelab').then((m) => ({ default: m.Homelab })));
const Weather = lazyPage(() => import('./pages/Weather').then((m) => ({ default: m.Weather })));
const Admin = lazyPage(() => import('./pages/Admin').then((m) => ({ default: m.Admin })));
const Chores = lazyPage(() => import('./pages/Chores').then((m) => ({ default: m.Chores })));
const ChoreManagement = lazyPage(() => import('./pages/ChoreManagement').then(m => ({ default: m.ChoreManagement })));
const Tasks = lazyPage(() => import('./pages/Tasks').then((m) => ({ default: m.Tasks })));
const Activity = lazyPage(() => import('./pages/Activity').then((m) => ({ default: m.Activity })));
const Notes = lazyPage(() => import('./pages/Notes').then((m) => ({ default: m.Notes })));
const Countdowns = lazyPage(() => import('./pages/Countdowns').then((m) => ({ default: m.Countdowns })));
const Music = lazyPage(() => import('./pages/Music').then((m) => ({ default: m.Music })));
const Setup = lazyPage(() => import('./pages/Setup').then((m) => ({ default: m.Setup })));
const JoinFamily = lazyPage(() => import('./pages/JoinFamily').then((m) => ({ default: m.JoinFamily })));
const PairKiosk = lazyPage(() => import('./pages/PairKiosk').then((m) => ({ default: m.PairKiosk })));
const SetupKiosk = lazyPage(() => import('./pages/SetupKiosk').then((m) => ({ default: m.SetupKiosk })));
const ApproveKiosk = lazyPage(() => import('./pages/ApproveKiosk').then((m) => ({ default: m.ApproveKiosk })));
const OAuthComplete = lazyPage(() => import('./pages/OAuthComplete').then((m) => ({ default: m.OAuthComplete })));
const OAuthConnect = lazyPage(() => import('./pages/OAuthConnect').then((m) => ({ default: m.OAuthConnect })));

function RouteFallback() {
  return (
    <div className="min-h-[40vh] flex items-center justify-center">
      <div className="w-8 h-8 border-2 border-brand border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

function PageTitle() {
  const { pathname } = useLocation();
  useEffect(() => { document.title = titleFor(pathname); }, [pathname]);
  return null;
}

function QuerySync() {
  const { user, refreshUser } = useAuth();
  const memberId = user?.memberId;
  const timezone = useTimezone();
  const { data: dashboard } = useQuery<DashboardPayload>(
    '/api/dashboard',
    () => api.get<DashboardPayload>('/api/dashboard'),
    { staleTime: 10_000, enabled: Boolean(user) },
  );

  useEffect(() => {
    if (!dashboard) return;
    seedDashboard(dashboard);
    seedDashboardCalendarEvents(dashboard.events ?? [], timezone);
  }, [dashboard, timezone]);

  useWebSocket(
    useCallback((msg: { type: string; payload: unknown }) => {
      if (msg.type === 'cash_accounts') {
        setQueryData('/api/cash/accounts', msg.payload as AccountWithMember[]);
        // An older answer that is still on its way would put the old balance back.
        invalidateQueriesWithPrefix('/api/cash/accounts');
        invalidateQueriesWithPrefix('/api/dashboard');
      }
      if (msg.type === 'calendar_synced') {
        invalidateQueriesWithPrefix('/api/calendar/events');
        invalidateQueriesWithPrefix('/api/calendar/sources');
        invalidateQueriesWithPrefix('/api/countdowns');
        invalidateQueriesWithPrefix('/api/dashboard');
      }
      if (msg.type === 'chore_templates_updated') {
        invalidateQueriesWithPrefix('/api/chore-templates');
        invalidateQueriesWithPrefix('/api/dashboard');
      }
      if (msg.type === 'tasks_updated') {
        invalidateQueriesWithPrefix('/api/tasks');
        invalidateQueriesWithPrefix('/api/activity');
      }
      if (msg.type === 'chore_templates_updated') invalidateQueriesWithPrefix('/api/activity');
      if (msg.type === 'cash_accounts' || msg.type === 'cash_transaction') {
        invalidateQueriesWithPrefix('/api/cash/insights');
        invalidateQueriesWithPrefix('/api/cash/transactions');
      }
      if (msg.type === 'cash_goals_updated') invalidateQueriesWithPrefix('/api/cash/goals');
      if (msg.type === 'rewards_updated' || msg.type === 'redemptions_updated') invalidateQueriesWithPrefix('/api/rewards');
      if (msg.type === 'participation_updated' || msg.type === 'family_updated') refreshParticipation();
      if (msg.type === 'family_updated') {
        for (const prefix of ['/api/tasks', '/api/countdowns', '/api/friends-and-family', '/api/rewards']) invalidateQueriesWithPrefix(prefix);
      }
      if (msg.type === 'notes_updated') invalidateQueriesWithPrefix('/api/notes');
      if (msg.type === 'countdowns_updated') invalidateQueriesWithPrefix('/api/countdowns');
      if (msg.type === 'permissions_updated' && (msg.payload as { memberId: string }).memberId === memberId) refreshUser();
      if (msg.type === 'settings_updated') {
        for (const prefix of ['/api/settings', '/api/config', '/api/weather', '/api/dashboard', '/api/calendar', '/api/chore-templates', '/api/tasks', '/api/activity', '/api/countdowns', '/api/cameras/codes']) invalidateQueriesWithPrefix(prefix);
      }
      if (msg.type === 'timers_updated') invalidateQueriesWithPrefix('/api/timers');
    }, [memberId, refreshUser])
  );
  return null;
}

function GlobalMotionAlert() {
  const [alerts, setAlerts] = useState<MotionAlert[]>([]);
  const navigate = useNavigate();

  useWebSocket(
    useCallback((msg: { type: string; payload: unknown }) => {
      if (msg.type === 'motion_alert') {
        const incoming = msg.payload as MotionAlert;
        setAlerts((prev) => {
          const exists = prev.some((a) => a.camera === incoming.camera);
          if (exists) return prev.map((a) => a.camera === incoming.camera ? incoming : a);
          return [...prev, incoming];
        });
      }
    }, [])
  );

  return (
    <MotionAlertTray
      alerts={alerts}
      onDismiss={(eventId) => setAlerts((prev) => prev.filter((a) => a.eventId !== eventId))}
      onDismissAll={() => setAlerts([])}
      onViewCamera={(camera) => navigate(`/cameras?camera=${encodeURIComponent(camera)}`)}
      onOpenCameras={() => navigate('/cameras')}
      onOpenSnapshot={(eventId) => {
        window.open(`/api/cameras/events/${eventId}/thumbnail`, '_blank', 'noopener,noreferrer');
      }}
    />
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading, needsSetup, unreachable } = useAuth();
  const showSpinner = useDelayed(loading, 300);

  if (loading) {
    return (
      <div className="min-h-screen bg-canvas flex flex-col items-center justify-center gap-4 p-6 text-center">
        {showSpinner && (
          <div className="w-8 h-8 border-2 border-brand border-t-transparent rounded-full animate-spin" />
        )}
        {unreachable && <p role="status" className="text-ink-muted">Horizon is not answering yet. This screen will open by itself when it does.</p>}
      </div>
    );
  }

  if (user) return <>{children}</>;
  if (needsSetup) return <Navigate to="/setup" replace />;
  return <Navigate to={wasWallScreen() ? '/kiosk/setup' : '/login'} replace />;
}

function RealtimeLayer({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return (
    // Outside the timezone, which draws everything below it again after a change of the
    // clock or units. The connection would close with it and miss what comes next.
    <WebSocketProvider enabled={Boolean(user)}>
      <TimezoneProvider sessionKey={user?.sessionId ?? user?.memberId}>
        <IdleProvider>
          {user && <>
            <QuerySync />
            <GlobalMotionAlert />
            <Screensaver />
            <TimerAlarm />
            <KioskCare />
          </>}
          {children}
          <ConfirmHost />
          <Toaster />
        </IdleProvider>
      </TimezoneProvider>
    </WebSocketProvider>
  );
}

// Pages are matched by Routes below. This kind of router is what can ask before leaving one.
const router = createBrowserRouter([{ path: '*', element: <Pages /> }]);

export default function App() {
  return <RouterProvider router={router} />;
}

/** The history of jobs moved into Admin. A parent finds the briefing next to its AI provider. */
function OldJobsPage() {
  const { user } = useAuth();
  return <Navigate to={user?.role === 'admin' ? '/admin/jobs' : '/integrations/ai'} replace />;
}

/** For bookmarks and home screen icons from before the page was renamed. */
function OldCashPage() {
  const { pathname, search } = useLocation();
  return <Navigate to={pathname.replace('/sanders-cash', '/cash') + search} replace />;
}

function Pages() {
  return (
      <AuthProvider>
        <RealtimeLayer>
          <PageTitle />
          <LeaveGuard />
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route path="/auth/oauth/complete" element={<OAuthComplete />} />
              <Route path="/auth/oauth/connect" element={<OAuthConnect />} />
              <Route path="/setup" element={<Setup />} />
              <Route path="/join/:token" element={<JoinFamily />} />
              <Route path="/kiosk/setup" element={<SetupKiosk />} />
              <Route path="/kiosk/pair/:token" element={<PairKiosk />} />
              <Route path="/kiosk/approve/:token" element={<ApproveKiosk />} />
              <Route element={<RequireAuth><Shell /></RequireAuth>}>
                <Route path="/" element={null} />
                <Route path="/calendar" element={null} />
                <Route path="/smart" element={<SmartRoute />} />
                <Route path="/flights" element={<FlightsRoute />} />
                <Route path="/cameras" element={<Allowed to="cameras.view"><Cameras /></Allowed>} />
                <Route path="/cash" element={<Allowed to="sanders_cash.view"><Cash /></Allowed>} />
                <Route path="/cash/store" element={<Allowed to="rewards.view"><RewardStore /></Allowed>} />
                <Route path="/cash/:memberId" element={<Allowed to="sanders_cash.view"><CashKid /></Allowed>} />
                <Route path="/sanders-cash/*" element={<OldCashPage />} />
                <Route path="/weather" element={<Allowed to="dashboard.view"><Weather /></Allowed>} />
                <Route path="/homelab" element={<Allowed to="dashboard.view"><Homelab /></Allowed>} />
                <Route path="/chores" element={<Allowed to="chores.view"><Chores /></Allowed>} />
                <Route path="/tasks" element={<Allowed to="tasks.view"><Tasks /></Allowed>} />
                <Route path="/chores/manage" element={<Allowed to="chores.manage"><ChoreManagement /></Allowed>} />
                <Route path="/chores/activity" element={<Allowed to="chores.view"><Activity key="chores" kind="chore" /></Allowed>} />
                <Route path="/tasks/activity" element={<Allowed to="tasks.view"><Activity key="tasks" kind="task" /></Allowed>} />
                <Route path="/activity" element={<Navigate to="/chores/activity" replace />} />
                <Route path="/notes" element={<Allowed to="notes.view"><Notes /></Allowed>} />
                <Route path="/countdowns" element={<Allowed to="countdowns.view"><Countdowns /></Allowed>} />
                <Route path="/music" element={<Allowed to="music.view"><Music /></Allowed>} />
                <Route path="/batch" element={<Allowed to="settings.view"><OldJobsPage /></Allowed>} />
                <Route path="/settings/:tab?" element={<Allowed to="settings.view"><Settings /></Allowed>} />
                <Route path="/integrations/:service?" element={<Allowed to="settings.edit"><Integrations /></Allowed>} />
                <Route path="/admin/:tab?" element={<Admin />} />
                <Route path="*" element={<NotFound />} />
              </Route>
            </Routes>
          </Suspense>
        </RealtimeLayer>
      </AuthProvider>
  );
}
