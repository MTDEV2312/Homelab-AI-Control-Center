<template>
  <section class="auth-gate" aria-labelledby="auth-heading">
    <div class="auth-card">
      <h1 id="auth-heading">
        {{ mode === "setup" ? "Initialize Control Center" : "Sign In to Control Center" }}
      </h1>
      <p class="auth-subtitle">
        {{
          mode === "setup"
            ? "Create the first administrator account to protect infrastructure access."
            : "Authenticate with your homelab account to access services, logs, and operations."
        }}
      </p>

      <p
        v-if="error"
        id="auth-error"
        class="auth-error"
        role="alert"
        aria-live="assertive"
      >
        {{ error }}
      </p>

      <form
        method="post"
        :action="mode === 'setup' ? '/api/auth/setup' : '/api/auth/login'"
        aria-labelledby="auth-heading"
        @submit.prevent="handleSubmit"
      >
        <div class="form-group">
          <label for="auth-username">
            Username <span aria-hidden="true">*</span>
          </label>
          <input
            id="auth-username"
            ref="usernameInputRef"
            v-model="username"
            name="username"
            type="text"
            autocomplete="username"
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            enterkeyhint="next"
            minlength="3"
            maxlength="64"
            :aria-invalid="Boolean(error)"
            :aria-describedby="error ? 'auth-username-help auth-error' : 'auth-username-help'"
            required
          />
          <span id="auth-username-help" class="field-hint">
            3–64 characters, no spaces.
          </span>
        </div>

        <div class="form-group">
          <div class="label-row">
            <label for="auth-password">
              Password <span aria-hidden="true">*</span>
            </label>
            <button
              type="button"
              class="toggle-password-btn"
              :aria-pressed="showPassword"
              aria-describedby="auth-pw-toggle-warn"
              @click="showPassword = !showPassword"
            >
              {{ showPassword ? "Hide password" : "Show password" }}
            </button>
          </div>
          <span id="auth-pw-toggle-warn" class="visually-hidden">
            Warning: this will display your password on the screen.
          </span>
          <input
            id="auth-password"
            v-model="password"
            name="password"
            :type="showPassword ? 'text' : 'password'"
            :autocomplete="mode === 'setup' ? 'new-password' : 'current-password'"
            :minlength="mode === 'setup' ? 8 : undefined"
            enterkeyhint="done"
            :aria-invalid="Boolean(error)"
            :aria-describedby="passwordDescribedBy"
            required
          />
          <span v-if="mode === 'setup'" id="auth-password-help" class="field-hint">
            At least 8 characters.
          </span>
        </div>

        <button type="submit" class="auth-submit-btn" :disabled="loading">
          {{
            loading
              ? mode === "setup"
                ? "Creating Admin Account..."
                : "Signing In..."
              : mode === "setup"
              ? "Create Admin Account"
              : "Sign In"
          }}
        </button>
      </form>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";

const props = withDefaults(
  defineProps<{
    mode: "setup" | "login";
    loading?: boolean;
    error?: string | null;
  }>(),
  {
    loading: false,
    error: null,
  }
);

const emit = defineEmits<{
  (e: "submit", payload: { username: string; password: string }): void;
}>();

const username = ref("");
const password = ref("");
const showPassword = ref(false);
const usernameInputRef = ref<HTMLInputElement | null>(null);

const passwordDescribedBy = computed(() => {
  const ids: string[] = [];
  if (props.mode === "setup") ids.push("auth-password-help");
  if (props.error) ids.push("auth-error");
  return ids.length > 0 ? ids.join(" ") : undefined;
});

function handleSubmit() {
  emit("submit", {
    username: username.value.trim(),
    password: password.value,
  });
}
</script>

<style scoped>
.auth-gate {
  display: flex;
  justify-content: center;
  padding: 2.5rem 1rem;
}

.auth-card {
  width: 100%;
  max-width: 440px;
  background: #1e293b;
  border: 1px solid #334155;
  border-radius: 10px;
  padding: 2rem;
}

.auth-card h1 {
  margin: 0 0 0.5rem 0;
  font-size: 1.5rem;
}

.auth-subtitle {
  margin: 0 0 1.5rem 0;
  color: #94a3b8;
  font-size: 0.95rem;
  line-height: 1.45;
}

.auth-error {
  margin: 0 0 1.25rem 0;
  padding: 0.75rem 1rem;
  border-radius: 6px;
  background: #7f1d1d;
  border: 1px solid #dc2626;
  color: #fecaca;
  font-size: 0.95rem;
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  margin-block-end: 1.35rem;
}

.label-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}

label {
  font-weight: 600;
  font-size: 0.95rem;
  color: #e2e8f0;
}

input {
  font: inherit;
  font-size: max(1rem, 1em);
  min-height: 48px;
  padding: 0.7rem 0.85rem;
  background: #0f172a;
  border: 1px solid #475569;
  border-radius: 6px;
  color: #f8fafc;
  box-sizing: border-box;
  width: 100%;
}

input:focus-visible,
button:focus-visible {
  outline: 3px solid #60a5fa;
  outline-offset: 2px;
}

.field-hint {
  font-size: 0.82rem;
  color: #94a3b8;
}

.toggle-password-btn {
  background: transparent;
  border: 1px solid #475569;
  color: #cbd5e1;
  border-radius: 4px;
  padding: 0.3rem 0.6rem;
  font-size: 0.82rem;
  cursor: pointer;
}

.toggle-password-btn:hover {
  background: #334155;
  color: #fff;
}

.auth-submit-btn {
  width: 100%;
  min-height: 48px;
  font: inherit;
  font-size: max(1rem, 1em);
  font-weight: 600;
  padding: 0.75rem 1.25rem;
  border-radius: 6px;
  border: none;
  background: #2563eb;
  color: #ffffff;
  cursor: pointer;
}

.auth-submit-btn:hover:not(:disabled) {
  background: #1d4ed8;
}

.auth-submit-btn:disabled {
  opacity: 0.65;
  cursor: not-allowed;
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
