<script lang="ts">
const lastSearch = { text: '' }
</script>
<script setup lang="ts">
import { calendarDay } from '@/domain/buckets'
import { intlLocale, t } from '@/i18n'
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faMagnifyingGlass, faXmark } from '@fortawesome/free-solid-svg-icons'
import { searchActivity } from '@/domain/activitySearch'
import { highlightSegments } from '@/domain/fuzzySearch'
import AppShell from '@/components/layout/AppShell.vue'
import GroupMark from '@/components/groups/GroupMark.vue'
import GroupSettingsButton from '@/components/groups/GroupSettingsButton.vue'
import GroupSwipe from '@/components/groups/GroupSwipe.vue'
import PullToRefresh from '@/components/ui/PullToRefresh.vue'
import CollapsibleSection from '@/components/ui/CollapsibleSection.vue'
import MoneyAmount from '@/components/ui/MoneyAmount.vue'
import { useGroupsStore } from '@/stores/groups'
import { useExpensesStore } from '@/stores/expenses'
import { checkForAppUpdate } from '@/native/appUpdate'
import { useApi } from '@/api/provider'
import { looksOffline } from '@/api/client'
import { db } from '@/offline/db'
import { memberColor } from '@/domain/memberColors'
import { report } from '@/ui/toasts'

interface ActivityEntry {
  id: number
  groupId: string | null
  groupName: string | null
  kind: string
  actorMemberId: string | null
  actorName: string | null
  subjectType: string | null
  subjectId: string | null
  summary: string
  occurredAt: string
}

const groups = useGroupsStore()
const expenses = useExpensesStore()

const entries = ref<ActivityEntry[]>([])
const isLoading = ref(true)
const isOffline = ref(false)

const KEPT_ENTRIES = 300

onMounted(async () => {
  await groups.loadAll()
  await expenses.hydrate()
  await load()
})

watch(() => groups.mainGroupId, () => void load())

async function load(): Promise<void> {
  isLoading.value = true

  entries.value = await stored()
  if (entries.value.length > 0) isLoading.value = false

  try {
    const page = await useApi().get<{ items: ActivityEntry[] }>('/activity', {
      pageSize: 100,
      groupId: groups.mainGroupId ?? undefined,
    })
    entries.value = page.items
    isOffline.value = false
    await keep(page.items)
  } catch (caught) {
    isOffline.value = looksOffline(caught)
  } finally {
    isLoading.value = false
  }
}

async function stored(): Promise<ActivityEntry[]> {
  const groupId = groups.mainGroupId
  const rows = groupId
    ? await db.activity.where('groupId').equals(groupId).toArray()
    : await db.activity.toArray()

  return rows
    .slice()
    .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))
}

async function keep(items: ActivityEntry[]): Promise<void> {
  if (items.length === 0) return

  await db.activity.bulkPut(items)

  const total = await db.activity.count()
  if (total <= KEPT_ENTRIES) return

  const oldest = await db.activity.orderBy('occurredAt').limit(total - KEPT_ENTRIES).toArray()
  await db.activity.bulkDelete(oldest.map((row) => row.id))
}

const when = (iso: string) => new Date(iso).toLocaleString()

const colours = computed(() =>
  groups.mainGroupId ? groups.colorsOf(groups.mainGroupId) : {},
)

function cardStyle(entry: ActivityEntry) {
  if (!entry.actorMemberId) return undefined

  const colour = colours.value[entry.actorMemberId] ?? memberColor(entry.actorMemberId)

  return {
    backgroundColor: `color-mix(in oklab, ${colour} 16%, var(--surface-raised))`,
    borderColor: `color-mix(in oklab, ${colour} 35%, transparent)`,
    borderLeftColor: colour,
  }
}

function targetOf(entry: ActivityEntry) {
  if (!entry.groupId) return null

  if (entry.subjectType === 'Expense' && entry.subjectId) {
    return {
      name: 'expense',
      params: { groupId: entry.groupId, expenseId: entry.subjectId },
    }
  }

  return { name: 'group', params: { groupId: entry.groupId } }
}

const settled = computed(() =>
  groups.mainGroupId ? expenses.settlementsForGroup(groups.mainGroupId) : [],
)

const memberName = (memberId: string) =>
  (groups.mainGroupId ? groups.membersOf(groups.mainGroupId) : [])
    .find((member) => member.id === memberId)?.displayName ?? ''

const settledOn = (iso: string) =>
  calendarDay(iso).toLocaleDateString(intlLocale.value, { day: 'numeric', month: 'short' })

async function unsettle(settlementId: string): Promise<void> {
  try {
    await expenses.unsettle(settlementId)
  } catch (caught) {
    report(caught, t('Could not take that settlement back.'))
  }
}

const route = useRoute()
const router = useRouter()

const isSearchOpen = computed(() => route.query.search === '1')
const searchQuery = ref(isSearchOpen.value ? lastSearch.text : '')
watch(searchQuery, (text) => {
  lastSearch.text = text
})
const searchBox = useTemplateRef<HTMLInputElement>('searchBox')

