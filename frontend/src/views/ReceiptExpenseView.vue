<script setup lang="ts">
import { t } from '@/i18n'
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCamera, faPlus, faTrash } from '@fortawesome/free-solid-svg-icons'
import AppShell from '@/components/layout/AppShell.vue'
import AddKindSwitch from '@/components/expenses/AddKindSwitch.vue'
import SearchSelect from '@/components/ui/SearchSelect.vue'
import MoneyAmount from '@/components/ui/MoneyAmount.vue'
import CategoryPicker from '@/components/expenses/CategoryPicker.vue'
import CurrencyPicker from '@/components/expenses/CurrencyPicker.vue'
import CountryPicker from '@/components/expenses/CountryPicker.vue'
import { useApi } from '@/api/provider'
import { useAuthStore } from '@/stores/auth'
import { useGroupsStore } from '@/stores/groups'
import { useExpensesStore } from '@/stores/expenses'
import { parseReceipt, readAmount } from '@/import/receiptParser'
import { readReceiptText, type OcrProgress } from '@/import/receiptOcr'
import { calculateItemizedSplit } from '@/domain/splitting'
import { guessCategory } from '@/domain/categories'
import { currencyChoices, lastExpenseCurrency, rememberExpenseCurrency } from '@/domain/currencies'
import { exchangeRate } from '@/domain/exchangeRates'
import { lastExpensePayer, rememberExpensePayer } from '@/domain/lastExpensePayer'
import { today } from '@/domain/lastExpenseDate'
import { roundMoney } from '@/domain/money'
import { memberColor } from '@/domain/memberColors'
import { bucketOf, calendarDay } from '@/domain/buckets'
import { newId } from '@/domain/ids'
import { notify, report } from '@/ui/toasts'

interface EditableLine {
  key: string
  description: string
  amount: string
  memberIds: string[]
}

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const groups = useGroupsStore()
const expenses = useExpensesStore()

const groupId = computed(() => String(route.params.groupId))
const group = computed(() => groups.groups.find((candidate) => candidate.id === groupId.value))
const members = computed(() => (group.value?.members ?? []).filter((member) => member.status === 'Active'))
const categories = computed(() => groups.categoriesOf(groupId.value))
const baseCurrency = computed(() => group.value?.baseCurrency ?? 'CAD')
const showCountry = computed(() => (group.value?.optionalFields ?? []).includes('country'))
const showCategory = computed(() => (group.value?.optionalFields ?? []).includes('category'))
const colours = computed(() => groups.colorsOf(groupId.value))

onMounted(async () => {
  await groups.loadAll()
  await groups.get(groupId.value)
  await expenses.hydrate()

  currency.value = lastExpenseCurrency(groupId.value) ?? baseCurrency.value
})


const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const photo = ref<File | null>(null)
const photoUrl = ref<string | null>(null)
const progress = ref<OcrProgress | null>(null)
const hasRead = ref(false)
const rawText = ref('')
const showRaw = ref(false)

const description = ref('')
const spentAt = ref(today())
const currency = ref('CAD')
const paidBy = ref<string | null>(null)
const categoryKey = ref<string | null>(null)
const countryCode = ref<string | null>(null)
const items = ref<EditableLine[]>([])
const extras = ref<EditableLine[]>([])
const totalInput = ref('')
const isSaving = ref(false)

watch(
  members,
  (roster) => {
    if (paidBy.value && roster.some((member) => member.id === paidBy.value)) return

    const remembered = lastExpensePayer(groupId.value)
    const mine = auth.user ? groups.myMemberId(groupId.value, auth.user.id) : null
    paidBy.value =
      [remembered, mine].find((candidate) => candidate && roster.some((member) => member.id === candidate)) ??
      roster[0]?.id ??
      null
  },
  { immediate: true },
)

onUnmounted(() => {
  if (photoUrl.value) URL.revokeObjectURL(photoUrl.value)
})

const everyone = () => members.value.map((member) => member.id)

function line(description: string, amount: number | null, memberIds = everyone()): EditableLine {
  return { key: newId(), description, amount: amount === null ? '' : amount.toFixed(2), memberIds }
}

