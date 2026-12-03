<template>
  <section class="access-control-panel" aria-labelledby="access-control-heading">
    <div class="panel-header">
      <h2 id="access-control-heading">Access Control &amp; MCP Tokens</h2>
      <button type="button" class="close-btn" aria-label="Close Access Control" @click="emit('close')">
        ✕
      </button>
    </div>

    <p v-if="error" class="panel-error" role="alert" aria-live="assertive">
      {{ error }}
    </p>

    <div class="access-grid">
      <!-- Users Management -->
      <section class="access-section" aria-labelledby="users-section-heading">
        <h3 id="users-section-heading">Users</h3>

        <ul class="entity-list">
          <li v-for="user in users" :key="user.id" class="entity-item">
            <div class="entity-main">
              <strong>{{ user.username }}</strong>
              <span class="role-badge" :class="user.role">{{ user.role }}</span>
              <span v-if="user.disabled" class="status-badge disabled">disabled</span>
              <span v-else class="status-badge active">active</span>
            </div>
            <div class="entity-actions">
              <label :for="`role-${user.id}`" class="visually-hidden">
                Role for {{ user.username }}
              </label>
              <select
                :id="`role-${user.id}`"
                :value="user.role"
                :disabled="loading"
                @change="(e) => emit('updateUser', user.id, { role: (e.target as HTMLSelectElement).value as UserRole })"
              >
                <option value="viewer">viewer</option>
                <option value="operator">operator</option>
                <option value="admin">admin</option>
              </select>
              <button
                type="button"
                class="btn-secondary"
                :disabled="loading"
                @click="emit('updateUser', user.id, { disabled: !user.disabled })"
              >
                {{ user.disabled ? "Enable" : "Disable" }}
              </button>
              <button
                type="button"
                class="btn-danger"
                :disabled="loading || user.id === currentUserId"
                @click="emit('deleteUser', user.id)"
              >
                Delete
              </button>
            </div>
          </li>
        </ul>

        <form
          method="post"
          action="/api/auth/users"
          class="access-form"
          aria-labelledby="create-user-heading"
          @submit.prevent="handleCreateUser"
        >
          <h4 id="create-user-heading">Add User</h4>

          <div class="form-group">
            <label for="new-user-username">
              Username <span aria-hidden="true">*</span>
            </label>
            <input
              id="new-user-username"
              v-model="userForm.username"
              name="username"
              type="text"
              autocomplete="username"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              minlength="3"
              maxlength="64"
              required
            />
          </div>

          <div class="form-group">
            <label for="new-user-password">
              Password <span aria-hidden="true">*</span>
            </label>
            <input
              id="new-user-password"
              v-model="userForm.password"
              name="password"
              type="password"
              autocomplete="new-password"
              minlength="8"
              required
            />
            <span class="field-hint">Minimum 8 characters.</span>
          </div>

          <fieldset class="radio-fieldset">
            <legend>Role</legend>
            <label class="radio-option" for="new-role-viewer">
              <input
                id="new-role-viewer"
                v-model="userForm.role"
                type="radio"
                name="role"
                value="viewer"
              />
              <span>viewer (L0–L1 read-only)</span>
            </label>
            <label class="radio-option" for="new-role-operator">
              <input
                id="new-role-operator"
                v-model="userForm.role"
                type="radio"
                name="role"
                value="operator"
              />
              <span>operator (L2 start/restart + incidents)</span>
            </label>
            <label class="radio-option" for="new-role-admin">
              <input
                id="new-role-admin"
                v-model="userForm.role"
                type="radio"
                name="role"
                value="admin"
              />
              <span>admin (Full L0–L3 + access control)</span>
            </label>
          </fieldset>

          <button type="submit" class="btn-primary" :disabled="loading">
            Create User
          </button>
        </form>
      </section>

      <!-- MCP API Tokens -->
      <section class="access-section" aria-labelledby="tokens-section-heading">
        <h3 id="tokens-section-heading">MCP API Tokens</h3>

        <div v-if="newlyCreatedToken" class="token-reveal" role="status" aria-live="polite">
          <p class="token-warning">
            Copy this token now — it will not be shown again:
          </p>
          <code class="token-plaintext">{{ newlyCreatedToken }}</code>
          <div class="token-reveal-actions">
            <button type="button" class="btn-secondary" @click="copyToken">
              {{ copied ? "Copied" : "Copy Token" }}
            </button>
            <button type="button" class="btn-secondary" @click="emit('dismissToken')">
              Dismiss
            </button>
          </div>
        </div>

        <ul class="entity-list">
          <li v-for="token in tokens" :key="token.id" class="entity-item">
            <div class="entity-main">
              <strong>{{ token.name }}</strong>
              <code class="token-prefix">{{ token.tokenPrefix }}…</code>
              <span class="scope-badge">{{ token.scope }}</span>
              <span v-if="token.revokedAt" class="status-badge disabled">revoked</span>
              <span v-else class="status-badge active">active</span>
            </div>
            <div class="entity-actions">
              <button
                v-if="!token.revokedAt"
                type="button"
                class="btn-danger"
                :disabled="loading"
                @click="emit('revokeToken', token.id)"
              >
                Revoke
              </button>
            </div>
          </li>
        </ul>

        <form
          method="post"
          action="/api/auth/tokens"
          class="access-form"
          aria-labelledby="create-token-heading"
          @submit.prevent="handleCreateToken"
        >
          <h4 id="create-token-heading">Generate MCP Token</h4>

          <div class="form-group">
            <label for="new-token-name">
              Token Name <span aria-hidden="true">*</span>
            </label>
            <input
              id="new-token-name"
              v-model="tokenForm.name"
              name="tokenName"
              type="text"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              maxlength="64"
              required
            />
          </div>

          <fieldset class="radio-fieldset">
            <legend>Scope</legend>
            <label class="radio-option" for="token-scope-read">
              <input
                id="token-scope-read"
                v-model="tokenForm.scope"
                type="radio"
                name="scope"
                value="agent:read"
              />
              <span>agent:read (read-only tools)</span>
            </label>
            <label class="radio-option" for="token-scope-propose">
              <input
                id="token-scope-propose"
                v-model="tokenForm.scope"
                type="radio"
                name="scope"
                value="agent:propose"
              />
              <span>agent:propose (read + propose L2/L3 pending ops)</span>
            </label>
          </fieldset>

          <button type="submit" class="btn-primary" :disabled="loading">
            Generate Token
          </button>
        </form>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import type { ApiTokenScope, PublicApiToken, PublicUser, UserRole } from "../interfaces/auth.ts";

