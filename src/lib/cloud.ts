/**
 * Minimal Supabase client (Auth + one table) over plain fetch.
 * Table `libraries`: one row per user with the whole synced library as JSON.
 */

export interface CloudConfig {
  url: string;
  anonKey: string;
}

export interface Session {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // unix seconds
  userId: string;
  email: string;
}

export interface RemoteLibrary {
  data: unknown;
  updatedAt: string;
}

const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};

/**
 * Yarvi's own free Supabase project. The anon key is public by design: what each user
 * can read or change is limited by row-level security on the server.
 * A .env value overrides it (for a self-hosted copy).
 */
const BUILTIN_URL = "https://xirqdzmocftnayhnmjjh.supabase.co";
const BUILTIN_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhpcnFkem1vY2Z0bmF5aG5tampoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc3MTI3NDAsImV4cCI6MjExMzI4ODc0MH0.He4N_F21E_ZdqW63M9twaHKCGRCwKqCyjAoUgw9nPJA";

/** Built-in project (no setup needed). */
export function cloudConfig(): CloudConfig | null {
  const url = normalizeUrl(env.VITE_SUPABASE_URL || BUILTIN_URL);
  const anonKey = (env.VITE_SUPABASE_ANON_KEY || BUILTIN_KEY).trim();
  return url && anonKey ? { url, anonKey } : null;
}

export const cloudBuiltIn = () => true;

/**
 * Accepts whatever the user pasted and returns "https://<ref>.supabase.co":
 * - dashboard links: supabase.com/dashboard/project/<ref>/... -> https://<ref>.supabase.co
 * - "<ref>.supabase.co/rest/v1/..." -> https://<ref>.supabase.co
 * - a bare 20-letter project ref -> https://<ref>.supabase.co
 */
export function normalizeUrl(input: string): string {
  let u = input.trim().replace(/^["']|["']$/g, "");
  if (!u) return "";
  const dash = u.match(/supabase\.com\/dashboard\/project\/([a-z0-9]{10,40})/i);
  if (dash) return `https://${dash[1].toLowerCase()}.supabase.co`;
  if (/^[a-z0-9]{20}$/i.test(u)) return `https://${u.toLowerCase()}.supabase.co`;
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  try {
    const p = new URL(u);
    return `${p.protocol}//${p.host}`; // drop /rest/v1, /auth/v1, trailing slashes...
  } catch {
    return u.replace(/\/+$/, "");
  }
}

export function setCloudConfig(url: string, anonKey: string) {
  localStorage.setItem("nota-cloud-url", normalizeUrl(url));
  localStorage.setItem("nota-cloud-key", anonKey.trim());
}

function need(): CloudConfig {
  const c = cloudConfig();
  if (!c) throw new Error("Облако не настроено: укажите адрес и ключ Supabase в настройках");
  return c;
}

/**
 * Logins instead of e-mails: Supabase needs an e-mail, so a login is turned into a
 * technical address "<login>@users.yarvi.app" (non-latin logins are hex-encoded).
 * A real e-mail typed by the user is used as is.
 */
const LOGIN_DOMAIN = "users.yarvi.app";

export function loginToEmail(login: string): string {
  const l = login.trim();
  if (l.includes("@")) return l;
  const low = l.toLowerCase();
  if (/^[a-z0-9._-]+$/.test(low)) return `${low}@${LOGIN_DOMAIN}`;
  const hex = Array.from(new TextEncoder().encode(low), (b) => b.toString(16).padStart(2, "0")).join("");
  return `u-${hex}@${LOGIN_DOMAIN}`;
}

/** Shows "Love" for "love@users.yarvi.app" (a real e-mail stays as it is). */
export function displayLogin(email: string): string {
  const [local, domain] = email.split("@");
  if (domain !== LOGIN_DOMAIN) return email;
  if (local.startsWith("u-")) {
    const bytes = local.slice(2).match(/../g)?.map((h) => parseInt(h, 16)) ?? [];
    return new TextDecoder().decode(new Uint8Array(bytes));
  }
  return local;
}

/** Login rules: 3–32 chars, letters (any alphabet), digits, . _ - ; or a real e-mail. */
export function loginProblem(login: string): string | null {
  const l = login.trim();
  if (l.includes("@")) return null;
  if (l.length < 3) return "Логин — минимум 3 символа";
  if (l.length > 32) return "Логин — максимум 32 символа";
  if (!/^[\p{L}\p{N}._-]+$/u.test(l)) return "В логине можно буквы, цифры и . _ -";
  return null;
}

/**
 * Supabase requires at least 6 characters; Yarvi allows 5. The app always appends the
 * same fixed suffix before sending, so "Viola" reaches the server as "Viola#yarvi".
 * Applied on both sign-up and sign-in, so it's transparent to the user.
 */
export const MIN_PASSWORD = 5;
const PASSWORD_SUFFIX = "#yarvi";
const serverPassword = (pw: string) => pw + PASSWORD_SUFFIX;

/** Turns Supabase error payloads into readable Russian messages. */
function explain(status: number, body: Record<string, unknown>): string {
  const raw = String(body.error_description || body.msg || body.message || body.error || `HTTP ${status}`);
  const map: [RegExp, string][] = [
    [/invalid login credentials/i, "Неверный логин или пароль"],
    [/email not confirmed/i, "В Supabase включено подтверждение почты — выключите Authentication → Email → Confirm email"],
    [/user already registered|already been registered/i, "Такой логин уже занят — придумайте другой или войдите"],
    [/password should be at least/i, "Пароль слишком короткий (минимум 5 символов)"],
    [/unable to validate email|invalid email|email address .* is invalid/i, "Такой логин не подходит — попробуйте другой"],
    [/signups? not allowed|signup is disabled/i, "Регистрация выключена в настройках Supabase (Authentication → Sign In / Providers)"],
    [/rate limit/i, "Слишком много попыток, подождите минуту"],
  ];
  for (const [re, ru] of map) if (re.test(raw)) return ru;
  return raw;
}

async function call<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const c = need();
  const headers = new Headers(init.headers);
  headers.set("apikey", c.anonKey);
  // New Supabase keys ("sb_publishable_...") go only in "apikey"; the old JWT anon key
  // may also be sent as a Bearer token. A signed-in user's token always is.
  const bearer = init.token ?? (c.anonKey.startsWith("eyJ") ? c.anonKey : "");
  if (bearer) headers.set("Authorization", `Bearer ${bearer}`);
  if (init.body) headers.set("Content-Type", "application/json");
  let res: Response;
  try {
    res = await fetch(`${c.url}${path}`, { ...init, headers });
  } catch {
    throw new Error("Нет связи с облаком");
  }
  const text = await res.text();
  let body: Record<string, unknown> = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      // an HTML page instead of the API: wrong address
      throw new Error(
        `По адресу ${c.url} не сервер Supabase. Нужен Project URL вида https://xxxx.supabase.co (Project Settings → API), а не ссылка из адресной строки браузера.`,
      );
    }
  }
  if (!res.ok) throw new Error(explain(res.status, body));
  return body as unknown as T;
}

