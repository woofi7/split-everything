<script setup lang="ts">
import { t } from '@/i18n'
import { computed, ref } from 'vue'
import { formatMoney } from '@/domain/money'
import { memberColor } from '@/domain/memberColors'
import { useExpensesStore } from '@/stores/expenses'
import { useGroupsStore } from '@/stores/groups'
import type { Transfer } from '@/domain/balances'

const props = defineProps<{ groupId: string; currency: string; selected?: { from: string; to: string } | null }>()

const emit = defineEmits<{ pick: [transfer: Transfer] }>()

const expenses = useExpensesStore()
const groups = useGroupsStore()

const showSimplified = ref(true)

const plan = computed(() =>
  showSimplified.value ? expenses.settleUpPlan(props.groupId) : expenses.rawDebts(props.groupId),
)

const colours = computed(() => groups.colorsOf(props.groupId))
const colourOf = (memberId: string) => colours.value[memberId] ?? memberColor(memberId)
const memberName = (memberId: string) =>
  groups.membersOf(props.groupId).find((member) => member.id === memberId)?.displayName ?? t('Someone')

const isSelected = (transfer: Transfer) =>
  props.selected?.from === transfer.fromMemberId && props.selected?.to === transfer.toMemberId
</script>
<template>
  <section v-if="plan.length > 0" class="surface-card mb-3 p-4" data-testid="settle-up-suggestions">
    <div class="flex items-center justify-between gap-2">
      <h2 class="min-w-0 text-sm font-medium text-[var(--text-muted)]">
        {{ showSimplified
          ? plan.length === 1
            ? t('Settle up in 1 transfer')
            : t('Settle up in {count} transfers', { count: plan.length })
          : t('Who owes whom') }}
      </h2>
      <button
        type="button"
        data-testid="toggle-simplify"
        class="btn btn-press btn-quiet min-h-0 shrink-0 px-2 py-1 text-xs text-accent"
        @click="showSimplified = !showSimplified"
      >
        {{ showSimplified ? t('Show who owes whom') : t('Simplify') }}
      </button>
    </div>
    <ul class="mt-2 flex flex-col gap-2 text-sm">
      <li v-for="transfer in plan" :key="`${transfer.fromMemberId}-${transfer.toMemberId}`">
        <button
          type="button"
          data-testid="suggested-transfer"
          class="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left"
          :class="isSelected(transfer) ? 'bg-[var(--surface-sunken)]' : ''"
          :aria-pressed="isSelected(transfer)"
          @click="emit('pick', transfer)"
        >
          <span class="flex min-w-0 items-center gap-2 truncate">
            <span class="h-2 w-2 shrink-0 rounded-full" :style="{ backgroundColor: colourOf(transfer.fromMemberId) }" aria-hidden="true" />
            <span class="truncate">
              {{ t('{from} pays {to}', { from: memberName(transfer.fromMemberId), to: memberName(transfer.toMemberId) }) }}
            </span>
          </span>
          <span class="shrink-0 tabular-nums">{{ formatMoney(transfer.amount, currency) }}</span>
        </button>
      </li>
    </ul>
  </section>
</template>
