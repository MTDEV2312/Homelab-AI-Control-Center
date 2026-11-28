<template>
  <nav v-if="totalPages > 1" class="list-pagination" :aria-label="label">
    <span class="pagination-summary">{{ startItem }}–{{ endItem }} of {{ totalItems }}</span>
    <div class="pagination-controls">
      <button
        type="button"
        class="pagination-btn"
        data-action="prev-page"
        :disabled="currentPage <= 1"
        :aria-label="`Previous ${label} page`"
        @click="emit('update:page', currentPage - 1)"
      >
        Prev
      </button>
      <span class="pagination-page">{{ currentPage }} / {{ totalPages }}</span>
      <button
        type="button"
        class="pagination-btn"
        data-action="next-page"
        :disabled="currentPage >= totalPages"
        :aria-label="`Next ${label} page`"
        @click="emit('update:page', currentPage + 1)"
      >
        Next
      </button>
    </div>
  </nav>
</template>

<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{
  currentPage: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  label: string;
}>();

const emit = defineEmits<{
  (e: "update:page", page: number): void;
}>();

const startItem = computed(() =>
  props.totalItems === 0 ? 0 : (props.currentPage - 1) * props.pageSize + 1
);

const endItem = computed(() =>
  Math.min(props.currentPage * props.pageSize, props.totalItems)
);
</script>

<style scoped>
.list-pagination {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.5rem;
  padding-top: 0.4rem;
  border-top: 1px solid #282c34;
  font-size: 0.75rem;
  color: #9ca3af;
}

.pagination-controls {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}

.pagination-btn {
  min-block-size: 28px;
  min-inline-size: 28px;
  padding: 0.2rem 0.55rem;
  background: #1e293b;
  color: #e2e8f0;
  border: 1px solid #334155;
  border-radius: 4px;
  font-size: 0.75rem;
  cursor: pointer;
}

.pagination-btn:hover:not(:disabled) {
  background: #334155;
}

.pagination-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.pagination-btn:focus-visible {
  outline: 2px solid #60a5fa;
  outline-offset: 2px;
}

.pagination-page {
  min-width: 2.5rem;
  text-align: center;
  color: #cbd5e1;
}
</style>
