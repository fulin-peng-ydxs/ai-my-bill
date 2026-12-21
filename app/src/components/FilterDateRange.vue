<script setup lang="ts">
import DateTimeControl from './DateTimeControl.vue'
import FormField from './FormField.vue'

defineProps<{
  prefix: string
  errors: { startDate?: string, endDate?: string }
}>()
const startDate = defineModel<string>('startDate')
const endDate = defineModel<string>('endDate')
defineEmits<{ touch: [field: 'startDate' | 'endDate'] }>()
</script>

<template>
  <div>
    <FormField
      :field-id="prefix + '-start-date'"
      label="开始日期"
      :error="errors.startDate"
    >
      <template #default="{ describedBy }">
        <DateTimeControl
          :id="prefix + '-start-date'"
          v-model="startDate"
          type="date"
          :aria-describedby="describedBy"
          :aria-invalid="Boolean(errors.startDate) || undefined"
          @focusout="$emit('touch', 'startDate')"
        />
      </template>
    </FormField>
    <FormField
      :field-id="prefix + '-end-date'"
      label="结束日期"
      :error="errors.endDate"
    >
      <template #default="{ describedBy }">
        <DateTimeControl
          :id="prefix + '-end-date'"
          v-model="endDate"
          type="date"
          :aria-describedby="describedBy"
          :aria-invalid="Boolean(errors.endDate) || undefined"
          @focusout="$emit('touch', 'endDate')"
        />
      </template>
    </FormField>
  </div>
</template>
