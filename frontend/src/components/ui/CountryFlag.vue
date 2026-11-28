<script setup lang="ts">
import { ref, watchEffect } from 'vue'
import { cachedFlagUrl, loadFlagUrl } from '@/domain/countries'

const props = defineProps<{ code: string; decorative?: boolean }>()

const url = ref<string | null>(cachedFlagUrl(props.code))

watchEffect(() => {
  const code = props.code
  url.value = cachedFlagUrl(code)
  if (url.value) return

  void loadFlagUrl(code).then((loaded) => {
    if (props.code === code) url.value = loaded
  })
})
</script>
<template>
  <img
    v-if="url"
    :src="url"
    :alt="decorative ? '' : code"
    :aria-hidden="decorative ? 'true' : undefined"
    class="object-cover"
    draggable="false"
  />
  <span v-else aria-hidden="true" />
</template>