function openSearch(): void {
  searchQuery.value = ''
  void router.push({ query: { ...route.query, search: '1' } })
}

function closeSearch(): void {
  if (!isSearchOpen.value) return

  if (typeof window !== 'undefined' && window.history.state?.back) {
    router.back()
    return
  }

  const { search: _search, ...rest } = route.query
  void router.replace({ query: rest })
}

watch(isSearchOpen, async (open) => {
  if (!open) return
  await nextTick()
  searchBox.value?.focus()
}, { immediate: true })

const dateLabel = (entry: ActivityEntry) =>
  new Date(entry.occurredAt).toLocaleDateString(intlLocale.value, { day: 'numeric', month: 'long', year: 'numeric' })

const searchResults = computed(() =>
  isSearchOpen.value ? searchActivity(searchQuery.value, entries.value, dateLabel) : [],
)

const SEARCH_PAGE = 50
const searchLimit = ref(SEARCH_PAGE)
watch(searchQuery, () => {
  searchLimit.value = SEARCH_PAGE
})

const summaryParts = (match: { field: string; text: string; indices: readonly number[] }, entry: ActivityEntry) =>
  highlightSegments(entry.summary, match.field === 'summary' ? match.indices : [])

const otherParts = (match: { field: string; text: string; indices: readonly number[] }) =>
  match.field !== 'summary' && match.indices.length > 0 ? highlightSegments(match.text, match.indices) : null

const pull = useTemplateRef<{ done: () => void }>('pull')

