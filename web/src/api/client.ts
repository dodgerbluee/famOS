import { toJpegFile } from '../lib/toJpeg';

const BASE_URL = import.meta.env.VITE_API_URL || '';

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const ctrl = new AbortController();
  const timeout = window.setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...options?.headers,
      },
      credentials: 'include',
      signal: options?.signal ?? ctrl.signal,
    });

    if (!res.ok) {
      if (res.status === 401 && !path.includes('/api/auth/') && !path.includes('/api/setup/') && !path.includes('/api/kiosks/')) {
        unauthorizedHandler?.();
        throw new Error('Session expired');
      }
      const body = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(body.error || res.statusText);
    }

    return res.json();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Request timed out');
    }
    throw err;
  } finally {
    window.clearTimeout(timeout);
  }
}

export const api = {
  get: <T>(path: string) => request<T>(path),

  post: <T>(path: string, body: unknown) =>
    request<T>(path, { method: 'POST', body: JSON.stringify(body) }),

  put: <T>(path: string, body: unknown) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body) }),

  delete: <T>(path: string) =>
    request<T>(path, { method: 'DELETE' }),

  upload: async (path: string, file: File, fieldName = 'photo'): Promise<{ url: string }> => {
    let jpeg: File;
    try {
      jpeg = await toJpegFile(file);
    } catch {
      throw new Error('Could not read this photo. Try a new picture, or a JPEG/PNG.');
    }
    const form = new FormData();
    form.append(fieldName, jpeg);
    const res = await fetch(`${BASE_URL}${path}`, {
      method: 'POST',
      body: form,
      credentials: 'include',
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(body.error || res.statusText);
    }
    return res.json();
  },
};

export interface FamilyMember {
  id: string;
  name: string;
  role: 'admin' | 'parent' | 'kid' | 'kiosk';
  avatarUrl: string;
  color: string;
  sortOrder: number;
  birthday: string;
  vikunjaProjectId?: number;
  canLogin: boolean;
  cashEnabled?: boolean;
  choresEnabled?: boolean;
  username?: string;
  createdAt: string;
}

