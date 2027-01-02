import { noteServerTime } from '../lib/serverClock';
import { toJpegFile } from '../lib/toJpeg';

const BASE_URL = import.meta.env.VITE_API_URL || '';

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

/** A refusal from the server. Anything else thrown means it could not be reached. */
export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, options?: RequestInit, timeoutMs = 10_000): Promise<T> {
  const ctrl = new AbortController();
  const timeout = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      ...options,
      headers: {
        ...(options?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
        ...options?.headers,
      },
      credentials: 'include',
      signal: options?.signal ?? ctrl.signal,
    });

    noteServerTime(res.headers.get('Date'));
    if (!res.ok) {
      if (res.status === 401 && !path.includes('/api/auth/') && !path.includes('/api/setup/') && !path.includes('/api/kiosks/')) {
        unauthorizedHandler?.();
        throw new ApiError('Session expired', 401);
      }
      const body = await res.json().catch(() => ({ error: res.statusText }));
      throw new ApiError(body.error || res.statusText || 'Something went wrong', res.status);
    }

    return res.json();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Horizon took too long to answer. Try again.');
    }
    if (err instanceof TypeError) throw new Error('Could not reach Horizon. Try again when it is back.');
    throw err;
  } finally {
    window.clearTimeout(timeout);
  }
}

/** A calendar account can take a while to accept a change. */
export const CALENDAR_TIMEOUT = 45_000;

export const api = {
  get: <T>(path: string) => request<T>(path),

  post: <T>(path: string, body: unknown, timeoutMs?: number) =>
    request<T>(path, { method: 'POST', body: JSON.stringify(body) }, timeoutMs),

  put: <T>(path: string, body: unknown, timeoutMs?: number) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body) }, timeoutMs),

  delete: <T>(path: string, timeoutMs?: number) =>
    request<T>(path, { method: 'DELETE' }, timeoutMs),

  upload: async (path: string, file: File, fieldName = 'photo'): Promise<{ url: string }> => {
    let jpeg: File;
    try {
      jpeg = await toJpegFile(file);
    } catch {
      throw new Error('Could not read this photo. Try a new picture, or a JPEG/PNG.');
    }
    const form = new FormData();
    form.append(fieldName, jpeg);
    return request<{ url: string }>(path, { method: 'POST', body: form }, 60_000);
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
  /** These three only come to people who manage the family. */
  email?: string;
  disabled?: boolean;
  singleSignOn?: boolean;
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
  /** Everyone in the family who can open Notes sees it. */
  shared: boolean;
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
  /** The calendars that have this day. */
  calendars?: { name: string; color: string }[];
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

export interface CashAccount {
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

export interface CashGoal {
  id: string;
  memberId: string;
  name: string;
  emoji: string;
  target: number;
}

export interface CashInsight {
  memberId: string;
  earnedThisWeek: number;
  spentThisWeek: number;
  lifetime: number;
  /** Oldest first; the last entry is the current seven days. */
  weeklyEarned: number[];
  choreStreak: number;
}

export interface CheckOffResult {
  status: string;
  payout?: { amount: number; balance: number };
  payoutFailed?: boolean;
}

export const REWARDS_PATH = '/api/rewards?active=true';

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
  /** The account that asked, which can be a wall screen. */
  requestedBy: string;
  rewardName: string;
  rewardCost: number;
  memberName: string;
  memberColor: string;
}

export interface CalendarSource {
  id: string;
  name: string;
  type: 'local' | 'caldav' | 'ics_url' | 'google_calendar';
  url: string;
  calendarName: string;
  username: string;
  color: string;
  syncIntervalMin: number;
  lastSyncedAt: string;
  /** What went wrong the last time, or empty. */
  lastError: string;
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
  sourceType?: string;
  /** False for events that only come in through a subscribed link. */
  editable?: boolean;
}

export interface AirQuality {
  aqi: number;
  level: string;
  pm25: number;
  pm10: number;
  dust: number;
}

export interface WeatherData {
  units?: 'imperial' | 'metric';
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
  fetchedAt: string;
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
  cashSummary: string;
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
  /** Days a daily chore is meant for, '0' is Sunday. Empty or missing is every day. */
  weekdays?: string;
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
  /** none, daily, weekly, biweekly, monthly, or custom for a schedule made in Vikunja. */
  repeat?: string;
  recurring?: boolean;
  title: string;
  description?: string;
  done: boolean;
  /** The day it was finished. */
  doneOn?: string;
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

/** One provider that someone can sign in with. */
export interface Connection {
  /** What the server calls it when it is disconnected. */
  provider: string;
  providerName: string;
  /** Off while an admin has the provider turned off. */
  enabled: boolean;
  /** Missing when it was connected before this was recorded. */
  connectedAt: string | null;
  lastUsedAt: string | null;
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
  /** How many people are connected to it. */
  connected: number;
  /** How many of them have no other way to sign in. */
  stranded: number;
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
  pendingItems: { id: number; title: string; mediaType: string; requestedBy: string }[];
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
  ai: { provider: string; available: boolean };
  errors: Record<string, string>;
}

export function immichAssetUrl(id: string, sourceId: string, size: 'preview' | 'thumbnail' = 'preview') {
  return `/api/immich/assets/${id}?source=${encodeURIComponent(sourceId)}&size=${size}`;
}

