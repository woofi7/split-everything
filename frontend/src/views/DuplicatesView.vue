<script setup lang="ts">
import { t, intlLocale } from '@/i18n'
import { computed, onMounted, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import AppShell from '@/components/layout/AppShell.vue'
import SearchSelect from '@/components/ui/SearchSelect.vue'
import MoneyAmount from '@/components/ui/MoneyAmount.vue'
import { findDuplicates, type DuplicateCluster } from '@/domain/duplicates'
import { categoryFor } from '@/domain/categories'
import { formatMoney } from '@/domain/money'
import { calendarDay } from '@/domain/buckets'
import { useGroupsStore } from '@/stores/groups'
import { useExpensesStore } from '@/stores/expenses'
import { notify, report } from '@/ui/toasts'
import type { LocalExpense } from '@/offline/db'

const route = useRoute()
const groups = useGroupsStore()
const expenses = useExpensesStore()

const groupId = computed(() => String(route.params.groupId))
const group = computed(() => groups.groups.find((candidate) => candidate.id === groupId.value))
const currency = computed(() => group.value?.baseCurrency ?? 'CAD')

onMounted(async () => {
  await groups.loadAll()
  await groups.get(groupId.value)
  await expenses.hydrate()
})

const dayWindow = ref<string>('1')
const WINDOWS = [
  { value: '0', label: t('Same day') },
  { value: '1', label: t('Within a day') },
  { value: '3', label: t('Within 3 days') },
  { value: '7', label: t('Within a week') },
]

const clusters = computed<DuplicateCluster<LocalExpense>[]>(() =>
  findDuplicates(expenses.forGroup(groupId.value), {
    dayWindow: Number(dayWindow.value),
    dismissed: group.value?.dismissedDuplicates ?? [],
  }),
)

const keep = ref<Record<string, string>>({})
const busy = ref<string | null>(null)

const keptIn = (cluster: DuplicateCluster<LocalExpense>) => keep.value[cluster.key] ?? suggestedKeep(cluster)

function richness(expense: LocalExpense): number {
  return (
    (expense.categoryKey ? 2 : 0) +
    (expense.notes ? 2 : 0) +
    (expense.countryCode ? 1 : 0) +
    (expense.items.length > 0 ? 3 : 0) +
    (expense.receiptId ? 3 : 0) +
    expenses.commentsFor(expense.id).length * 2 +
    (expense.pending ? -5 : 0)
  )
}

function suggestedKeep(cluster: DuplicateCluster<LocalExpense>): string {
  return [...cluster.expenses].sort(
    (left, right) =>
      richness(right) - richness(left) || (left.createdAt ?? '').localeCompare(right.createdAt ?? ''),
  )[0].id
}

const memberName = (memberId: string) =>
  group.value?.members.find((member) => member.id === memberId)?.displayName ?? t('Someone')

function differences(cluster: DuplicateCluster<LocalExpense>): Set<string> {
  const [first, ...rest] = cluster.expenses
  const differs = new Set<string>()
  const describe = (expense: LocalExpense) => ({
    description: expense.description.trim().toLowerCase(),
    date: expense.spentAt.slice(0, 10),
    payer: [...(expense.payers ?? [])].map((payer) => `${payer.memberId}:${payer.amount}`).sort().join() || expense.paidByMemberId,
    split: expense.splits.map((split) => `${split.memberId}:${split.amount}`).sort().join(),
    category: expense.categoryKey ?? '',
    currency: expense.currency,
  })
  const base = describe(first)
  for (const other of rest) {
    const next = describe(other)
    for (const field of Object.keys(base) as Array<keyof typeof base>) {
      if (base[field] !== next[field]) differs.add(field)
    }
  }
  return differs
}

const spentOn = (iso: string) =>
  calendarDay(iso).toLocaleDateString(intlLocale.value, { day: 'numeric', month: 'short', year: 'numeric' })

const payersOf = (expense: LocalExpense) =>
  (expense.payers ?? []).length > 1
    ? expense.payers!.map((payer) => `${memberName(payer.memberId)} ${formatMoney(payer.amount, expense.currency)}`).join(', ')
    : memberName(expense.paidByMemberId)

const splitOf = (expense: LocalExpense) => expense.splits.map((split) => memberName(split.memberId)).join(', ')

async function resolve(cluster: DuplicateCluster<LocalExpense>): Promise<void> {
  const kept = keptIn(cluster)
  const doomed = cluster.expenses.filter((expense) => expense.id !== kept)

  busy.value = cluster.key
  try {
    for (const expense of doomed) await expenses.remove(expense.id)
    notify(
      doomed.length === 1 ? t('Deleted 1 duplicate.') : t('Deleted {count} duplicates.', { count: doomed.length }),
      'done',
    )
  } catch (caught) {
    report(caught, t('Could not delete the duplicates.'))
  } finally {
    busy.value = null
  }
}

async function dismiss(cluster: DuplicateCluster<LocalExpense>): Promise<void> {
  busy.value = cluster.key
  try {
    await groups.dismissDuplicates(groupId.value, cluster.expenses.map((expense) => expense.id))
    notify(t('Marked as not duplicates.'), 'done')
  } catch (caught) {
    report(caught, t('Could not save that. Try again when you are online.'))
  } finally {
    busy.value = null
  }
}
</script>
<template>
  <AppShell
    :title="t('Duplicate expenses')"
    :subtitle="group?.name"
    :back-to="{ name: 'group-settings', params: { groupId } }"
    :back-label="t('Group settings')"
  >
    <section class="surface-card mb-4 flex flex-col gap-2 p-4">
      <p class="text-xs text-[var(--text-muted)]">{{ t('Expenses with the same price, a similar name and a close date. Pick the one to keep: the others are deleted for everyone, and stay in the activity.') }}
      </p>
      <label class="flex items-center justify-between gap-3 text-sm">
        <span>{{ t('Dates up to') }}</span>
        <SearchSelect v-model="dayWindow" :options="WINDOWS" :title="t('Dates up to')" testid="duplicate-window" class="w-44" />
      </label>
    </section>
    <p v-if="clusters.length === 0" data-testid="no-duplicates" class="surface-card p-6 text-center text-sm text-[var(--text-muted)]">
      {{ t('No duplicates found.') }}
    </p>
    <p v-else class="mb-2 px-1 text-xs text-[var(--text-muted)]">
      {{ clusters.length === 1 ? t('1 possible duplicate') : t('{count} possible duplicates', { count: clusters.length }) }}
    </p>
    <ul class="flex flex-col gap-3">
      <li
        v-for="cluster in clusters"
        :key="cluster.key"
        data-testid="duplicate-cluster"
        class="surface-card flex flex-col gap-2 p-3"
      >
        <div class="flex items-center justify-between gap-2">
          <span
            class="rounded-full px-2 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide"
            :class="cluster.confidence === 'high' ? 'bg-owing/20 text-owing' : 'bg-[var(--surface-sunken)] text-[var(--text-muted)]'"
          >{{ cluster.confidence === 'high' ? t('Very likely') : t('Possible') }}</span>
          <span class="text-xs text-[var(--text-muted)]">{{ t('Keep one') }}</span>
        </div>
        <label
          v-for="expense in cluster.expenses"
          :key="expense.id"
          :data-expense-id="expense.id"
          class="flex cursor-pointer items-start gap-3 rounded-lg border p-2"
          :style="{
            borderColor: keptIn(cluster) === expense.id ? 'var(--accent-text)' : 'var(--border)',
            background: keptIn(cluster) === expense.id ? 'var(--surface-sunken)' : 'transparent',
          }"
        >
          <input
            type="radio"
            class="mt-1"
            :name="`keep-${cluster.key}`"
            :checked="keptIn(cluster) === expense.id"
            data-testid="keep-choice"
            @change="keep = { ...keep, [cluster.key]: expense.id }"
          />
          <span class="min-w-0 flex-1 text-sm">
            <span class="flex items-baseline justify-between gap-2">
              <span class="truncate font-medium" :class="differences(cluster).has('description') ? 'text-accent' : ''">{{ expense.description }}</span>
              <MoneyAmount :amount="expense.amount" :currency="expense.currency" size="sm" />
            </span>
            <span class="block text-xs text-[var(--text-muted)]">
              <span :class="differences(cluster).has('date') ? 'text-accent' : ''">{{ spentOn(expense.spentAt) }}</span>
              · <span :class="differences(cluster).has('payer') ? 'text-accent' : ''">{{ t('{name} paid', { name: payersOf(expense) }) }}</span>
            </span>
            <span class="block truncate text-xs text-[var(--text-muted)]" :class="differences(cluster).has('split') ? 'text-accent' : ''">
              {{ t('Split with {names}', { names: splitOf(expense) }) }}
            </span>
            <span class="block text-xs text-[var(--text-muted)]">
              <template v-if="categoryFor(expense.categoryKey, groups.categoriesOf(groupId))">{{ categoryFor(expense.categoryKey, groups.categoriesOf(groupId))!.name }} · </template>
              <template v-if="expenses.commentsFor(expense.id).length">{{ expenses.commentsFor(expense.id).length === 1 ? t('1 comment') : t('{count} comments', { count: expenses.commentsFor(expense.id).length }) }} · </template>
              <template v-if="expense.currency !== currency">{{ formatMoney(expense.amountInBaseCurrency, currency) }} · </template>
              <RouterLink :to="{ name: 'expense', params: { groupId, expenseId: expense.id } }" class="text-accent" @click.stop>{{ t('Open') }}</RouterLink>
            </span>
          </span>
        </label>
        <div class="flex gap-2">
          <button
            type="button"
            data-testid="dismiss-duplicates"
            class="btn btn-press btn-secondary flex-1 text-xs"
            style="border-color: var(--border)"
            :disabled="busy !== null"
            @click="dismiss(cluster)"
          >{{ t('Not duplicates') }}</button>
          <button
            type="button"
            data-testid="resolve-duplicates"
            class="btn btn-press btn-danger flex-1 text-xs"
            :disabled="busy !== null"
            @click="resolve(cluster)"
          >{{ cluster.expenses.length === 2 ? t('Delete the other') : t('Delete the {count} others', { count: cluster.expenses.length - 1 }) }}</button>
        </div>
      </li>
    </ul>
  </AppShell>
</template>