async function pickPhoto(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return

  photo.value = file
  if (photoUrl.value) URL.revokeObjectURL(photoUrl.value)
  photoUrl.value = URL.createObjectURL(file)

  await read()
  if (fileInput.value) fileInput.value.value = ''
}

async function read(): Promise<void> {
  if (!photo.value) return

  progress.value = { stage: t('Preparing the photo'), ratio: 0 }
  try {
    const text = await readReceiptText(photo.value, (next) => {
      progress.value = { stage: t(next.stage), ratio: next.ratio }
    })
    rawText.value = text

    const parsed = parseReceipt(text)
    description.value = parsed.merchant ?? description.value
    if (parsed.date && parsed.date <= today()) spentAt.value = parsed.date
    items.value = parsed.items.map((item) => line(item.description, item.amount))
    extras.value = parsed.extras.map((extra) => line(extra.description, extra.amount))
    totalInput.value = (parsed.total ?? sumOf([...items.value, ...extras.value])).toFixed(2)

    if (description.value && !categoryKey.value) {
      categoryKey.value = guessCategory(description.value, groupId.value, expenses.expenses, categories.value)
    }

    if (items.value.length === 0) {
      notify(t('No items could be read. Add them by hand, or try a sharper photo.'), 'error')
      items.value = [line('', null)]
    }
  } catch (caught) {
    report(caught, t('Could not read the receipt.'))
    if (items.value.length === 0) items.value = [line('', null)]
  } finally {
    hasRead.value = true
    progress.value = null
  }
}

function startByHand(): void {
  hasRead.value = true
  if (items.value.length === 0) items.value = [line('', null)]
}

const amountOf = (entry: EditableLine) => readAmount(entry.amount || '0') ?? 0
const sumOf = (entries: EditableLine[]) => entries.reduce((sum, entry) => sum + amountOf(entry), 0)

const itemsTotal = computed(() => sumOf(items.value))
const extrasTotal = computed(() => sumOf(extras.value))
const total = computed(() => readAmount(totalInput.value || '0') ?? 0)
const gap = computed(() => roundMoney(total.value - itemsTotal.value - extrasTotal.value, currency.value))

watch([itemsTotal, extrasTotal], ([itemSum, extraSum], [before, beforeExtras]) => {
  const previous = roundMoney((before ?? 0) + (beforeExtras ?? 0), currency.value)
  if (!totalInput.value || Math.abs(total.value - previous) < 0.005) {
    totalInput.value = (itemSum + extraSum).toFixed(2)
  }
})

function toggleMember(entry: EditableLine, memberId: string): void {
  entry.memberIds = entry.memberIds.includes(memberId)
    ? entry.memberIds.filter((id) => id !== memberId)
    : [...entry.memberIds, memberId]
}

const usableItems = computed(() =>
  items.value.filter((entry) => entry.description.trim() && amountOf(entry) !== 0),
)

const participants = computed(() => [...new Set(usableItems.value.flatMap((entry) => entry.memberIds))])

const preview = computed(() => {
  if (usableItems.value.length === 0 || total.value <= 0) return []
  if (usableItems.value.some((entry) => entry.memberIds.length === 0)) return []

  try {
    return calculateItemizedSplit(
      total.value,
      currency.value,
      usableItems.value.map((entry) => ({ amount: amountOf(entry), quantity: 1, memberIds: entry.memberIds })),
      participants.value,
    )
  } catch {
    return []
  }
})

const problem = computed(() => {
  if (!description.value.trim()) return t('Give the expense a name.')
  if (usableItems.value.length === 0) return t('Add at least one item with a price.')
  if (usableItems.value.some((entry) => entry.memberIds.length === 0)) return t('Every item needs at least one person.')
  if (total.value <= 0) return t('The total must be more than zero.')
  if (!paidBy.value) return t('Say who paid.')
  return null
})

const memberName = (memberId: string) =>
  members.value.find((member) => member.id === memberId)?.displayName ?? t('Someone')
const colourOf = (memberId: string) => colours.value[memberId] ?? memberColor(memberId)