export interface FamilyNote {
  id: string;
  title: string;
  content: string;
  drawing: string;
  createdBy: string;
  createdByName: string;
  pinned: boolean;
  archived: boolean;
  assigneeIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CountdownAvatar {
  name: string;
  photoUrl: string;
}

export interface CountdownPerson {
  id: string;
  name: string;
  nicknames: string[];
  memberId: string;
  photoUrl: string;
  memberAvatarUrl: string;
}

export interface Countdown {
  id: string;
  title: string;
  eventDate: string;
  category: 'event' | 'birthday' | 'anniversary' | 'holiday' | 'calendar' | 'custom';
  icon: string;
  calendarEventId?: string;
  daysAway: number;
  automatic: boolean;
  avatars?: CountdownAvatar[];
  bannerUrl?: string;
}

export interface CountdownPayload {
  countdowns: Countdown[];
  enabledHolidays: string[];
  holidayPhotos?: Record<string, string>;
  holidayOptions?: { id: string; label: string; icon: string; federal: boolean }[];
}

export interface FamilyTimer {
  id: string;
  title: string;
  icon: string;
  endsAt: string;
  remainingSeconds: number;
  status: 'running' | 'paused' | 'complete';
}

export interface Kiosk {
  id: string;
  name: string;
  paired: boolean;
  lastSeenAt?: string;
  userAgent?: string;
  createdAt: string;
  pairingToken?: string;
  expiresAt?: string;
}

export interface SandersCashAccount {
  id: string;
  memberId: string;
  balance: number;
}

export interface AccountWithMember {
  id: string;
  memberId: string;
  balance: number;
  memberName: string;
  memberColor: string;
}

export interface Transaction {
  id: string;
  accountId: string;
  amount: number;
  type: 'earn' | 'spend' | 'adjust';
  reason: string;
  awardedBy: string;
  createdAt: string;
}

export interface TransactionWithNames {
  id: string;
  accountId: string;
  amount: number;
  type: string;
  reason: string;
  awardedBy: string;
  photoUrl: string;
  photoUrls: string[];
  createdAt: string;
  awardedByName: string;
}

export interface Reward {
  id: string;
  name: string;
  description: string;
  cost: number;
  imageUrl: string;
  category: string;
  active: boolean;
}

export interface Redemption {
  id: string;
  rewardId: string;
  memberId: string;
  status: 'pending' | 'approved' | 'denied';
  requestedAt: string;
  resolvedAt: string;
  resolvedBy: string;
}

export interface CalendarSource {
  id: string;
  name: string;
  type: 'caldav' | 'ics_url' | 'google_calendar';
  url: string;
  calendarName: string;
  username: string;
  color: string;
  syncIntervalMin: number;
  lastSyncedAt: string;
  active: boolean;
}

export interface RemoteCalendar {
  name: string;
  path: string;
  color: string;
}

export interface CalendarEvent {
  id: string;
  sourceId: string;
  externalId: string;
  title: string;
  description?: string;
  location: string;
  startAt: string;
  endAt: string;
  allDay: boolean;
  recurrenceRule?: string;
  aiEnrichment?: string;
  sourceColor: string;
  sourceName: string;
  sourceCalendarName: string;
  sourceCalendarColor: string;
}

export interface AirQuality {
  aqi: number;
  level: string;
  pm25: number;
  pm10: number;
  dust: number;
}

export interface WeatherData {
  temperature: number;
  feelsLike: number;
  condition: string;
  high: number;
  low: number;
  humidity: number;
  windSpeed: number;
  windDirection: number;
  uvIndex: number;
  dewPoint: number;
  visibility: number;
  pressure: number;
  sunrise: string;
  sunset: string;
  dusk: string;
  precipProb: number;
  hourly: HourlyWeather[];
  daily: DailyForecast[];
  airQuality?: AirQuality;
}

export interface HourlyWeather {
  time: string;
  temperature: number;
  feelsLike: number;
  precipitation: number;
  precipProb: number;
  humidity: number;
  windSpeed: number;
  condition: string;
}

export const CONDITION_ICONS: Record<string, string> = {
  'Clear': '☀️',
  'Partly Cloudy': '⛅',
  'Foggy': '🌫️',
  'Drizzle': '🌦️',
  'Rain': '🌧️',
  'Freezing Rain': '🌨️',
  'Freezing Drizzle': '🌨️',
  'Snow': '❄️',
  'Snow Grains': '❄️',
  'Snow Showers': '🌨️',
  'Showers': '🌧️',
  'Thunderstorm': '⛈️',
  'Thunderstorm with Hail': '⛈️',
};

export interface DailyForecast {
  date: string;
  high: number;
  low: number;
  condition: string;
  precipProb: number;
  precipSum: number;
  uvIndex: number;
  sunrise: string;
  sunset: string;
  dusk: string;
}

export interface DailyBriefing {
  date: string;
  summary: string;
  highlights: string[];
  weatherSummary: string;
  calendarSummary: string;
  sandersCashSummary: string;
}

export interface Camera {
  name: string;
  snapshotUrl: string;
  streamUrl: string;
  streamSources?: string[];
}

export interface CameraEvent {
  id: string;
  camera: string;
  label: string;
  top_score: number;
  start_time: number;
  end_time: number;
  has_snapshot: boolean;
  has_clip: boolean;
  thumbnailUrl: string;
}

export interface MotionAlert {
  eventId: string;
  camera: string;
  label: string;
  score: number;
  timestamp: string;
  type: string;
}

export interface Chore {
  id: string;
  title: string;
  icon: string;
  assignedTo: string | null;
  assignedName: string;
  recurrence: string;
  rewardAmount: number;
  active: boolean;
  createdAt: string;
  completions: ChoreCompletion[];
}

export interface ChoreCompletion {
  id: string;
  completedBy: string;
  completedName: string;
  completedAt: string;
}

export interface ChoreTemplate {
  id: string;
  title: string;
  icon: string;
  recurrence: string;
  scheduleLabel?: string;
  rewardAmount: number;
  isShared: boolean;
  configuredMembers?: string[];
  assignedMembers: string[];
  vikunjaLabel: string;
  active: boolean;
  createdAt: string;
  isAdHoc?: boolean;
  tasks?: { memberId: string; vikunjaTaskId: number; done: boolean }[];
}

export function memberTasksPath(memberId: string) {
  return `/api/tasks?memberId=${encodeURIComponent(memberId)}`;
}

export interface VikunjaTaskSimple {
  id: number;
  recurring?: boolean;
  title: string;
  description?: string;
  done: boolean;
  startDate?: string;
  dueDate?: string;
  createdAt?: string;
  priority: number;
  projectId: number;
  projectName?: string;
}

export interface ActivityDay {
  dateKey: string;
  memberId: string;
  memberName: string;
  kind: 'chore' | 'task';
  total: number;
  completed: number;
}

export interface OAuthPublicProvider {
  name: string;
  displayName: string;
}

export interface OAuthProvidersResponse {
  providers: OAuthPublicProvider[];
  allowLocalLogin: boolean;
}

export interface OAuthProviderConfig {
  id: string;
  name: string;
  displayName: string;
  providerType: 'authentik' | 'generic_oidc';
  clientId: string;
  issuerUrl: string;
  scopes: string;
  autoRegister: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  hasClientSecret: boolean;
}

export interface GatusStatus {
  total: number;
  healthy: number;
  unstable: number;
  failing: number;
  services: { name: string; group: string; status: 'healthy' | 'unstable' | 'failing' }[];
}

export interface SeerrStatus {
  total?: number;
  pending: number;
  approved: number;
  pendingItems: { title: string; mediaType: string; requestedBy: string }[];
}

export interface VikunjaStatus {
  total: number;
  overdue: number;
  dueToday: number;
  highPrio: number;
  tasks: VikunjaTaskSimple[];
}

export interface DashboardPayload {
  settings: Record<string, string>;
  accounts: AccountWithMember[];
  events: CalendarEvent[];
  choreTemplates: ChoreTemplate[];
  family: FamilyMember[];
  weather: WeatherData | null;
  briefing: DailyBriefing | null;
  gatus: GatusStatus | null;
  seerr: SeerrStatus | null;
  vikunja: VikunjaStatus | null;
  ai: { provider: string; available: boolean };
  errors: Record<string, string>;
}

export function immichAssetUrl(id: string, sourceId: string, size: 'preview' | 'thumbnail' = 'preview') {
  return `/api/immich/assets/${id}?source=${encodeURIComponent(sourceId)}&size=${size}`;
}