interface AuthResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: { id: string; email: string };
  id?: string;
}

function toSession(r: AuthResponse): Session | null {
  if (!r.access_token || !r.refresh_token || !r.user) return null;
  return {
    accessToken: r.access_token,
    refreshToken: r.refresh_token,
    expiresAt: Math.floor(Date.now() / 1000) + (r.expires_in ?? 3600),
    userId: r.user.id,
    email: r.user.email,
  };
}

export async function signIn(email: string, password: string): Promise<Session> {
  const r = await call<AuthResponse>("/auth/v1/token?grant_type=password", {
    method: "POST",
    body: JSON.stringify({ email: loginToEmail(email), password: serverPassword(password) }),
  });
  const s = toSession(r);
  if (!s) throw new Error("Облако не выдало сессию");
  return s;
}

/** Returns null when the project requires e-mail confirmation first. */
export async function signUp(email: string, password: string): Promise<Session | null> {
  const r = await call<AuthResponse>("/auth/v1/signup", {
    method: "POST",
    body: JSON.stringify({ email: loginToEmail(email), password: serverPassword(password) }),
  });
  return toSession(r);
}

export async function refresh(s: Session): Promise<Session> {
  const r = await call<AuthResponse>("/auth/v1/token?grant_type=refresh_token", {
    method: "POST",
    body: JSON.stringify({ refresh_token: s.refreshToken }),
  });
  const n = toSession(r);
  if (!n) throw new Error("Сессия истекла — войдите снова");
  return n;
}

export async function signOut(s: Session) {
  await call("/auth/v1/logout", { method: "POST", token: s.accessToken }).catch(() => {});
}

export async function pullLibrary(s: Session): Promise<RemoteLibrary | null> {
  const rows = await call<{ data: unknown; updated_at: string }[]>(
    `/rest/v1/libraries?select=data,updated_at&user_id=eq.${s.userId}`,
    { token: s.accessToken },
  );
  return rows[0] ? { data: rows[0].data, updatedAt: rows[0].updated_at } : null;
}

export async function pushLibrary(s: Session, data: unknown): Promise<string> {
  const updatedAt = new Date().toISOString();
  await call("/rest/v1/libraries?on_conflict=user_id", {
    method: "POST",
    token: s.accessToken,
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ user_id: s.userId, data, updated_at: updatedAt }),
  });
  return updatedAt;
}