async function uploadPhoto(): Promise<string | null> {
  if (!photo.value) return null
  try {
    const uploaded = await useApi().upload<{ id: string }>('/receipts', { file: photo.value })
    return uploaded.id
  } catch {
    notify(t('Saved without the photo: it could not be uploaded.'), 'error')
    return null
  }
}

async function save(): Promise<void> {
  if (problem.value || !group.value || !paidBy.value) return

  isSaving.value = true
  try {
    const receiptId = await uploadPhoto()
    const isForeign = currency.value !== baseCurrency.value
    const rate = isForeign ? await exchangeRate(useApi(), currency.value, baseCurrency.value, spentAt.value) : null

    const lines = usableItems.value.map((entry, index) => ({
      id: null,
      description: entry.description.trim(),
      amount: roundMoney(amountOf(entry), currency.value),
      quantity: 1,
      sortOrder: index,
      memberIds: [...entry.memberIds],
    }))
    const extraNotes = extras.value
      .filter((entry) => entry.description.trim() && amountOf(entry) !== 0)
      .map((entry) => `${entry.description.trim()}: ${amountOf(entry).toFixed(2)}`)

    const added = await expenses.add({
      groupId: group.value.id,
      paidByMemberId: paidBy.value,
      description: description.value.trim(),
      amount: roundMoney(total.value, currency.value),
      currency: currency.value,
      exchangeRate: rate?.rate ?? 1,
      rateIsEstimate: isForeign && (rate?.isEstimate ?? true),
      spentAt: new Date(`${spentAt.value}T12:00:00Z`),
      splitType: 'Itemized',
      participantIds: participants.value,
      items: lines,
      receiptId,
      notes: extraNotes.length > 0 ? extraNotes.join('\n') : null,
      categoryKey: showCategory.value ? categoryKey.value : null,
      countryCode: showCountry.value ? countryCode.value : null,
    })

    rememberExpenseCurrency(group.value.id, currency.value)
    rememberExpensePayer(group.value.id, paidBy.value)

    await router.replace({
      name: 'group',
      params: { groupId: group.value.id },
      query: { month: bucketOf(calendarDay(spentAt.value), 'month'), added: added.id },
    })
  } catch (caught) {
    report(caught, t('Could not save the expense.'))
  } finally {
    isSaving.value = false
  }
}
</script>
<template>
  <AppShell
    :title="t('Split a receipt')"
    :subtitle="group?.name"
    :back-to="{ name: 'add-other', query: { groupId } }"
    :back-label="t('Other')"
  >
    <AddKindSwitch current="other" />
    <section class="surface-card mb-4 flex flex-col gap-3 p-4">
      <p class="text-xs text-[var(--text-muted)]">{{ t('Take a photo of the receipt. It is read on this phone, then you say who had what. Tax and tip are shared in proportion to what each person had.') }}
      </p>
      <div class="flex flex-wrap gap-2">
        <label class="btn btn-press btn-primary cursor-pointer">
          <input
            ref="fileInput"
            type="file"
            accept="image/*"
            class="hidden"
            data-testid="receipt-photo"
            @change="pickPhoto"
          />
          <FontAwesomeIcon :icon="faCamera" class="h-4 w-4" />
          {{ photo ? t('Another photo') : t('Take or choose a photo') }}
        </label>
        <button v-if="!hasRead && !progress" type="button" class="btn btn-press btn-secondary" style="border-color: var(--border)" @click="startByHand">
          {{ t('Type it in') }}
        </button>
      </div>
      <div v-if="progress" class="flex flex-col gap-1" aria-live="polite">
        <span class="text-xs text-[var(--text-muted)]">{{ progress.stage }}</span>
        <div class="h-1.5 overflow-hidden rounded-full bg-[var(--surface-sunken)]">
          <div class="h-full bg-brand-500 transition-all" :style="{ width: `${Math.round(progress.ratio * 100)}%` }" />
        </div>
      </div>
      <img v-if="photoUrl" :src="photoUrl" alt="" class="max-h-64 self-center rounded-lg object-contain" />
      <button v-if="rawText" type="button" class="self-start text-xs text-accent" @click="showRaw = !showRaw">
        {{ showRaw ? t('Hide the text that was read') : t('Show the text that was read') }}
      </button>
      <pre v-if="showRaw" class="max-h-60 overflow-auto rounded-lg bg-[var(--surface-sunken)] p-2 text-xs whitespace-pre-wrap">{{ rawText }}</pre>
    </section>
    <template v-if="hasRead">
      <section class="surface-card mb-4 grid grid-cols-2 gap-3 p-4">
        <label class="col-span-2 flex flex-col gap-1">
          <span class="text-xs text-[var(--text-muted)]">{{ t('Description') }}</span>
          <input
            v-model="description"
            data-testid="receipt-description"
            class="tap-target rounded-lg border bg-[var(--surface-raised)] px-3"
            style="border-color: var(--border)"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-xs text-[var(--text-muted)]">{{ t('Date') }}</span>
          <input
            v-model="spentAt"
            type="date"
            class="tap-target rounded-lg border bg-[var(--surface-raised)] px-3"
            style="border-color: var(--border)"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-xs text-[var(--text-muted)]">{{ t('Currency') }}</span>
          <CurrencyPicker v-model="currency" variant="field" :currencies="currencyChoices(baseCurrency, currency)" :base-currency="baseCurrency" />
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-xs text-[var(--text-muted)]">{{ t('Who paid') }}</span>
          <SearchSelect
            v-model="paidBy"
            :options="members.map((member) => ({ value: member.id, label: member.displayName }))"
            :title="t('Who paid')"
            testid="receipt-paid-by"
          />
        </label>
        <div v-if="showCategory && categories.length > 0" class="flex flex-col gap-1">
          <span class="text-xs text-[var(--text-muted)]">{{ t('Category') }}</span>
          <CategoryPicker :model-value="categoryKey" :categories="categories" @update:model-value="categoryKey = $event || null" />
        </div>
        <label v-if="showCountry" class="flex flex-col gap-1">
          <span class="text-xs text-[var(--text-muted)]">{{ t('Country') }}</span>
          <CountryPicker v-model="countryCode" />
        </label>
      </section>
      <section class="surface-card mb-4 flex flex-col gap-3 p-4">
        <h2 class="text-sm font-medium text-[var(--text-muted)]">{{ t('Items') }}</h2>
        <div v-for="entry in items" :key="entry.key" data-testid="receipt-item" class="flex flex-col gap-2 border-b pb-3" style="border-color: var(--border)">
          <div class="flex items-center gap-2">
            <input
              v-model="entry.description"
              :placeholder="t('Item')"
              class="tap-target min-w-0 flex-1 rounded-lg border bg-[var(--surface-raised)] px-3"
              style="border-color: var(--border)"
            />
            <input
              v-model="entry.amount"
              inputmode="decimal"
              class="tap-target w-24 rounded-lg border bg-[var(--surface-raised)] px-3 text-right tabular-nums"
              style="border-color: var(--border)"
            />
            <button type="button" class="btn btn-press btn-quiet min-h-0 px-2" :aria-label="t('Remove')" @click="items = items.filter((other) => other.key !== entry.key)">
              <FontAwesomeIcon :icon="faTrash" class="h-3.5 w-3.5" />
            </button>
          </div>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="member in members"
              :key="member.id"
              type="button"
              class="rounded-full border px-2.5 py-1 text-xs"
              :style="entry.memberIds.includes(member.id)
                ? { borderColor: colourOf(member.id), background: `color-mix(in oklab, ${colourOf(member.id)} 25%, transparent)` }
                : { borderColor: 'var(--border)', opacity: 0.6 }"
              :aria-pressed="entry.memberIds.includes(member.id)"
              @click="toggleMember(entry, member.id)"
            >{{ member.displayName }}</button>
            <button
              type="button"
              class="rounded-full px-2 py-1 text-xs text-accent"
              @click="entry.memberIds = entry.memberIds.length === members.length ? [] : everyone()"
            >{{ entry.memberIds.length === members.length ? t('Nobody') : t('Everyone') }}</button>
          </div>
        </div>
        <button type="button" class="btn btn-press btn-secondary self-start text-xs" style="border-color: var(--border)" @click="items = [...items, line('', null)]">
          <FontAwesomeIcon :icon="faPlus" class="h-3 w-3" /> {{ t('Add an item') }}
        </button>
      </section>
      <section class="surface-card mb-4 flex flex-col gap-2 p-4">
        <h2 class="text-sm font-medium text-[var(--text-muted)]">{{ t('Tax, tip and service') }}</h2>
        <p class="text-xs text-[var(--text-muted)]">{{ t('Shared in proportion to what each person had.') }}</p>
        <div v-for="entry in extras" :key="entry.key" class="flex items-center gap-2">
          <input
            v-model="entry.description"
            :placeholder="t('Tip')"
            class="tap-target min-w-0 flex-1 rounded-lg border bg-[var(--surface-raised)] px-3"
            style="border-color: var(--border)"
          />
          <input
            v-model="entry.amount"
            inputmode="decimal"
            class="tap-target w-24 rounded-lg border bg-[var(--surface-raised)] px-3 text-right tabular-nums"
            style="border-color: var(--border)"
          />
          <button type="button" class="btn btn-press btn-quiet min-h-0 px-2" :aria-label="t('Remove')" @click="extras = extras.filter((other) => other.key !== entry.key)">
            <FontAwesomeIcon :icon="faTrash" class="h-3.5 w-3.5" />
          </button>
        </div>
        <button type="button" class="btn btn-press btn-secondary self-start text-xs" style="border-color: var(--border)" @click="extras = [...extras, line('', null, [])]">
          <FontAwesomeIcon :icon="faPlus" class="h-3 w-3" /> {{ t('Add tax or tip') }}
        </button>
        <label class="mt-2 flex items-center justify-between gap-3 border-t pt-3" style="border-color: var(--border)">
          <span class="text-sm font-medium">{{ t('Total on the receipt') }}</span>
          <input
            v-model="totalInput"
            data-testid="receipt-total"
            inputmode="decimal"
            class="tap-target w-28 rounded-lg border bg-[var(--surface-raised)] px-3 text-right font-semibold tabular-nums"
            style="border-color: var(--border)"
          />
        </label>
        <p v-if="Math.abs(gap) >= 0.01" data-testid="receipt-gap" class="text-xs text-accent">
          {{ t('Items and extras come to {sum}, {gap} away from the total. The difference is shared like tax.', {
            sum: (itemsTotal + extrasTotal).toFixed(2),
            gap: gap.toFixed(2),
          }) }}
        </p>
      </section>
      <section v-if="preview.length > 0" class="surface-card mb-24 p-4" data-testid="receipt-preview">
        <h2 class="mb-2 text-sm font-medium text-[var(--text-muted)]">{{ t('Each person owes') }}</h2>
        <ul class="flex flex-col gap-1.5 text-sm">
          <li v-for="share in preview" :key="share.memberId" class="flex items-center justify-between gap-2">
            <span class="flex items-center gap-2">
              <span class="h-2.5 w-2.5 rounded-full" :style="{ backgroundColor: colourOf(share.memberId) }" aria-hidden="true" />
              {{ memberName(share.memberId) }}
            </span>
            <MoneyAmount :amount="share.amount" :currency="currency" size="sm" />
          </li>
        </ul>
      </section>
      <div class="fixed right-4 z-40 flex items-center gap-2" style="bottom: calc(6rem + env(safe-area-inset-bottom))">
        <span v-if="problem" class="rounded-lg bg-[var(--surface-raised)] px-2 py-1 text-xs text-[var(--text-muted)] shadow">{{ problem }}</span>
        <button
          type="button"
          data-testid="receipt-save"
          class="btn btn-press btn-primary shadow-lg"
          :disabled="isSaving || problem !== null"
          @click="save"
        >{{ isSaving ? t('Saving') : t('Save the expense') }}</button>
      </div>
    </template>
  </AppShell>
</template>