const props = withDefaults(
  defineProps<{
    users?: PublicUser[];
    tokens?: PublicApiToken[];
    currentUserId: string;
    newlyCreatedToken?: string | null;
    loading?: boolean;
    error?: string | null;
  }>(),
  {
    users: () => [],
    tokens: () => [],
    newlyCreatedToken: null,
    loading: false,
    error: null,
  }
);

const emit = defineEmits<{
  (e: "createUser", payload: { username: string; password: string; role: UserRole }): void;
  (e: "updateUser", id: string, payload: { role?: UserRole; disabled?: boolean }): void;
  (e: "deleteUser", id: string): void;
  (e: "createToken", payload: { name: string; scope: ApiTokenScope }): void;
  (e: "revokeToken", id: string): void;
  (e: "dismissToken"): void;
  (e: "close"): void;
}>();

const userForm = ref<{ username: string; password: string; role: UserRole }>({
  username: "",
  password: "",
  role: "operator",
});

const tokenForm = ref<{ name: string; scope: ApiTokenScope }>({
  name: "",
  scope: "agent:read",
});

const copied = ref(false);

function handleCreateUser() {
  emit("createUser", {
    username: userForm.value.username.trim(),
    password: userForm.value.password,
    role: userForm.value.role,
  });
  userForm.value.username = "";
  userForm.value.password = "";
}

function handleCreateToken() {
  emit("createToken", {
    name: tokenForm.value.name.trim(),
    scope: tokenForm.value.scope,
  });
  tokenForm.value.name = "";
}

async function copyToken() {
  if (!props.newlyCreatedToken) return;
  try {
    await navigator.clipboard?.writeText(props.newlyCreatedToken);
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 2000);
  } catch {
    copied.value = false;
  }
}
</script>

