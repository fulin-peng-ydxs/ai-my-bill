<script setup lang="ts">
import AppTransition from './AppTransition.vue'
import { CheckCircle2, CircleAlert, X } from 'lucide-vue-next'
import { onActivated, onDeactivated, ref } from 'vue'
import { usePageActivity } from '../composables/usePageActivity'
import { useToastAutoDismiss } from '../composables/useToastAutoDismiss'
import { dialogMessageTarget } from '../composables/useDialogController'

const props = withDefaults(defineProps<{
  open: boolean
  message: string
  kind?: 'success' | 'error'
  actionLabel?: string
  actionDisabled?: boolean
  notificationKey?: string
}>(), { kind: 'success', actionLabel: undefined, actionDisabled: false, notificationKey: undefined })

const emit = defineEmits<{ 'update:open': [value: boolean], action: [] }>()
const pageActive = usePageActivity()
const active = ref(true)
useToastAutoDismiss(() => ({
  open: props.open, message: props.message, kind: props.kind,
  active: active.value && pageActive.value, notificationKey: props.notificationKey,
}), () => emit('update:open', false))
onActivated(() => { active.value = true })
onDeactivated(() => { active.value = false })
</script>

<template>
  <Teleport :to="dialogMessageTarget ?? 'body'">
    <AppTransition effect="toast">
      <div
        v-if="open && active && pageActive"
        class="app-toast"
        :class="`app-toast-${kind}`"
        :role="kind === 'error' ? 'alert' : 'status'"
        :aria-live="kind === 'error' ? 'assertive' : 'polite'"
      >
        <CheckCircle2
          v-if="kind === 'success'"
          :size="20"
          aria-hidden="true"
        />
        <CircleAlert
          v-else
          :size="20"
          aria-hidden="true"
        />
        <span>{{ message }}</span>
        <button
          v-if="actionLabel"
          type="button"
          class="toast-action"
          :disabled="actionDisabled"
          @click="open && !actionDisabled && $emit('action')"
        >
          {{ actionLabel }}
        </button>
        <button
          type="button"
          class="icon-button"
          aria-label="关闭提示"
          @click="$emit('update:open', false)"
        >
          <X
            :size="18"
            aria-hidden="true"
          />
        </button>
      </div>
    </AppTransition>
  </Teleport>
</template>
