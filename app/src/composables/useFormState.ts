import { computed, ref, shallowReactive, type Ref } from 'vue'
import { formatDecimalDisplay } from '../domain/money'

/** 所有触发路径在第一个 await 之前使用同一个判断并占用操作。 */
export function useActionState(allowed: () => boolean, pending = ref(false)) {
  const enabled = computed(() => !pending.value && allowed())
  function begin() {
    if (!enabled.value) return false
    pending.value = true
    return true
  }
  return { enabled, begin, finish: () => { pending.value = false } }
}

type Issues<K extends string> = Partial<Record<K, string>>

/** 实时计算全部约束，只展示用户完成编辑的字段、明确越界和保存返回的错误。 */
export function useFieldValidation<K extends string>(
  validation: Ref<Issues<K>>,
  immediate: (field: K) => boolean = () => false,
) {
  const touched = shallowReactive(new Set<K>())
  const errors = shallowReactive<Issues<K>>({})
  const valid = computed(() => !Object.values(validation.value).some(Boolean))
  const fieldErrors = computed(() => {
    const visible: Issues<K> = { ...errors }
    for (const key of Object.keys(validation.value) as K[]) {
      const message = validation.value[key]
      if (message && (touched.has(key) || immediate(key))) visible[key] = message
    }
    return visible
  })
  function edit(key: K) {
    touched.delete(key)
    delete errors[key]
  }
  function touch(key: K) { touched.add(key) }
  // 先按原文校验。格式整理不触发用户输入事件，避免改变自动实付或商品联动归属。
  function finishDecimal<F extends K>(form: Record<F, string>, key: F, persist?: () => void) {
    touch(key)
    if (validation.value[key] || errors[key]) return
    const display = formatDecimalDisplay(form[key])
    if (display === form[key]) return
    form[key] = display
    persist?.()
  }
  // 保留已提交的内容时重新核对当前值，包含新版本约束和冲突期间的编辑。
  function showCurrentIssues() {
    for (const key of Object.keys(validation.value) as K[]) {
      if (validation.value[key]) touch(key)
    }
  }
  function resetValidation() {
    touched.clear()
    for (const key of Object.keys(errors) as K[]) delete errors[key]
  }
  return { valid, fieldErrors, errors, edit, touch, finishDecimal, showCurrentIssues, resetValidation }
}

export function useFormState(state: {
  dirty: Ref<boolean>, valid: Ref<boolean>, submitting: Ref<boolean>,
  restoring?: Ref<boolean>, blocked?: Ref<boolean>,
}) {
  const submitted = ref(false)
  const pristine = computed(() => !state.dirty.value)
  const busy = computed(() => Boolean(state.submitting.value || state.restoring?.value || state.blocked?.value))
  const canReset = computed(() => !busy.value && !pristine.value)
  const action = useActionState(() => canReset.value && state.valid.value, state.submitting)
  function beginSubmit() {
    if (!action.begin()) return false
    submitted.value = true
    return true
  }
  function resetSubmission() { submitted.value = false }
  return { pristine, busy, submitted, canReset, canSave: action.enabled, beginSubmit, endSubmit: action.finish, resetSubmission }
}
