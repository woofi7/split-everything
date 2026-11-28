<script setup lang="ts">
import { t, intlLocale } from '@/i18n'
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import AppShell from '@/components/layout/AppShell.vue'
import MoneyAmount from '@/components/ui/MoneyAmount.vue'
import { useGroupsStore } from '@/stores/groups'
import { useExpensesStore } from '@/stores/expenses'
import { notify, report } from '@/ui/toasts'
import { useAuthStore } from '@/stores/auth'
import { memberColor } from '@/domain/memberColors'
import { formatMoney, formatRate } from '@/domain/money'
import { categoryFor } from '@/domain/categories'
import { resolveIcon } from '@/domain/icons'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import CountryFlag from '@/components/ui/CountryFlag.vue'
import { countryName } from '@/domain/countries'
import { calendarDay } from '@/domain/buckets'
import { useApi } from '@/api/provider'

const route = useRoute()
const router = useRouter()
const groups = useGroupsStore()
const expenses = useExpensesStore()
const auth = useAuthStore()

const groupId = computed(() => String(route.params.groupId))
const expenseId = computed(() => String(route.params.expenseId))
const commentDraft = ref('')
const commentBox = useTemplateRef<HTMLTextAreaElement>('commentBox')

function fitCommentBox(): void {
  const box = commentBox.value
  if (!box) return
  box.style.height = 'auto'
  box.style.height = `${box.scrollHeight}px`
}
const confirmingDelete = ref(false)
const isDeleting = ref(false)

onMounted(async () => {
  await groups.get(groupId.value)
  await expenses.hydrate()
})

const expense = computed(() =>
  expenses.expenses.find((candidate) => candidate.id === expenseId.value),
)

const receiptUrl = ref<string | null>(null)

watch(
  () => expense.value?.receiptId,
  async (receiptId) => {
    if (receiptUrl.value) URL.revokeObjectURL(receiptUrl.value)
    receiptUrl.value = null
    if (!receiptId) return

    try {
      receiptUrl.value = URL.createObjectURL(await useApi().blob(`/receipts/${receiptId}`))
    } catch {
    }
  },
  { immediate: true },
)

onUnmounted(() => {
  if (receiptUrl.value) URL.revokeObjectURL(receiptUrl.value)
})

const group = computed(() => groups.groups.find((candidate) => candidate.id === groupId.value))

const category = computed(() =>
  categoryFor(expense.value?.categoryKey, groups.categoriesOf(groupId.value)),
)

const comments = computed(() => expenses.commentsFor(expenseId.value))

const memberName = (memberId: string) =>
  groups.membersOf(groupId.value).find((member) => member.id === memberId)?.displayName ?? 'Unknown'

const myMemberId = computed(() =>
  auth.user ? groups.myMemberId(groupId.value, auth.user.id) : null,
)

const colours = computed(() =>
  groups.colorsOf(groupId.value),
)

const colourOf = (memberId: string) => colours.value[memberId] ?? memberColor(memberId)

const sharedPayers = computed(() =>
  [...(expense.value?.payers ?? [])].sort((left, right) => right.amount - left.amount),
)

const paidByLine = computed(() => {
  const names = sharedPayers.value.map((payer) => memberName(payer.memberId))

  if (names.length <= 1) return t('{name} paid', { name: memberName(expense.value?.paidByMemberId ?? '') })
  if (names.length === 2) return t('{first} and {second} paid', { first: names[0], second: names[1] })

  return t('{name} and {count} others paid', { name: names[0], count: names.length - 1 })
})

const SPLIT_LABELS: Record<string, string> = {
  Equal: t('Equally'),
  Percentage: t('By percentage'),
  Shares: t('By shares'),
  ExactAmount: t('Exact amounts'),
  Itemized: t('By item'),
}

const splitTypeLabel = computed(() =>
  expense.value ? (SPLIT_LABELS[expense.value.splitType] ?? expense.value.splitType) : '',
)

function weightLabel(value: number): string {
  if (expense.value?.splitType === 'Percentage') return `${value}%`
  if (expense.value?.splitType === 'Shares') return value === 1 ? '1 share' : `${value} shares`
  return ''
}

function cardStyle(memberId: string) {
  const colour = colourOf(memberId)

  return {
    backgroundColor: `color-mix(in oklab, ${colour} 16%, var(--surface-raised))`,
    borderColor: `color-mix(in oklab, ${colour} 35%, transparent)`,
    borderLeftColor: colour,
  }
}

async function removeComment(commentId: string): Promise<void> {
  try {
    await expenses.removeComment(commentId)
  } catch (caught) {
    report(caught, t('Could not delete that comment.'))
  }
}

