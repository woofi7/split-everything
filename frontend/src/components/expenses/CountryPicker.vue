<script setup lang="ts">
import { t, intlLocale } from '@/i18n'
import { computed } from 'vue'
import SearchSelect from '@/components/ui/SearchSelect.vue'
import type { SelectOption } from '@/components/ui/selectOption'
import { COUNTRY_CODES, countryName } from '@/domain/countries'

const props = defineProps<{ modelValue: string | null; suggested?: readonly string[] }>()

const emit = defineEmits<{ 'update:modelValue': [value: string | null] }>()

const options = computed<SelectOption<string | null>[]>(() => {
  const locale = intlLocale.value
  const suggested = (props.suggested ?? []).filter((code) => COUNTRY_CODES.includes(code))

  const toOption = (code: string, group?: string): SelectOption<string | null> => ({
    value: code,
    label: countryName(code, locale),
    keywords: [code, countryName(code, 'en')],
    flag: code,
    group,
  })

  const rest = COUNTRY_CODES
    .filter((code) => !suggested.includes(code))
    .map((code) => toOption(code, suggested.length > 0 ? t('All countries') : undefined))
    .sort((left, right) => left.label.localeCompare(right.label, locale))

  return [
    { value: null, label: t('No country') },
    ...suggested.map((code) => toOption(code, t('Used in this group'))),
    ...rest,
  ]
})
</script>
<template>
  <SearchSelect
    :model-value="modelValue"
    :options="options"
    :title="t('Country')"
    :placeholder="t('No country')"
    searchable
    testid="country"
    @update:model-value="emit('update:modelValue', $event)"
  />
</template>
