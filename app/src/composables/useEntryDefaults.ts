import { computed, shallowRef, type Ref } from 'vue'
import { useFormState } from './useFormState'
import type { ExpenseFormState, IncomeFormState } from '../domain/ledgerEntryForm'

/** 时间以本轮初始化的值为准，不能让时钟走动把空表变成有改动。 */
export function useEntryDefaults<T extends ExpenseFormState | IncomeFormState>(
  form: T, createDefaults: () => T, fundingChannel: () => string | null | undefined,
) {
  const baseline = shallowRef<T>({ ...form })
  function resetDefaults() {
    baseline.value = createDefaults()
    return baseline.value
  }
  const changed = computed(() => {
    const defaults = baseline.value
    return (Object.keys(defaults) as (keyof T)[]).some(key =>
      form[key] !== (key === 'fundingChannelId' ? fundingChannel() ?? '' : defaults[key]))
  })
  return { changed, resetDefaults }
}

/** 新增、编辑共用操作条件；失败后保留输入和本地字段反馈，不锁死重试。 */
export function useEntryActions(state: {
  submitting: Ref<boolean>, undoing: Ref<boolean>, conflict: Ref<boolean>, restored: Ref<boolean>,
  editing: Ref<boolean>, edited: Ref<boolean>, changed: Ref<boolean>, valid: Ref<boolean>,
}) {
  const restoring = computed(() => !state.editing.value && !state.restored.value)
  const fieldsDisabled = computed(() => restoring.value || state.submitting.value)
  const form = useFormState({
    submitting: state.submitting, valid: state.valid,
    dirty: computed(() => state.editing.value ? state.edited.value : state.changed.value),
    restoring,
    blocked: computed(() => state.undoing.value || state.conflict.value),
  })
  return { ...form, fieldsDisabled, canReset: computed(() => !state.editing.value && form.canReset.value) }
}
