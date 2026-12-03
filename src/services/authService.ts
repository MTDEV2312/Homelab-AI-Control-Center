import crypto from "node:crypto";
import type { ControlCenterRepository } from "../interfaces/repository.ts";
import type {
  ApiTokenRecord,
  ApiTokenScope,
  AuthPrincipal,
  PublicApiToken,
  PublicUser,
  SessionRecord,
  UserRecord,
  UserRole,
} from "../interfaces/auth.ts";

export const SESSION_COOKIE_NAME = "hacc_session";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const DUMMY_SALT = Buffer.from("00112233445566778899aabbccddeeff", "hex");

const ALLOWED_ROLES: UserRole[] = ["admin", "operator", "viewer"];
const ALLOWED_SCOPES: ApiTokenScope[] = ["agent:read", "agent:propose"];

export interface AuthServiceOptions {
  repository?: ControlCenterRepository;
  sessionTtlHours?: number;
  bootstrapAdmin?: { username: string; password: string };
  cookieSecure?: boolean;
  maxLoginAttempts?: number;
  loginWindowMs?: number;
}

export type AuthResult<T> = T | { error: string; code: number };

export function hashToken(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString("hex")}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    return false;
  }
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];
  if (!n || !r || !p || !salt || !expectedHex) {
    return false;
  }
  const expected = Buffer.from(expectedHex, "hex");
  const actual = crypto.scryptSync(password, salt, expected.length, { N: n, r, p });
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;

  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function buildSessionCookie(
  token: string,
  options: { maxAgeSec: number; secure: boolean }
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSec))}`,
  ];
  if (options.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildClearSessionCookie(secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    "Max-Age=0",
  ];
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    disabled: user.disabled,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

export function toPublicApiToken(token: ApiTokenRecord): PublicApiToken {
  return {
    id: token.id,
    name: token.name,
    tokenPrefix: token.tokenPrefix,
    scope: token.scope,
    createdBy: token.createdBy,
    createdAt: token.createdAt,
    ...(token.expiresAt ? { expiresAt: token.expiresAt } : {}),
    ...(token.lastUsedAt ? { lastUsedAt: token.lastUsedAt } : {}),
    ...(token.revokedAt ? { revokedAt: token.revokedAt } : {}),
  };
}

function normalizeUsername(raw: string): string | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized.length < 3 || normalized.length > 64) {
    return null;
  }
  if (/[\s\u0000-\u001f]/.test(normalized)) {
    return null;
  }
  return normalized;
}

export class AuthService {
  private repository?: ControlCenterRepository;
  private users: Map<string, UserRecord> = new Map();
  private sessionsByHash: Map<string, SessionRecord> = new Map();
  private tokensById: Map<string, ApiTokenRecord> = new Map();
  private failedAttempts: Map<string, number[]> = new Map();
  private sessionTtlMs: number;
  private cookieSecure: boolean;
  private maxLoginAttempts: number;
  private loginWindowMs: number;

  constructor(options: AuthServiceOptions = {}) {
    this.repository = options.repository;
    const ttlHours =
      options.sessionTtlHours && options.sessionTtlHours > 0 ? options.sessionTtlHours : 24;
    this.sessionTtlMs = ttlHours * 60 * 60 * 1000;
    this.cookieSecure = Boolean(options.cookieSecure);
    this.maxLoginAttempts =
      options.maxLoginAttempts && options.maxLoginAttempts > 0 ? options.maxLoginAttempts : 10;
    this.loginWindowMs =
      options.loginWindowMs && options.loginWindowMs > 0 ? options.loginWindowMs : 15 * 60 * 1000;

    if (options.bootstrapAdmin) {
      this.bootstrapInitialAdmin(options.bootstrapAdmin.username, options.bootstrapAdmin.password);
    }
  }

  getCookieSecure(): boolean {
    return this.cookieSecure;
  }

  getSessionMaxAgeSec(): number {
    return Math.floor(this.sessionTtlMs / 1000);
  }

  private countUsers(): number {
    return this.repository ? this.repository.countUsers() : this.users.size;
  }

  private getUserByUsername(username: string): UserRecord | null {
    if (this.repository) {
      return this.repository.getUserByUsername(username);
    }
    for (const user of this.users.values()) {
      if (user.username === username) return user;
    }
    return null;
  }

  private getUserById(id: string): UserRecord | null {
    if (this.repository) {
      return this.repository.getUserById(id);
    }
    return this.users.get(id) ?? null;
  }

  private listUserRecords(): UserRecord[] {
    if (this.repository) {
      return this.repository.listUsers();
    }
    return Array.from(this.users.values());
  }

  private saveUserRecord(user: UserRecord): void {
    if (this.repository) {
      this.repository.saveUser(user);
    } else {
      this.users.set(user.id, user);
    }
  }

  private updateUserRecord(user: UserRecord): void {
    if (this.repository) {
      this.repository.updateUser(user);
    } else {
      this.users.set(user.id, user);
    }
  }

  private deleteUserRecord(id: string): void {
    if (this.repository) {
      this.repository.deleteUser(id);
    } else {
      this.users.delete(id);
      for (const [hash, session] of this.sessionsByHash.entries()) {
        if (session.userId === id) {
          this.sessionsByHash.delete(hash);
        }
      }
      for (const [tokenId, token] of this.tokensById.entries()) {
        if (token.createdBy === id) {
          this.tokensById.delete(tokenId);
        }
      }
    }
  }

  private deleteSessionsForUser(userId: string): void {
    if (this.repository) {
      this.repository.deleteSessionsByUserId(userId);
      return;
    }
    for (const [hash, session] of this.sessionsByHash.entries()) {
      if (session.userId === userId) {
        this.sessionsByHash.delete(hash);
      }
    }
  }

  private pruneExpiredSessions(nowIso: string): void {
    if (this.repository) {
      this.repository.deleteExpiredSessions(nowIso);
      return;
    }
    const nowMs = Date.parse(nowIso);
    for (const [hash, session] of this.sessionsByHash.entries()) {
      if (Date.parse(session.expiresAt) <= nowMs) {
        this.sessionsByHash.delete(hash);
      }
    }
  }

  private createSessionForUser(userId: string): { rawToken: string; expiresAt: string } {
    const now = new Date();
    const nowIso = now.toISOString();
    this.pruneExpiredSessions(nowIso);

    const rawToken = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(now.getTime() + this.sessionTtlMs).toISOString();
    const record: SessionRecord = {
      id: crypto.randomUUID(),
      tokenHash: hashToken(rawToken),
      userId,
      createdAt: nowIso,
      expiresAt,
      lastUsedAt: nowIso,
    };

    if (this.repository) {
      this.repository.saveSession(record);
    } else {
      this.sessionsByHash.set(record.tokenHash, record);
    }

    return { rawToken, expiresAt };
  }

  private countActiveAdmins(): number {
    return this.listUserRecords().filter((u) => u.role === "admin" && !u.disabled).length;
  }

  private isRateLimited(clientKey: string, nowMs: number): boolean {
    const attempts = this.failedAttempts.get(clientKey);
    if (!attempts || attempts.length === 0) return false;
    const recent = attempts.filter((ts) => nowMs - ts < this.loginWindowMs);
    if (recent.length === 0) {
      this.failedAttempts.delete(clientKey);
      return false;
    }
    this.failedAttempts.set(clientKey, recent);
    return recent.length >= this.maxLoginAttempts;
  }

  private recordFailedAttempt(clientKey: string, nowMs: number): void {
    const existing = this.failedAttempts.get(clientKey) ?? [];
    const recent = existing.filter((ts) => nowMs - ts < this.loginWindowMs);
    recent.push(nowMs);
    this.failedAttempts.set(clientKey, recent);
  }

  private bootstrapInitialAdmin(username: string, password: string): void {
    if (this.countUsers() > 0) {
      return;
    }
    const normalized = normalizeUsername(username);
    if (!normalized || password.length < 8) {
      return;
    }
    const nowIso = new Date().toISOString();
    this.saveUserRecord({
      id: crypto.randomUUID(),
      username: normalized,
      passwordHash: hashPassword(password),
      role: "admin",
      disabled: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  isInitialized(): boolean {
    return this.countUsers() > 0;
  }

  setupInitialAdmin(
    username: string,
    password: string
  ): AuthResult<{ user: PublicUser; sessionToken: string; expiresAt: string }> {
    if (this.isInitialized()) {
      return { error: "Control Center is already initialized", code: 409 };
    }

    const normalized = normalizeUsername(username);
    if (!normalized) {
      return { error: "Username must be 3–64 characters without spaces", code: 400 };
    }
    if (typeof password !== "string" || password.length < 8) {
      return { error: "Password must be at least 8 characters", code: 400 };
    }

    const nowIso = new Date().toISOString();
    const user: UserRecord = {
      id: crypto.randomUUID(),
      username: normalized,
      passwordHash: hashPassword(password),
      role: "admin",
      disabled: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.saveUserRecord(user);

    const { rawToken, expiresAt } = this.createSessionForUser(user.id);
    return {
      user: toPublicUser(user),
      sessionToken: rawToken,
      expiresAt,
    };
  }

  login(
    username: string,
    password: string,
    clientKey = "default"
  ): AuthResult<{ user: PublicUser; sessionToken: string; expiresAt: string }> {
    const nowMs = Date.now();
    if (this.isRateLimited(clientKey, nowMs)) {
      return { error: "Too many failed login attempts. Try again later.", code: 429 };
    }

    const normalized = normalizeUsername(username);
    const user = normalized ? this.getUserByUsername(normalized) : null;

    if (!user) {
      // Mitigate username enumeration via timing side-channel.
      crypto.scryptSync(password || "", DUMMY_SALT, SCRYPT_KEYLEN, {
        N: SCRYPT_N,
        r: SCRYPT_R,
        p: SCRYPT_P,
      });
      this.recordFailedAttempt(clientKey, nowMs);
      return { error: "Invalid username or password", code: 401 };
    }

    if (!verifyPassword(password, user.passwordHash)) {
      this.recordFailedAttempt(clientKey, nowMs);
      return { error: "Invalid username or password", code: 401 };
    }

    if (user.disabled) {
      this.recordFailedAttempt(clientKey, nowMs);
      return { error: "Account is disabled", code: 403 };
    }

    this.failedAttempts.delete(clientKey);
    const { rawToken, expiresAt } = this.createSessionForUser(user.id);
    return {
      user: toPublicUser(user),
      sessionToken: rawToken,
      expiresAt,
    };
  }

  logout(rawSessionToken: string | undefined): void {
    if (!rawSessionToken) return;
    const tokenHash = hashToken(rawSessionToken);
    if (this.repository) {
      const session = this.repository.getSessionByTokenHash(tokenHash);
      if (session) {
        this.repository.deleteSessionById(session.id);
      }
      return;
    }
    this.sessionsByHash.delete(tokenHash);
  }

  authenticateSessionToken(rawToken: string): AuthPrincipal | null {
    if (!rawToken) return null;
    const tokenHash = hashToken(rawToken);
    const session = this.repository
      ? this.repository.getSessionByTokenHash(tokenHash)
      : this.sessionsByHash.get(tokenHash) ?? null;
    if (!session) return null;

    const nowMs = Date.now();
    if (Date.parse(session.expiresAt) <= nowMs) {
      if (this.repository) {
        this.repository.deleteSessionById(session.id);
      } else {
        this.sessionsByHash.delete(tokenHash);
      }
      return null;
    }

    const user = this.getUserById(session.userId);
    if (!user || user.disabled) {
      return null;
    }

    const nowIso = new Date(nowMs).toISOString();
    if (this.repository) {
      this.repository.touchSession(session.id, nowIso);
    } else {
      session.lastUsedAt = nowIso;
    }

    return {
      kind: "user",
      userId: user.id,
      username: user.username,
      role: user.role,
      sessionId: session.id,
    };
  }

  authenticateBearerToken(rawToken: string): AuthPrincipal | null {
    if (!rawToken) return null;
    const tokenHash = hashToken(rawToken);
    let token: ApiTokenRecord | null = null;
    if (this.repository) {
      token = this.repository.getApiTokenByHash(tokenHash);
    } else {
      for (const candidate of this.tokensById.values()) {
        if (candidate.tokenHash === tokenHash) {
          token = candidate;
          break;
        }
      }
    }

    if (!token || token.revokedAt) {
      return null;
    }

    const nowMs = Date.now();
    if (token.expiresAt && Date.parse(token.expiresAt) <= nowMs) {
      return null;
    }

    const creator = this.getUserById(token.createdBy);
    if (!creator || creator.disabled) {
      return null;
    }

    const nowIso = new Date(nowMs).toISOString();
    if (this.repository) {
      this.repository.touchApiToken(token.id, nowIso);
    } else {
      token.lastUsedAt = nowIso;
    }

    return {
      kind: "token",
      tokenId: token.id,
      tokenName: token.name,
      scope: token.scope,
      createdBy: token.createdBy,
    };
  }

  getPublicUserById(userId: string): PublicUser | null {
    const user = this.getUserById(userId);
    return user ? toPublicUser(user) : null;
  }

  listUsers(): PublicUser[] {
    return this.listUserRecords().map(toPublicUser);
  }

  createUser(input: {
    username: string;
    password: string;
    role: UserRole;
  }): AuthResult<{ user: PublicUser }> {
    const normalized = normalizeUsername(input.username);
    if (!normalized) {
      return { error: "Username must be 3–64 characters without spaces", code: 400 };
    }
    if (typeof input.password !== "string" || input.password.length < 8) {
      return { error: "Password must be at least 8 characters", code: 400 };
    }
    if (!ALLOWED_ROLES.includes(input.role)) {
      return { error: `Invalid role: ${input.role}`, code: 400 };
    }
    if (this.getUserByUsername(normalized)) {
      return { error: `User ${normalized} already exists`, code: 409 };
    }

    const nowIso = new Date().toISOString();
    const user: UserRecord = {
      id: crypto.randomUUID(),
      username: normalized,
      passwordHash: hashPassword(input.password),
      role: input.role,
      disabled: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.saveUserRecord(user);
    return { user: toPublicUser(user) };
  }

  updateUser(
    id: string,
    input: { role?: UserRole; disabled?: boolean; password?: string }
  ): AuthResult<{ user: PublicUser }> {
    const existing = this.getUserById(id);
    if (!existing) {
      return { error: "User not found", code: 404 };
    }

    if (input.role !== undefined && !ALLOWED_ROLES.includes(input.role)) {
      return { error: `Invalid role: ${input.role}`, code: 400 };
    }
    if (input.password !== undefined && (typeof input.password !== "string" || input.password.length < 8)) {
      return { error: "Password must be at least 8 characters", code: 400 };
    }

    const nextRole = input.role ?? existing.role;
    const nextDisabled = input.disabled ?? existing.disabled;
    const isActiveAdmin = existing.role === "admin" && !existing.disabled;
    const remainsActiveAdmin = nextRole === "admin" && !nextDisabled;

    if (isActiveAdmin && !remainsActiveAdmin && this.countActiveAdmins() <= 1) {
      return { error: "Cannot demote or disable the last active admin", code: 400 };
    }

    const updated: UserRecord = {
      ...existing,
      role: nextRole,
      disabled: nextDisabled,
      passwordHash: input.password !== undefined ? hashPassword(input.password) : existing.passwordHash,
      updatedAt: new Date().toISOString(),
    };
    this.updateUserRecord(updated);

    if (input.disabled === true || input.password !== undefined) {
      this.deleteSessionsForUser(existing.id);
    }

    return { user: toPublicUser(updated) };
  }

  deleteUser(id: string, actorUserId: string): AuthResult<{ ok: true }> {
    if (id === actorUserId) {
      return { error: "Cannot delete your own active account", code: 400 };
    }
    const existing = this.getUserById(id);
    if (!existing) {
      return { error: "User not found", code: 404 };
    }
    if (existing.role === "admin" && !existing.disabled && this.countActiveAdmins() <= 1) {
      return { error: "Cannot delete the last active admin", code: 400 };
    }

    this.deleteUserRecord(id);
    return { ok: true };
  }

  listApiTokens(): PublicApiToken[] {
    const records = this.repository
      ? this.repository.listApiTokens()
      : Array.from(this.tokensById.values());
    return records.map(toPublicApiToken);
  }

  createApiToken(input: {
    name: string;
    scope: ApiTokenScope;
    createdBy: string;
    expiresInDays?: number;
  }): AuthResult<{ token: PublicApiToken; plaintextToken: string }> {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 64) {
      return { error: "Token name must be 1–64 characters", code: 400 };
    }
    if (!ALLOWED_SCOPES.includes(input.scope)) {
      return { error: `Invalid scope: ${input.scope}`, code: 400 };
    }
    if (
      input.expiresInDays !== undefined &&
      (!Number.isFinite(input.expiresInDays) || input.expiresInDays <= 0)
    ) {
      return { error: "expiresInDays must be a positive number", code: 400 };
    }

    const plaintextToken = `hacc_${crypto.randomBytes(32).toString("hex")}`;
    const now = new Date();
    const expiresAt = input.expiresInDays
      ? new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000).toISOString()
      : undefined;

    const record: ApiTokenRecord = {
      id: crypto.randomUUID(),
      name,
      tokenHash: hashToken(plaintextToken),
      tokenPrefix: plaintextToken.slice(0, 12),
      scope: input.scope,
      createdBy: input.createdBy,
      createdAt: now.toISOString(),
      ...(expiresAt ? { expiresAt } : {}),
    };

    if (this.repository) {
      this.repository.saveApiToken(record);
    } else {
      this.tokensById.set(record.id, record);
    }

    return {
      token: toPublicApiToken(record),
      plaintextToken,
    };
  }

  revokeApiToken(id: string): AuthResult<{ token: PublicApiToken }> {
    const existing = this.repository
      ? this.repository.getApiTokenById(id)
      : this.tokensById.get(id) ?? null;
    if (!existing) {
      return { error: "API token not found", code: 404 };
    }

    const revokedAt = existing.revokedAt ?? new Date().toISOString();
    if (!existing.revokedAt) {
      if (this.repository) {
        this.repository.revokeApiToken(id, revokedAt);
      } else {
        existing.revokedAt = revokedAt;
      }
    }

    return {
      token: toPublicApiToken({ ...existing, revokedAt }),
    };
  }
}
