export type UserRole = "admin" | "operator" | "viewer";

export type ApiTokenScope = "agent:read" | "agent:propose";

export interface UserRecord {
  id: string;
  username: string;
  passwordHash: string;
  role: UserRole;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PublicUser {
  id: string;
  username: string;
  role: UserRole;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SessionRecord {
  id: string;
  tokenHash: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string;
}

export interface ApiTokenRecord {
  id: string;
  name: string;
  tokenHash: string;
  tokenPrefix: string;
  scope: ApiTokenScope;
  createdBy: string;
  createdAt: string;
  expiresAt?: string;
  lastUsedAt?: string;
  revokedAt?: string;
}

export interface PublicApiToken {
  id: string;
  name: string;
  tokenPrefix: string;
  scope: ApiTokenScope;
  createdBy: string;
  createdAt: string;
  expiresAt?: string;
  lastUsedAt?: string;
  revokedAt?: string;
}

export type AuthPrincipal =
  | {
      kind: "user";
      userId: string;
      username: string;
      role: UserRole;
      sessionId: string;
    }
  | {
      kind: "token";
      tokenId: string;
      tokenName: string;
      scope: ApiTokenScope;
      createdBy: string;
    };

export interface AuthStatusResponse {
  initialized: boolean;
  authenticated: boolean;
  user: PublicUser | null;
}
