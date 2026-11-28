<script setup lang="ts">
import { t, intlLocale } from '@/i18n'
import { computed, onMounted, ref, useTemplateRef } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import AppShell from '@/components/layout/AppShell.vue'
import SearchSelect from '@/components/ui/SearchSelect.vue'
import MoneyAmount from '@/components/ui/MoneyAmount.vue'
import Spinner from '@/components/ui/Spinner.vue'
import { useApi } from '@/api/provider'
import { useAuthStore } from '@/stores/auth'
import { useGroupsStore } from '@/stores/groups'
import { useExpensesStore } from '@/stores/expenses'
import { guessCategory } from '@/domain/categories'
import { normalizeCountry } from '@/domain/countries'
import { matchGrabRides, grabDescription, type GrabRide, type GrabMatch } from '@/import/grabRides'
import { notify, report } from '@/ui/toasts'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const groups = useGroupsStore()
const expenses = useExpensesStore()

const groupId = computed(() => String(route.params.groupId))
const group = computed(() => groups.groups.find((candidate) => candidate.id === groupId.value))
const activeMembers = computed(() => (group.value?.members ?? []).filter((member) => member.status === 'Active'))

onMounted(async () => {
  await groups.loadAll()
  await groups.get(groupId.value)
  await expenses.hydrate()
})

const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const isReading = ref(false)
const isCommitting = ref(false)
const rides = ref<GrabRide[]>([])
const declared = ref<number | null>(null)
const imported = ref<Set<string>>(new Set())
const selected = ref<Set<string>>(new Set())

const payer = ref<string | null>(null)
const participants = ref<Set<string>>(new Set())

const matches = computed<Map<string, GrabMatch>>(() =>
  matchGrabRides(rides.value, expenses.forGroup(groupId.value), imported.value),
)

const counts = computed(() => {
  let fresh = 0
  let probable = 0
  let done = 0
  for (const ride of rides.value) {
    const match = matches.value.get(ride.bookingCode)
    if (match?.kind === 'imported') done++
    else if (match?.kind === 'probable') probable++
    else fresh++
  }
  return { fresh, probable, done }
})

async function readFile(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return

  isReading.value = true
  try {
    const statement = await useApi().upload<{ rides: GrabRide[]; declaredTripCount: number | null }>(
      '/import/grab/read',
      { file },
    )
    rides.value = statement.rides
    declared.value = statement.declaredTripCount

    const result = await useApi().post<{ matches: Array<{ fingerprint: string }> }>('/import/duplicates', {
      fingerprints: statement.rides.map((ride) => `grab:${ride.bookingCode}`),
      groupId: null,
    })
    imported.value = new Set(result.matches.map((match) => match.fingerprint.replace(/^grab:/, '')))

    selected.value = new Set(
      statement.rides
        .filter((ride) => !matches.value.get(ride.bookingCode))
        .map((ride) => ride.bookingCode),
    )

    if (auth.user) payer.value = groups.myMemberId(groupId.value, auth.user.id) ?? activeMembers.value[0]?.id ?? null
    participants.value = new Set(activeMembers.value.map((member) => member.id))

    if (statement.rides.length === 0) notify(t('No trips were found in that file.'), 'error')
  } catch (caught) {
    report(caught, t('Could not read that file.'))
  } finally {
    isReading.value = false
    if (fileInput.value) fileInput.value.value = ''
  }
}

function toggle(code: string): void {
  const next = new Set(selected.value)
  if (!next.delete(code)) next.add(code)
  selected.value = next
}

function toggleParticipant(memberId: string): void {
  const next = new Set(participants.value)
  if (!next.delete(memberId)) next.add(memberId)
  participants.value = next
}

const chosen = computed(() => rides.value.filter((ride) => selected.value.has(ride.bookingCode)))

const rideTime = (ride: GrabRide) =>
  `${new Date(`${ride.localDate}T12:00:00Z`).toLocaleDateString(intlLocale.value, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })}, ${ride.occurredAt.slice(11, 16)}`

const memberName = (memberId: string) =>
  group.value?.members.find((member) => member.id === memberId)?.displayName ?? t('Someone')