<style scoped>
.access-control-panel {
  background: #1e293b;
  border: 1px solid #3b82f6;
  border-radius: 8px;
  padding: 1.25rem;
  margin: 1.25rem 0;
}

.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1rem;
}

.panel-header h2 {
  margin: 0;
  font-size: 1.25rem;
}

.panel-error {
  margin: 0 0 1rem 0;
  padding: 0.65rem 0.9rem;
  border-radius: 6px;
  background: #7f1d1d;
  border: 1px solid #dc2626;
  color: #fecaca;
}

.access-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 1.25rem;
}

.access-section {
  background: #0f172a;
  border: 1px solid #334155;
  border-radius: 8px;
  padding: 1rem;
}

.access-section h3 {
  margin: 0 0 0.75rem 0;
  font-size: 1.05rem;
}

.entity-list {
  list-style: none;
  padding: 0;
  margin: 0 0 1rem 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.entity-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
  background: #1e293b;
  border: 1px solid #334155;
  border-radius: 6px;
  padding: 0.55rem 0.75rem;
}

.entity-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.entity-actions {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}

.role-badge,
.scope-badge,
.status-badge {
  padding: 0.15rem 0.45rem;
  border-radius: 4px;
  font-size: 0.75rem;
  font-weight: 600;
  background: #334155;
  color: #e2e8f0;
}

.role-badge.admin {
  background: #78350f;
  color: #fde68a;
}

.status-badge.active {
  background: #064e3b;
  color: #6ee7b7;
}

.status-badge.disabled {
  background: #7f1d1d;
  color: #fca5a5;
}

.token-prefix {
  font-size: 0.8rem;
  color: #93c5fd;
}

.token-reveal {
  background: #064e3b;
  border: 1px solid #059669;
  border-radius: 6px;
  padding: 0.75rem;
  margin-bottom: 1rem;
}

.token-warning {
  margin: 0 0 0.4rem 0;
  font-size: 0.85rem;
  color: #a7f3d0;
  font-weight: 600;
}

.token-plaintext {
  display: block;
  word-break: break-all;
  padding: 0.5rem;
  background: #0f172a;
  color: #f8fafc;
  border-radius: 4px;
  margin-bottom: 0.6rem;
}

.token-reveal-actions {
  display: flex;
  gap: 0.5rem;
}

.access-form {
  border-top: 1px solid #334155;
  padding-top: 0.9rem;
}

.access-form h4 {
  margin: 0 0 0.75rem 0;
  font-size: 0.95rem;
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin-block-end: 1rem;
}

.form-group label {
  font-size: 0.88rem;
  font-weight: 600;
}

.form-group input,
select {
  font: inherit;
  font-size: max(1rem, 1em);
  min-height: 44px;
  padding: 0.5rem 0.7rem;
  background: #1e293b;
  border: 1px solid #475569;
  border-radius: 6px;
  color: #f8fafc;
}

.field-hint {
  font-size: 0.78rem;
  color: #94a3b8;
}

.radio-fieldset {
  border: 1px solid #334155;
  border-radius: 6px;
  padding: 0.65rem 0.8rem;
  margin: 0 0 1rem 0;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.radio-fieldset legend {
  padding: 0 0.35rem;
  font-size: 0.88rem;
  font-weight: 600;
}

.radio-option {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.88rem;
  cursor: pointer;
}

.radio-option input[type="radio"] {
  width: auto;
  min-height: auto;
  accent-color: #3b82f6;
}

.btn-primary,
.btn-secondary,
.btn-danger,
.close-btn {
  padding: 0.45rem 0.8rem;
  border-radius: 6px;
  border: none;
  cursor: pointer;
  font-weight: 600;
}

.btn-primary {
  background: #2563eb;
  color: #ffffff;
  min-height: 44px;
}

.btn-secondary {
  background: #334155;
  color: #f8fafc;
}

.btn-danger {
  background: #7f1d1d;
  color: #fecaca;
}

.btn-danger:disabled,
.btn-secondary:disabled,
.btn-primary:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.close-btn {
  background: transparent;
  color: #94a3b8;
  font-size: 1.1rem;
}

.visually-hidden {
  position: absolute;
  clip-path: inset(50%);
  overflow: hidden;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  white-space: nowrap;
}
</style>