async function refresh(): Promise<void> {
  try {
    await checkForAppUpdate()
    await expenses.sync()
  } catch {
  }

  await load()
  pull.value?.done()
}
</script>
<template>
  <AppShell
    width="wide"
    :title="groups.mainGroup?.name ?? 'Activity'"
    :subtitle="groups.mainGroup ? t('Activity') : undefined"
    :pending-count="expenses.pendingCount"
    :rejected-count="expenses.rejectedCount"
    :is-offline="isOffline || groups.isOffline"
    :is-syncing="expenses.isSyncing"
  >
    <template #mark>
      <GroupMark />
    </template>
    <template #header-action>
      <GroupSettingsButton />
    </template>
    <GroupSwipe />
    <PullToRefresh ref="pull" @refresh="refresh" />
    <CollapsibleSection
      v-if="settled.length > 0"
      :title="t('Settlements')"
      :count="settled.length"
      testid="settlements"
    >
      <ul class="flex flex-col gap-2 text-sm">
        <li
          v-for="entry in settled"
          :key="entry.id"
          data-testid="settlement-row"
          class="flex items-center justify-between gap-2"
        >
          <span class="min-w-0">
            <span class="block truncate">
              {{ memberName(entry.fromMemberId) }} paid {{ memberName(entry.toMemberId) }}
            </span>
            <span class="block truncate text-xs text-[var(--text-muted)]">
              {{ settledOn(entry.settledAt) }}<template v-if="entry.note"> - {{ entry.note }}</template>
            </span>
          </span>
          <span class="flex shrink-0 items-center gap-2">
            <MoneyAmount :amount="entry.amount" :currency="entry.currency" size="sm" />
            <button
              type="button"
              :data-testid="`unsettle-${entry.id}`"
              class="tap-target px-2 text-xs text-[var(--text-muted)]"
              :aria-label="t('Take this settlement back')"
              :title="t('Take this settlement back')"
              @click="unsettle(entry.id)"
            >
              <span aria-hidden="true">x</span>
            </button>
          </span>
        </li>
      </ul>
    </CollapsibleSection>
    <div v-if="entries.length > 0" class="mb-2 flex items-center gap-1">
      <button
        type="button"
        data-testid="open-activity-search"
        class="btn btn-press btn-quiet -ml-2 min-h-0 shrink-0 p-2"
        :aria-label="t('Search activity')"
        :title="t('Search activity')"
        @click="openSearch"
      >
        <FontAwesomeIcon :icon="faMagnifyingGlass" class="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
      </button>
      <h2 class="text-sm font-medium text-[var(--text-muted)]">{{ t('Activity') }}</h2>
    </div>
    <ul v-if="entries.length > 0" class="flex flex-col gap-2">
      <li v-for="entry in entries" :key="entry.id">
        <RouterLink
          v-if="targetOf(entry)"
          :to="targetOf(entry)!"
          data-testid="activity-row"
          data-linked="true"
          class="tap-target flex items-center justify-between gap-3 rounded-xl border border-l-4 p-3"
          :class="entry.actorMemberId ? '' : 'surface-card'"
          :style="cardStyle(entry)"
        >
          <span class="min-w-0">
            <span class="block text-sm">{{ entry.summary }}</span>
            <span class="mt-1 block text-xs text-[var(--text-muted)]">
              <template v-if="entry.groupName">{{ entry.groupName }} - </template>
              {{ when(entry.occurredAt) }}
            </span>
          </span>
          <span
            data-testid="activity-view"
            aria-hidden="true"
            class="shrink-0 rounded-lg border px-2.5 py-1 text-xs text-[var(--text-muted)]"
            style="border-color: var(--border); background: var(--surface-raised)"
          >{{ t('View') }}
          </span>
        </RouterLink>
        <div
          v-else
          data-testid="activity-row"
          data-linked="false"
          class="rounded-xl border border-l-4 p-3"
          :class="entry.actorMemberId ? '' : 'surface-card'"
          :style="cardStyle(entry)"
        >
          <p class="text-sm">{{ entry.summary }}</p>
          <p class="mt-1 text-xs text-[var(--text-muted)]">
            <template v-if="entry.groupName">{{ entry.groupName }} - </template>
            {{ when(entry.occurredAt) }}
          </p>
        </div>
      </li>
    </ul>
    <p v-else-if="isLoading" class="py-12 text-center text-sm text-[var(--text-muted)]">{{ t('Loading activity') }}
    </p>
    <p v-else-if="isOffline" class="surface-card p-6 text-center text-sm text-[var(--text-muted)]">
      {{ t('No activity stored on this device yet. It fills in next time you are online.') }}
    </p>
    <p v-else class="surface-card p-6 text-center text-sm text-[var(--text-muted)]">{{ t('Nothing has happened yet.') }}
    </p>
    <Teleport to="body">
      <div
        v-if="isSearchOpen"
        data-testid="activity-search-overlay"
        class="fixed inset-0 z-50 flex flex-col bg-[var(--surface)]"
        role="dialog"
        :aria-label="t('Search activity')"
      >
        <div
          class="flex items-center gap-2 border-b px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3"
          style="border-color: var(--border); background: var(--surface-raised)"
        >
          <FontAwesomeIcon :icon="faMagnifyingGlass" class="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
          <input
            ref="searchBox"
            v-model="searchQuery"
            type="search"
            data-testid="activity-search"
            enterkeyhint="search"
            :placeholder="t('Search activity')"
            :aria-label="t('Search activity')"
            class="tap-target min-w-0 flex-1 bg-transparent outline-none"
            @keydown.esc="closeSearch"
          />
          <button
            type="button"
            data-testid="close-activity-search"
            class="btn btn-press btn-quiet min-h-0 shrink-0 px-2 py-1"
            :aria-label="t('Close the search')"
            @click="closeSearch"
          >
            <FontAwesomeIcon :icon="faXmark" class="h-4 w-4" />
          </button>
        </div>
        <section data-testid="activity-search-results" class="mx-auto w-full max-w-2xl flex-1 overflow-y-auto overscroll-contain px-4 py-3">
          <p class="mb-2 text-xs text-[var(--text-muted)]">
            {{ searchResults.length === 1
              ? t('1 entry found')
              : t('{count} entries found', { count: searchResults.length }) }}
          </p>
          <ul class="flex flex-col gap-2">
            <li v-for="result in searchResults.slice(0, searchLimit)" :key="result.entry.id">
              <component
                :is="targetOf(result.entry) ? RouterLink : 'div'"
                v-bind="targetOf(result.entry) ? { to: targetOf(result.entry)! } : {}"
                data-testid="activity-result"
                class="tap-target flex items-center justify-between gap-3 rounded-xl border border-l-4 p-3"
                :class="result.entry.actorMemberId ? '' : 'surface-card'"
                :style="cardStyle(result.entry)"
              >
                <span class="min-w-0">
                  <span class="block text-sm"><template v-for="(part, at) in summaryParts(result, result.entry)" :key="at"><mark
                    v-if="part.matched"
                    data-testid="search-highlight"
                    class="bg-transparent font-semibold text-accent"
                  >{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
                  <span v-if="otherParts(result)" class="block truncate text-xs text-[var(--text-muted)]">
                    <template v-for="(part, at) in otherParts(result)" :key="at"><mark
                      v-if="part.matched"
                      data-testid="search-highlight"
                      class="bg-transparent font-semibold text-accent"
                    >{{ part.text }}</mark><template v-else>{{ part.text }}</template></template>
                  </span>
                  <span class="mt-1 block text-xs text-[var(--text-muted)]">
                    <template v-if="result.entry.groupName">{{ result.entry.groupName }} - </template>
                    {{ when(result.entry.occurredAt) }}
                  </span>
                </span>
              </component>
            </li>
          </ul>
          <div v-if="searchResults.length > searchLimit" class="flex justify-center py-4">
            <button type="button" class="btn btn-press btn-quiet text-xs" @click="searchLimit += SEARCH_PAGE">
              {{ t('Show more ({count} left)', { count: searchResults.length - searchLimit }) }}
            </button>
          </div>
        </section>
      </div>
    </Teleport>
  </AppShell>
</template>
