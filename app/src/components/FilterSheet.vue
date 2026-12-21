<script setup lang="ts">
import AppDrawer from './AppDrawer.vue'

withDefaults(defineProps<{
  id: string
  open: boolean
  title?: string
  busy?: boolean
  canApply: boolean
  applyLabel?: string
}>(), {
  title: '筛选',
  busy: false,
  applyLabel: '应用筛选',
})

defineEmits<{
  'update:open': [value: boolean]
  apply: []
}>()
</script>

<template>
  <AppDrawer
    :id="id"
    :open="open"
    :busy="busy"
    :title="title"
    hide-footer-on-keyboard
    description="调整中的条件只有在应用后才会更新页面结果。"
    @update:open="$emit('update:open', $event)"
  >
    <form
      :id="`${id}-form`"
      class="filter-form"
      @submit.prevent="open && !busy && canApply && $emit('apply')"
    >
      <slot />
    </form>
    <template #footer>
      <button
        type="button"
        class="secondary-button"
        :disabled="busy"
        @click="$emit('update:open', false)"
      >
        取消
      </button>
      <button
        type="submit"
        class="primary-button"
        :form="`${id}-form`"
        :disabled="busy || !canApply"
      >
        {{ busy ? '正在应用…' : applyLabel }}
      </button>
    </template>
  </AppDrawer>
</template>
