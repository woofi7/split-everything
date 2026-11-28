<script setup lang="ts">
import { t } from '@/i18n'
import { onMounted, onUnmounted, ref } from 'vue'
import { router } from '@/router'
import { onServerVersionChanged } from '@/api/serverVersion'
import { appVersion } from '@/api/config'
import { notify } from '@/ui/toasts'
import Spinner from '@/components/ui/Spinner.vue'

const UPDATED_FROM_KEY = 'split-everything.updated-from'

const SCREENS_WITH_INPUT = new Set([
  'add-expense',
  'edit-expense',
  'add-payment',
  'add-settlement',
  'receipt-expense',
  'group-import-grab',
  'import',
  'group-settings',
  'profile-settings',
])

const ready = ref(false)
const dismissed = ref(false)
const offlineReady = ref(false)
const updating = ref(false)
let apply: ((reload?: boolean) => Promise<void>) | null = null
let applying = false
const cleanups: Array<() => void> = []

const isBusy = () => SCREENS_WITH_INPUT.has(String(router.currentRoute.value.name ?? ''))

function applyWhenIdle(): void {
  if (ready.value && !isBusy()) void update()
}

function lookForTheNewVersion(registration: { update: () => Promise<unknown> }): void {
  cleanups.push(onServerVersionChanged(() => void registration.update().catch(() => {})))
}

function announceFinishedUpdate(): void {
  const previous = window.sessionStorage.getItem(UPDATED_FROM_KEY)
  if (previous === null) return

  window.sessionStorage.removeItem(UPDATED_FROM_KEY)
  if (previous !== appVersion()) notify(t('Updated to {version}.', { version: appVersion() }), 'done')
}

onMounted(async () => {
  announceFinishedUpdate()
  cleanups.push(router.afterEach(() => applyWhenIdle()))

  try {
    const { registerSW } = await import('virtual:pwa-register')

    apply = registerSW({
      immediate: true,
      onNeedRefresh: () => {
        ready.value = true
        applyWhenIdle()
      },
      onOfflineReady: () => {
        offlineReady.value = true
        window.setTimeout(() => {
          offlineReady.value = false
        }, 4000)
      },
      onRegisteredSW: (_url, registration) => {
        if (registration) lookForTheNewVersion(registration)
      },
    })
  } catch {
  }
})

onUnmounted(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

async function update(): Promise<void> {
  if (applying) return
  applying = true
  ready.value = false
  updating.value = true
  window.sessionStorage.setItem(UPDATED_FROM_KEY, appVersion())
  await apply?.(true)
}
</script>
<template>
  <Teleport to="body">
    <div
      v-if="updating"
      data-testid="updating"
      class="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-3 bg-[var(--surface)] text-sm"
      role="status"
      aria-live="polite"
    >
      <Spinner size="md" />
      <span>{{ t('Updating to the new version') }}</span>
    </div>
    <div
      v-if="ready && !dismissed"
      data-testid="update-prompt"
      class="pointer-events-auto fixed inset-x-0 z-40 mx-auto flex max-w-md items-center gap-3 rounded-xl border p-3 text-sm shadow-lg"
      style="
        background: var(--surface-raised);
        border-color: var(--border);
        bottom: calc(5rem + env(safe-area-inset-bottom));
        left: 1rem;
        right: 1rem;
      "
      role="status"
    >
      <span class="min-w-0 flex-1">{{ t('A new version is ready. It loads when you leave this screen.') }}</span>
      <button
        type="button"
        data-testid="dismiss-update"
        class="btn btn-press btn-quiet min-h-0 shrink-0 px-2 py-1 text-xs"
        @click="dismissed = true"
      >{{ t('Later') }}
      </button>
      <button
        type="button"
        data-testid="apply-update"
        class="btn btn-press btn-primary min-h-0 shrink-0 px-3 py-1.5 text-xs"
        @click="update"
      >{{ t('Reload') }}
      </button>
    </div>
    <p
      v-else-if="offlineReady"
      data-testid="offline-ready"
      class="pointer-events-none fixed inset-x-0 z-40 mx-auto max-w-md rounded-xl border p-3 text-center text-sm"
      style="
        background: var(--surface-raised);
        border-color: var(--border);
        bottom: calc(5rem + env(safe-area-inset-bottom));
        left: 1rem;
        right: 1rem;
      "
      role="status"
    >{{ t('Ready to work offline.') }}
    </p>
  </Teleport>
</template>
