import type { Service, HealthCheckResult } from "./service.ts";
import type { Incident, IncidentStatus } from "./incident.ts";
import type { AuditEntry } from "./operation.ts";
import type { UserRecord, SessionRecord, ApiTokenRecord } from "./auth.ts";
import type { N8nExecutionReview } from "./n8n.ts";

export interface ControlCenterRepository {
  listServices(): Service[];
  getServiceById(id: string): Service | null;
  saveService(service: Service): void;
  updateService(service: Service): void;
  deleteService(id: string): void;

  addHealthCheck(check: HealthCheckResult): void;
  getHealthChecks(serviceId: string, limit?: number): HealthCheckResult[];

  listIncidents(filter?: { serviceId?: string; status?: IncidentStatus }): Incident[];
  getIncidentById(id: string): Incident | null;
  saveIncident(incident: Incident): void;
  updateIncident(incident: Incident): void;

  addAuditEntry(entry: AuditEntry): void;
  listAuditEntries(filter?: { serviceId?: string }): AuditEntry[];

  setMonitorLink(monitorId: string, serviceId: string): void;
  getMonitorLinks(): Map<string, string>;

  saveN8nExecutionReview(review: N8nExecutionReview): void;
  deleteN8nExecutionReview(executionId: string): boolean;
  listN8nExecutionReviews(): Map<string, N8nExecutionReview>;

  countUsers(): number;
  listUsers(): UserRecord[];
  getUserById(id: string): UserRecord | null;
  getUserByUsername(username: string): UserRecord | null;
  saveUser(user: UserRecord): void;
  updateUser(user: UserRecord): void;
  deleteUser(id: string): void;

  saveSession(session: SessionRecord): void;
  getSessionByTokenHash(tokenHash: string): SessionRecord | null;
  touchSession(id: string, lastUsedAt: string): void;
  deleteSessionById(id: string): void;
  deleteSessionsByUserId(userId: string): void;
  deleteExpiredSessions(nowIso: string): void;

  saveApiToken(token: ApiTokenRecord): void;
  listApiTokens(): ApiTokenRecord[];
  getApiTokenById(id: string): ApiTokenRecord | null;
  getApiTokenByHash(tokenHash: string): ApiTokenRecord | null;
  touchApiToken(id: string, lastUsedAt: string): void;
  revokeApiToken(id: string, revokedAt: string): void;

  close(): void;
}
