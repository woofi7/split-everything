<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCircleInfo } from '@fortawesome/free-solid-svg-icons'

const props = withDefaults(defineProps<{ label: string; testid?: string }>(), { testid: 'info' })

const isOpen = ref(false)
const root = ref<HTMLElement | null>(null)

function closeOnOutside(event: Event): void {
  if (root.value && !root.value.contains(event.target as HTMLElement | null)) isOpen.value = false
}

function closeOnEscape(event: KeyboardEvent): void {
  if (event.key === 'Escape') isOpen.value = false
}

watch(isOpen, (open) => {
  if (open) {
    document.addEventListener('pointerdown', closeOnOutside)
    document.addEventListener('keydown', closeOnEscape)
  } else {
    document.removeEventListener('pointerdown', closeOnOutside)
    document.removeEventListener('keydown', closeOnEscape)
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', closeOnOutside)
  document.removeEventListener('keydown', closeOnEscape)
})
</script>
<template>
  <div ref="root" class="relative">
    <button
      type="button"
      :data-testid="`${props.testid}-button`"
      class="tap-target flex h-9 w-9 items-center justify-center rounded-full text-[var(--text-muted)]"
      :aria-label="label"
      :title="label"
      :aria-expanded="isOpen"
      @click="isOpen = !isOpen"
    >
      <FontAwesomeIcon :icon="faCircleInfo" class="h-4 w-4" aria-hidden="true" />
    </button>
    <div
      v-if="isOpen"
      :data-testid="`${props.testid}-panel`"
      role="note"
      class="surface-card absolute right-0 top-10 z-30 flex w-72 max-w-[calc(100vw-3rem)] flex-col gap-2 p-3 text-xs text-[var(--text-muted)] shadow-lg"
    >
      <slot />
    </div>
  </div>
</template>
