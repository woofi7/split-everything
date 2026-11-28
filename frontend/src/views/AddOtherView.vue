<script setup lang="ts">
import { t } from '@/i18n'
import { computed, onMounted } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faChevronRight, faHandHoldingDollar, faReceipt } from '@fortawesome/free-solid-svg-icons'
import AppShell from '@/components/layout/AppShell.vue'
import AddKindSwitch from '@/components/expenses/AddKindSwitch.vue'
import { useGroupsStore } from '@/stores/groups'

const route = useRoute()
const groups = useGroupsStore()

onMounted(() => groups.loadAll())

const groupId = computed(() =>
  typeof route.query.groupId === 'string' && route.query.groupId ? route.query.groupId : (groups.mainGroupId ?? ''),
)

const choices = computed(() => [
  {
    testid: 'other-payment',
    icon: faHandHoldingDollar,
    title: t('Payment'),
    detail: t('Money one person gave another, outside an expense.'),
    to: { name: 'add-payment', query: groupId.value ? { groupId: groupId.value } : {} },
  },
  {
    testid: 'other-receipt',
    icon: faReceipt,
    title: t('Scan a receipt'),
    detail: t('Read a receipt and split it item by item.'),
    to: groupId.value ? { name: 'receipt-expense', params: { groupId: groupId.value } } : null,
  },
])
</script>
<template>
  <AppShell :title="t('Add')" :back-to="{ name: 'dashboard' }" :back-label="t('Dashboard')">
    <AddKindSwitch current="other" />
    <ul class="flex flex-col gap-2">
      <li v-for="choice in choices" :key="choice.testid">
        <RouterLink
          v-if="choice.to"
          :to="choice.to"
          :data-testid="choice.testid"
          class="surface-card tap-target flex items-center gap-3 p-4"
        >
          <FontAwesomeIcon :icon="choice.icon" class="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
          <span class="min-w-0 flex-1">
            <span class="block font-medium">{{ choice.title }}</span>
            <span class="block text-xs text-[var(--text-muted)]">{{ choice.detail }}</span>
          </span>
          <FontAwesomeIcon :icon="faChevronRight" class="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
        </RouterLink>
      </li>
    </ul>
  </AppShell>
</template>
