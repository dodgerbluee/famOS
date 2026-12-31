import { applyTheme } from '../lib/theme';
import { rememberWallScreen } from '../lib/wallScreen';
import { createContext, useContext, useEffect, useRef, useState, useCallback, type ReactNode } from 'react';
import { api, ApiError, setUnauthorizedHandler } from '../api/client';
import { clearQueryCache, refreshQueryCache } from '../lib/query';

export interface AuthUser {
  memberId: string;
  name: string;
  role: 'admin' | 'parent' | 'kid' | 'kiosk';
  familyId: string;
  color: string;
  username: string;
  sessionId?: string;
  sessionType?: 'user' | 'kiosk';
  permissions: Record<string, boolean>;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  needsSetup: boolean;
  /** The server has not answered yet, so nobody knows who is signed in. */
  unreachable: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  setUser: (user: AuthUser | null) => void;
  refreshUser: () => void;
  hasPermission: (perm: string) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [unreachable, setUnreachable] = useState(false);

  const shown = useRef<string | null>(null);

  const assignUser = useCallback((next: AuthUser | null) => {
    const same = next !== null && next.memberId === shown.current;
    shown.current = next?.memberId ?? null;
    if (same) refreshQueryCache();
    else clearQueryCache();
    setUser(next);
    if (next) {
      setNeedsSetup(false);
      rememberWallScreen(next.role === 'kiosk');
      applyTheme();
    }
  }, []);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const check = async (attempt: number) => {
      try {
        const me = await api.get<AuthUser>('/api/auth/me').catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 401) return null;
          throw error;
        });
        const setup = me ? null : await api.get<{ needsSetup: boolean }>('/api/setup/status');
        if (stopped) return;
        if (me) assignUser(me);
        else setNeedsSetup(setup!.needsSetup);
        setUnreachable(false);
        setLoading(false);
      } catch {
        // A wall screen that starts before the server must wait for it, not ask to sign in.
        if (stopped) return;
        setUnreachable(true);
        timer = window.setTimeout(() => void check(attempt + 1), Math.min(15_000, 1_000 * 2 ** attempt));
      }
    };
    void check(0);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [assignUser]);

  const refreshUser = useCallback(() => {
    api.get<AuthUser>('/api/auth/me').then(assignUser).catch(() => { /* the next request that needs it will say so */ });
  }, [assignUser]);

  useEffect(() => {
    setUnauthorizedHandler(() => assignUser(null));
    return () => setUnauthorizedHandler(null);
  }, [assignUser]);

  const login = useCallback(async (username: string, password: string) => {
    const result = await api.post<AuthUser>('/api/auth/login', { username, password });
    const me = await api.get<AuthUser>('/api/auth/me');
    assignUser(me ?? result);
  }, [assignUser]);

  const logout = useCallback(async () => {
    await api.post('/api/auth/logout', {});
    assignUser(null);
    try {
      const s = await api.get<{ needsSetup: boolean }>('/api/setup/status');
      setNeedsSetup(s.needsSetup);
    } catch {
      setNeedsSetup(false);
    }
  }, [assignUser]);

  const hasPermission = useCallback((perm: string) => {
    if (!user) return false;
    return user.permissions?.[perm] ?? false;
  }, [user]);

  return (
    <AuthContext.Provider value={{ user, loading, needsSetup, unreachable, refreshUser, login, logout, setUser: assignUser, hasPermission }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
