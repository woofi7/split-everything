<script setup lang="ts">
import { t } from '@/i18n'
import { RouterLink } from 'vue-router'

defineProps<{ current: 'expense' | 'settlement' | 'other' }>()

const tabs = [
  { kind: 'expense', route: 'add-expense', label: 'Expense' },
  { kind: 'settlement', route: 'add-settlement', label: 'Settlement' },
  { kind: 'other', route: 'add-other', label: 'Other' },
] as const
</script>
<template>
  <div
    class="mb-3 grid grid-cols-3 gap-1 rounded-xl p-1"
    style="background: var(--surface-sunken)"
    role="group"
    :aria-label="t('What to record')"
  >
    <RouterLink
      v-for="tab in tabs"
      :key="tab.kind"
      :to="{ name: tab.route }"
      replace
      :data-testid="`record-${tab.kind}`"
      class="tap-target flex items-center justify-center rounded-lg text-sm font-medium"
      :class="current === tab.kind ? 'bg-[var(--surface-raised)] text-accent' : 'text-[var(--text-muted)]'"
      :aria-current="current === tab.kind ? 'page' : undefined"
    >{{ t(tab.label) }}
    </RouterLink>
  </div>
</template>