async function commit(): Promise<void> {
  if (!group.value || !payer.value || participants.value.size === 0 || chosen.value.length === 0) return

  const categories = groups.categoriesOf(groupId.value)
  const transport = categories.find((category) => category.key === 'transport')?.key
  const withCountry = (group.value.optionalFields ?? []).includes('country')

  isCommitting.value = true
  try {
    const result = await useApi().post<{ createdExpenses: number; skippedRows: number }>('/import/statement/commit', {
      skipDuplicates: true,
      sourceLabel: 'Grab statement',
      rows: chosen.value.map((ride) => ({
        groupId: groupId.value,
        paidByMemberId: payer.value,
        description: grabDescription(ride),
        amount: ride.amount,
        currency: ride.currency,
        spentAt: `${ride.localDate}T12:00:00Z`,
        splitType: 'Equal',
        splits: [...participants.value].map((memberId) => ({ memberId, value: null })),
        fingerprint: `grab:${ride.bookingCode}`,
        notes: `Grab ${ride.bookingCode} · ${ride.fleetType} · ${ride.occurredAt.slice(11, 16)}\n${ride.pickup} → ${ride.dropoff}`,
        categoryKey: transport ?? guessCategory('Grab taxi', groupId.value, expenses.expenses, categories),
        countryCode: withCountry ? normalizeCountry(ride.countryCode) : null,
        occurredAt: ride.occurredAt,
      })),
    })

    await expenses.sync()
    notify(
      result.skippedRows > 0
        ? t('Imported {count} rides, skipped {skipped} already there.', { count: result.createdExpenses, skipped: result.skippedRows })
        : t('Imported {count} rides.', { count: result.createdExpenses }),
      'done',
    )
    await router.replace({ name: 'group', params: { groupId: groupId.value } })
  } catch (caught) {
    report(caught, t('Could not import those rides.'))
  } finally {
    isCommitting.value = false
  }
}
</script>
<template>
  <AppShell
    :title="t('Import Grab rides')"
    :subtitle="group?.name"
    :back-to="{ name: 'group-settings', params: { groupId } }"
    :back-label="t('Group settings')"
  >
    <section class="surface-card mb-4 flex flex-col gap-3 p-4">
      <p class="text-xs text-[var(--text-muted)]">{{ t('In the Grab app, open your business profile and export the member statement as a PDF. Rides already imported are skipped, and rides that look like ones you typed in yourself are left unticked.') }}
      </p>
      <label class="btn btn-press btn-primary cursor-pointer self-start">
        <input
          ref="fileInput"
          type="file"
          accept="application/pdf,.pdf"
          class="hidden"
          data-testid="grab-file"
          @change="readFile"
        />
        <Spinner v-if="isReading" class="h-4 w-4" />
        {{ rides.length > 0 ? t('Choose another statement') : t('Choose the statement') }}
      </label>
    </section>
    <template v-if="rides.length > 0">
      <section class="surface-card mb-4 flex flex-col gap-3 p-4">
        <p class="text-sm" data-testid="grab-summary">
          {{ t('{total} rides read', { total: rides.length }) }}<template v-if="declared && declared !== rides.length"> ({{ t('the statement says {count}', { count: declared }) }})</template>:
          {{ t('{fresh} new, {probable} probably added by hand, {done} already imported', counts) }}
        </p>
        <label class="flex items-center justify-between gap-3 text-sm">
          <span>{{ t('Who paid') }}</span>
          <SearchSelect
            v-model="payer"
            class="w-48"
            :options="activeMembers.map((member) => ({ value: member.id, label: member.displayName }))"
            :title="t('Who paid')"
            testid="grab-payer"
          />
        </label>
        <div class="flex flex-col gap-1">
          <span class="text-sm">{{ t('Split equally between') }}</span>
          <div class="flex flex-wrap gap-2">
            <label
              v-for="member in activeMembers"
              :key="member.id"
              class="flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm"
              style="border-color: var(--border)"
            >
              <input type="checkbox" :checked="participants.has(member.id)" @change="toggleParticipant(member.id)" />
              {{ member.displayName }}
            </label>
          </div>
        </div>
      </section>
      <ul class="mb-24 flex flex-col gap-2">
        <li
          v-for="ride in rides"
          :key="ride.bookingCode"
          data-testid="grab-ride"
          :data-state="matches.get(ride.bookingCode)?.kind ?? 'new'"
          class="surface-card flex items-start gap-3 p-3"
          :class="matches.get(ride.bookingCode)?.kind === 'imported' ? 'opacity-60' : ''"
        >
          <input
            type="checkbox"
            class="mt-1"
            :checked="selected.has(ride.bookingCode)"
            :disabled="matches.get(ride.bookingCode)?.kind === 'imported'"
            @change="toggle(ride.bookingCode)"
          />
          <span class="min-w-0 flex-1 text-sm">
            <span class="flex items-baseline justify-between gap-2">
              <span class="truncate font-medium">{{ grabDescription(ride) }}</span>
              <MoneyAmount :amount="ride.amount" :currency="ride.currency" size="sm" />
            </span>
            <span class="block truncate text-xs text-[var(--text-muted)]">{{ rideTime(ride) }} · {{ ride.fleetType }} · {{ ride.bookingCode }}</span>
            <span class="block truncate text-xs text-[var(--text-muted)]">{{ ride.pickup }} → {{ ride.dropoff }}</span>
            <span v-if="matches.get(ride.bookingCode)?.kind === 'imported'" class="block text-xs text-accent">{{ t('Already imported') }}</span>
            <span v-else-if="matches.get(ride.bookingCode)?.kind === 'probable'" class="block text-xs text-accent">
              {{ t('Looks already added:') }}
              <RouterLink
                :to="{ name: 'expense', params: { groupId, expenseId: matches.get(ride.bookingCode)!.expense!.id } }"
                class="underline"
              >{{ matches.get(ride.bookingCode)!.expense!.description }}</RouterLink>
              ({{ t('{name} paid', { name: memberName(matches.get(ride.bookingCode)!.expense!.paidByMemberId) }) }})
            </span>
          </span>
        </li>
      </ul>
      <div class="fixed right-4 z-40 flex gap-2" style="bottom: calc(6rem + env(safe-area-inset-bottom))">
        <button
          type="button"
          data-testid="grab-commit"
          class="btn btn-press btn-primary shadow-lg"
          :disabled="isCommitting || chosen.length === 0 || !payer || participants.size === 0"
          @click="commit"
        >
          {{ isCommitting ? t('Importing') : chosen.length === 1 ? t('Import 1 ride') : t('Import {count} rides', { count: chosen.length }) }}
        </button>
      </div>
    </template>
  </AppShell>
</template>
