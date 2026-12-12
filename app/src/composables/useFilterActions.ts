import { computed, type Ref } from 'vue'
import { hasFilterChanges } from '../domain/filterChanges'
import type { LedgerFilters } from '../api/ledgerEntries'
import type { ReportFilters } from '../api/reports'

export function useFilterActions<T extends LedgerFilters | ReportFilters>(open: Ref<boolean>, draft: Ref<T>, applied: Ref<T>) {
  const rangeError = computed(() => draft.value.range === 'CUSTOM' &&
    (!draft.value.startDate || !draft.value.endDate || draft.value.endDate < draft.value.startDate)
    ? '请选择完整日期，且结束日期不能早于开始日期。' : '')
  const canApply = computed(() => {
    if (!open.value || rangeError.value) return false
    // 搜索框单独生效；双向比较，移除已有条件也算变更。
    const next = { ...draft.value, query: applied.value.query }
    return hasFilterChanges(next, applied.value) || hasFilterChanges(applied.value, next)
  })
  return { rangeError, canApply }
}
