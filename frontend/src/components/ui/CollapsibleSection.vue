<script setup lang="ts">
import { ref } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faChevronRight } from '@fortawesome/free-solid-svg-icons'

const props = withDefaults(
  defineProps<{
    title: string
    count?: number | string | null
    open?: boolean
    testid?: string
  }>(),
  { count: null, open: false, testid: undefined },
)

const isOpen = ref(props.open)
</script>
<template>
  <section class="surface-card mb-4">
    <div class="flex items-center" style="border-radius: inherit">
      <button
        type="button"
        :data-testid="props.testid ? `${props.testid}-toggle` : 'section-toggle'"
        class="flex min-w-0 flex-1 items-center gap-2 py-4 pl-4 text-left"
        :style="isOpen
          ? { borderTopLeftRadius: 'inherit' }
          : { borderTopLeftRadius: 'inherit', borderBottomLeftRadius: 'inherit' }"
        :aria-expanded="isOpen"
        @click="isOpen = !isOpen"
      >
        <FontAwesomeIcon
          :icon="faChevronRight"
          class="h-3 w-3 shrink-0 text-[var(--text-muted)] transition-transform"
          :class="isOpen ? 'rotate-90' : ''"
          aria-hidden="true"
        />
        <span class="min-w-0 flex-1 truncate text-sm font-medium text-[var(--text-muted)]">
          {{ title }}
        </span>
      </button>
      <div v-if="isOpen && $slots.info" class="shrink-0 pl-2">
        <slot name="info" />
      </div>
      <span
        v-if="count !== null && count !== ''"
        data-testid="section-count"
        class="shrink-0 cursor-pointer py-4 pl-2 pr-4 text-xs text-[var(--text-muted)]"
        @click="isOpen = !isOpen"
      >{{ count }}
      </span>
      <span v-else class="w-4 shrink-0" aria-hidden="true" />
    </div>
    <div v-if="isOpen" :data-testid="props.testid" class="px-4 pb-4">
      <slot />
    </div>
  </section>
</template>
