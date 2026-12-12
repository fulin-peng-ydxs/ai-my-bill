import { computed, watch, type Ref } from 'vue'
import { useFieldValidation } from './useFormState'
import { isBusinessDate } from '../domain/businessDates'
import { hasFilterChanges } from '../domain/filterChanges'
import type { LedgerFilters } from '../api/ledgerEntries'
import type { ReportFilters } from '../api/reports'

export function useFilterActions<T extends LedgerFilters | ReportFilters>(open: Ref<boolean>, draft: Ref<T>, applied: Ref<T>) {
  const dates = computed(() => {
    const { range, startDate, endDate } = draft.value
    if (range !== 'CUSTOM') return {}
    const startValid = isBusinessDate(startDate)
    const endValid = isBusinessDate(endDate)
    if (!startValid || !endValid) {
      return {
        startDate: startValid ? undefined : '请选择开始日期。',
        endDate: endValid ? undefined : '请选择结束日期。',
      }
    }
    return endDate < startDate ? { endDate: '结束日期不能早于开始日期。' } : {}
  })
  const { valid, fieldErrors, touch, resetValidation } = useFieldValidation<'startDate' | 'endDate'>(dates,
    () => Boolean(draft.value.startDate && draft.value.endDate))
  watch([open, () => draft.value.range], resetValidation, { flush: 'sync' })
  const canApply = computed(() => {
    if (!open.value || !valid.value) return false
    // 搜索框单独生效；双向比较，移除已有条件也算变更。
    const next = { ...draft.value, query: applied.value.query }
    return hasFilterChanges(next, applied.value) || hasFilterChanges(applied.value, next)
  })
  return { canApply, dateErrors: fieldErrors, touchDate: touch }
}