async function postComment(): Promise<void> {
  if (!myMemberId.value) {
    notify(t('You are not a member of this group.'), 'error')
    return
  }

  try {
    await expenses.comment(expenseId.value, commentDraft.value, myMemberId.value)
    commentDraft.value = ''
    await nextTick()
    fitCommentBox()
  } catch (caught) {
    report(caught, t('Could not post the comment.'))
  }
}

async function remove(): Promise<void> {
  isDeleting.value = true

  try {
    await expenses.remove(expenseId.value)
    await router.replace({ name: 'group', params: { groupId: groupId.value } })
  } catch (caught) {
    report(caught, t('Could not delete the expense.'))
    confirmingDelete.value = false
  } finally {
    isDeleting.value = false
  }
}
</script>
<template>
  <AppShell
    :title="expense?.description ?? 'Expense'"
    :back-to="{ name: 'group', params: { groupId } }"
    :back-label="group?.name ?? 'Group'"
  >
    <div v-if="expense" class="flex flex-col gap-5">
      <section
        data-testid="expense-card"
        class="rounded-xl border border-l-4 p-4"
        :style="cardStyle(expense.paidByMemberId)"
      >
        <div class="flex items-baseline justify-between gap-3">
          <MoneyAmount :amount="expense.amount" :currency="expense.currency" size="lg" />
          <span
            v-if="expense.pending"
            class="rounded-full bg-brand-600/20 px-2 py-0.5 text-xs text-accent"
          >{{ t('Waiting to sync') }}
          </span>
        </div>
        <p class="mt-1 text-sm text-[var(--text-muted)]">
          {{ paidByLine }} on
          {{ calendarDay(expense.spentAt).toLocaleDateString(intlLocale) }}
        </p>
        <ul
          v-if="sharedPayers.length > 1"
          data-testid="payer-breakdown"
          class="mt-2 flex flex-col gap-1 text-sm"
        >
          <li
            v-for="payer in sharedPayers"
            :key="payer.memberId"
            class="flex items-center justify-between gap-2"
          >
            <span class="flex min-w-0 items-center gap-2">
              <span
                class="h-2 w-2 shrink-0 rounded-full"
                :style="{ backgroundColor: colourOf(payer.memberId) }"
                aria-hidden="true"
              />
              <span class="truncate">{{ memberName(payer.memberId) }}</span>
            </span>
            <span class="shrink-0 tabular-nums">
              {{ formatMoney(payer.amount, expense.currency) }}
            </span>
          </li>
        </ul>
        <p
          v-if="group && expense.currency !== group.baseCurrency"
          data-testid="expense-conversion"
          class="mt-1 text-xs tabular-nums text-[var(--text-muted)]"
        >
          ≈ {{ formatMoney(expense.amountInBaseCurrency, group.baseCurrency) }}
          · {{ formatRate(expense.currency, group.baseCurrency, expense.exchangeRate) }}
          · {{ t('rate of {date}', { date: calendarDay(expense.spentAt).toLocaleDateString(intlLocale) }) }}
          <span v-if="expense.rateIsEstimate || expense.pending" class="text-accent">
            · {{ t('estimate, corrected when back online') }}
          </span>
        </p>
        <p v-if="expense.notes" class="mt-2 text-sm break-words whitespace-pre-line">{{ expense.notes }}</p>
        <p v-if="expense.countryCode" data-testid="expense-country" class="mt-2 flex items-center gap-2 text-sm text-[var(--text-muted)]">
          <CountryFlag :code="expense.countryCode" decorative class="h-3.5 w-5 rounded-sm" />
          {{ countryName(expense.countryCode, intlLocale) }}
        </p>
        <a
          v-if="receiptUrl"
          :href="receiptUrl"
          target="_blank"
          rel="noopener"
          data-testid="expense-receipt"
          class="mt-3 block"
        >
          <img :src="receiptUrl" :alt="t('Receipt')" class="max-h-48 rounded-lg border object-contain" style="border-color: var(--border)" />
        </a>
        <p
          v-if="category"
          data-testid="expense-category"
          class="mt-2 flex items-center gap-2 text-sm text-[var(--text-muted)]"
        >
          <FontAwesomeIcon
            :icon="resolveIcon(category.iconName).definition"
            class="h-3.5 w-3.5"
            :style="{ color: category.colorHex }"
            aria-hidden="true"
          />
          {{ category.name }}
        </p>
      </section>
      <section class="surface-card p-4">
        <div class="mb-2 flex items-baseline justify-between gap-2">
          <h2 class="text-sm font-medium text-[var(--text-muted)]">{{ t('Split') }}</h2>
          <span data-testid="split-type" class="text-xs text-[var(--text-muted)]">
            {{ splitTypeLabel }}
          </span>
        </div>
        <ul class="flex flex-col gap-2 text-sm">
          <li
            v-for="split in expense.splits"
            :key="split.memberId"
            class="flex items-center justify-between gap-2"
          >
            <span class="flex min-w-0 items-center gap-2">
              <span
                class="h-2 w-2 shrink-0 rounded-full"
                :style="{ backgroundColor: colourOf(split.memberId) }"
                aria-hidden="true"
              />
              <span class="truncate">{{ memberName(split.memberId) }}</span>
              <span v-if="split.inputValue !== null" class="shrink-0 text-xs text-[var(--text-muted)]">
                {{ weightLabel(split.inputValue) }}
              </span>
            </span>
            <MoneyAmount :amount="split.amount" :currency="expense.currency" size="sm" />
          </li>
        </ul>
      </section>
      <section v-if="expense.items.length > 0" class="surface-card p-4">
        <h2 class="mb-2 text-sm font-medium text-[var(--text-muted)]">{{ t('Items') }}</h2>
        <ul class="flex flex-col gap-2 text-sm">
          <li v-for="item in expense.items" :key="item.description" class="flex justify-between gap-3">
            <span class="min-w-0">
              <span class="block truncate">{{ item.description }}</span>
              <span class="block truncate text-xs text-[var(--text-muted)]">
                {{ item.memberIds.map(memberName).join(', ') || t('Everyone') }}
              </span>
            </span>
            <MoneyAmount :amount="item.amount * item.quantity" :currency="expense.currency" size="sm" />
          </li>
        </ul>
      </section>
      <section class="surface-card p-4">
        <h2 class="mb-2 text-sm font-medium text-[var(--text-muted)]">
          Comments ({{ comments.length }})
        </h2>
        <ul v-if="comments.length > 0" class="mb-3 flex flex-col gap-3 text-sm">
          <li v-for="comment in comments" :key="comment.id" class="flex items-start gap-2">
            <span class="min-w-0 flex-1">
              <span class="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                <span
                  class="h-2 w-2 shrink-0 rounded-full"
                  :style="{ backgroundColor: colourOf(comment.authorMemberId) }"
                  aria-hidden="true"
                />
                {{ memberName(comment.authorMemberId) }}
              </span>
              <span data-testid="comment-body" class="block break-words whitespace-pre-line">{{ comment.body }}</span>
            </span>
            <button
              v-if="comment.authorMemberId === myMemberId"
              type="button"
              data-testid="delete-comment"
              class="btn btn-press btn-quiet min-h-0 shrink-0 px-2 py-1 text-xs"
              :aria-label="`Delete your comment: ${comment.body}`"
              @click="removeComment(comment.id)"
            >{{ t('Delete') }}
            </button>
          </li>
        </ul>
        <form class="flex items-end gap-2" @submit.prevent="postComment">
          <textarea
            ref="commentBox"
            v-model="commentDraft"
            data-testid="comment-input"
            rows="1"
            maxlength="4000"
            :placeholder="t('Add a comment')"
            class="tap-target max-h-48 min-w-0 flex-1 resize-none rounded-lg border bg-[var(--surface)] px-3 py-2.5"
            style="border-color: var(--border)"
            @input="fitCommentBox"
            @keydown.enter.exact.ctrl.prevent="postComment"
            @keydown.enter.exact.meta.prevent="postComment"
          />
          <button
            type="submit"
            class="btn btn-press btn-secondary"
            style="border-color: var(--border)"
          >{{ t('Post') }}
          </button>
        </form>
      </section>
      <RouterLink
        v-if="!confirmingDelete"
        :to="{ name: 'edit-expense', params: { groupId, expenseId } }"
        data-testid="edit-expense"
        class="btn btn-press btn-secondary w-full"
      >{{ t('Edit this expense') }}
      </RouterLink>
      <button
        v-if="!confirmingDelete"
        type="button"
        data-testid="delete-expense"
        class="btn btn-press btn-danger w-full"
        @click="confirmingDelete = true"
      >{{ t('Delete this expense') }}
      </button>
      <div v-else class="surface-card flex flex-col gap-3 p-4">
        <p class="text-sm font-medium">{{ t('Delete this expense?') }}</p>
        <p class="text-xs text-[var(--text-muted)]">
          {{ expense.description }} ({{ formatMoney(expense.amount, expense.currency) }}) goes for
          everyone in {{ group?.name ?? 'this group' }}, and everyone's balance moves with it.
        </p>
        <div class="flex gap-2">
          <button
            type="button"
            data-testid="cancel-delete"
            class="btn btn-press btn-secondary flex-1"
            @click="confirmingDelete = false"
          >{{ t('Keep it') }}
          </button>
          <button
            type="button"
            data-testid="confirm-delete"
            class="btn btn-press btn-danger flex-1"
            :disabled="isDeleting"
            @click="remove"
          >
            {{ isDeleting ? t('Deleting') : t('Delete it') }}
          </button>
        </div>
      </div>
    </div>
    <p v-else class="text-sm text-[var(--text-muted)]">{{ t('That expense is not on this device yet.') }}
    </p>
  </AppShell>
</template>
