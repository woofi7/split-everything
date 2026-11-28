<script setup lang="ts">
import { t, intlLocale } from '@/i18n'
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCoins } from '@fortawesome/free-solid-svg-icons'
import MoneyAmount from '@/components/ui/MoneyAmount.vue'
import CountryFlag from '@/components/ui/CountryFlag.vue'
import { resolveIcon } from '@/domain/icons'
import { formatMoney } from '@/domain/money'
import { countryName } from '@/domain/countries'
import { highlightSegments } from '@/domain/fuzzySearch'
import { calendarDay } from '@/domain/buckets'
import type { Category } from '@/domain/categories'
import type { LocalExpense } from '@/offline/db'

const props = defineProps<{
  expense: LocalExpense
  groupId: string
  currency: string
  colour: string
  category: Category | null
  memberName: (memberId: string) => string
  highlighted?: boolean
  withYear?: boolean
  match?: { field: string; text: string; indices: readonly number[] } | null
}>()

const titleParts = computed(() =>
  highlightSegments(props.expense.description, props.match?.field === 'description' ? props.match.indices : []),
)

const otherMatch = computed(() =>
  props.match && props.match.field !== 'description' && props.match.indices.length > 0
    ? highlightSegments(props.match.text, props.match.indices)
    : null,
)

const paidByLine = computed(() => {
  const payers = [...(props.expense.payers ?? [])].sort((left, right) => right.amount - left.amount)

  if (payers.length <= 1) return t('{name} paid', { name: props.memberName(props.expense.paidByMemberId) })

  const names = payers.map((payer) => props.memberName(payer.memberId))
  if (names.length === 2) return t('{first} and {second} paid', { first: names[0], second: names[1] })

  return t('{name} and {count} others paid', { name: names[0], count: names.length - 1 })
})

const spentOn = computed(() =>
  calendarDay(props.expense.spentAt).toLocaleDateString(intlLocale.value, {
    day: 'numeric',
    month: 'short',
    ...(props.withYear ? { year: 'numeric' } : {}),
  }),
)

const isWaiting = computed(() => props.expense.pending)

const style = computed(() => ({
  backgroundColor: `color-mix(in oklab, ${props.colour} 16%, var(--surface-raised))`,
  borderColor: `color-mix(in oklab, ${props.colour} 35%, transparent)`,
  borderLeftColor: props.colour,
  ...(props.highlighted ? { '--tw-ring-color': 'var(--accent-text)' } : {}),
}))
</script>
<template>
  <RouterLink
    :to="{ name: 'expense', params: { groupId, expenseId: expense.id } }"
    data-testid="expense-card"
    :data-expense-id="expense.id"
    class="tap-target relative flex items-center justify-between gap-3 overflow-hidden rounded-xl border border-l-4 p-3"
    :class="highlighted ? 'ring-2' : ''"
    :style="style"
  >
    <CountryFlag
      v-if="expense.countryCode"
      :code="expense.countryCode"
      decorative
      data-testid="expense-flag"
      :data-country="expense.countryCode"
      :title="countryName(expense.countryCode, intlLocale)"
      class="card-flag pointer-events-none absolute top-0 right-0 h-full w-28"
    />
    <span class="relative min-w-0">
      <span class="flex items-center gap-2">
        <span class="truncate font-medium"><template v-for="(part, at) in titleParts" :key="at"><mark
          v-if="part.matched"
          data-testid="search-highlight"
          class="bg-transparent font-semibold text-accent"
        >{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
        <span
          v-if="isWaiting"
          class="shrink-0 rounded-full bg-brand-600/20 px-1.5 py-0.5 text-[10px] text-accent"
          :title="t('Saved on this device, waiting to sync')"
        >{{ t('Waiting') }}
        </span>
      </span>
      <span class="truncate text-xs text-[var(--text-muted)]">
        <FontAwesomeIcon
          v-if="category"
          :icon="resolveIcon(category.iconName).definition"
          data-testid="expense-category"
          :data-category="expense.categoryKey"
          class="mr-1 h-3 w-3"
          :style="{ color: category.colorHex }"
          :title="category.name"
        />
        {{ paidByLine }}
        <span aria-hidden="true">-</span>
        {{ spentOn }}
      </span>
      <span v-if="otherMatch" data-testid="search-match" class="block truncate text-xs text-[var(--text-muted)]">
        <template v-for="(part, at) in otherMatch" :key="at"><mark
          v-if="part.matched"
          data-testid="search-highlight"
          class="bg-transparent font-semibold text-accent"
        >{{ part.text }}</mark><template v-else>{{ part.text }}</template></template>
      </span>
    </span>
    <span
      v-if="expense.currency !== currency"
      data-testid="expense-foreign"
      class="relative flex shrink-0 flex-col items-end leading-tight"
    >
      <MoneyAmount :amount="expense.amountInBaseCurrency" :currency="currency" size="sm" />
      <span class="flex items-center gap-1 text-[11px] tabular-nums text-accent">
        <FontAwesomeIcon :icon="faCoins" class="h-2.5 w-2.5" />
        {{ formatMoney(expense.amount, expense.currency) }}
      </span>
    </span>
    <MoneyAmount v-else class="relative" :amount="expense.amount" :currency="expense.currency" size="sm" />
  </RouterLink>
</template>
<style scoped>
.card-flag {
  opacity: 0.55;
  mask-image: radial-gradient(ellipse 100% 100% at top right, black 25%, transparent 80%);
  -webkit-mask-image: radial-gradient(ellipse 100% 100% at top right, black 25%, transparent 80%);
}
</style>
