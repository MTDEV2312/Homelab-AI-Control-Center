import type { IncomingHttpHeaders } from "node:http";
import type { AuthPrincipal } from "../interfaces/auth.ts";
import type { RiskLevel } from "../interfaces/operation.ts";

export function isHumanUser(
  principal: AuthPrincipal | null | undefined
): principal is Extract<AuthPrincipal, { kind: "user" }> {
  return Boolean(principal && principal.kind === "user");
}

export function isAdmin(principal: AuthPrincipal | null | undefined): boolean {
  return isHumanUser(principal) && principal.role === "admin";
}

export function isOperatorOrAdmin(principal: AuthPrincipal | null | undefined): boolean {
  return isHumanUser(principal) && (principal.role === "admin" || principal.role === "operator");
}

export function canRequestRiskLevel(
  principal: AuthPrincipal | null | undefined,
  riskLevel: RiskLevel
): boolean {
  if (!principal) return false;
  if (principal.kind === "token") {
    return principal.scope === "agent:propose";
  }
  if (riskLevel === "L2") {
    return principal.role === "operator" || principal.role === "admin";
  }
  return principal.role === "admin";
}

export function canConfirmRiskLevel(
  principal: AuthPrincipal | null | undefined,
  riskLevel: RiskLevel
): boolean {
  if (!isHumanUser(principal)) {
    return false;
  }
  if (riskLevel === "L2") {
    return principal.role === "operator" || principal.role === "admin";
  }
  return principal.role === "admin";
}

export function canProposeViaMcp(principal: AuthPrincipal | null | undefined): boolean {
  if (!principal) return false;
  if (principal.kind === "token") {
    return principal.scope === "agent:propose";
  }
  return principal.role === "operator" || principal.role === "admin";
}

export function actorNameFromPrincipal(
  principal: AuthPrincipal | null | undefined,
  fallback = "admin"
): string {
  if (!principal) return fallback;
  return principal.kind === "token" ? `mcp:${principal.tokenName}` : principal.username;
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") {
    const first = value.split(",")[0]?.trim();
    return first || undefined;
  }
  if (Array.isArray(value) && value.length > 0) {
    return firstHeaderValue(value[0]);
  }
  return undefined;
}

export function verifyCsrfHeaders(headers: IncomingHttpHeaders): boolean {
  const secFetchSite = firstHeaderValue(headers["sec-fetch-site"]);
  if (secFetchSite && secFetchSite.toLowerCase() === "cross-site") {
    return false;
  }

  const origin = firstHeaderValue(headers.origin);
  if (!origin) {
    return true;
  }

  const expectedHost =
    firstHeaderValue(headers["x-forwarded-host"]) ?? firstHeaderValue(headers.host);
  if (!expectedHost) {
    return false;
  }

  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host.toLowerCase() === expectedHost.toLowerCase();
  } catch {
    return false;
  }
}
