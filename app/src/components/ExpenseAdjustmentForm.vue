<script setup lang="ts">
import { computed, inject, onScopeDispose, reactive, ref, useId, watch } from 'vue'
import { ReceiptText, SlidersHorizontal } from 'lucide-vue-next'

import { createExpenseAdjustment, type ExpenseAdjustmentResponse, type ExpenseAdjustmentType } from '../api/expenseAdjustments'
import { normalizeRequestError } from '../api/errors'
import type { LedgerItem } from '../api/ledgerEntries'
import { useFieldValidation, useFormState } from '../composables/useFormState'
import { registerUnsavedChanges, unsavedChangeScope } from '../composables/unsavedChanges'
import { shanghaiLocalDateTimeToIso, toShanghaiLocalDateTime } from '../domain/businessTime'
import { createIdempotencyAttemptTracker } from '../domain/idempotency'
import { decimalFieldError, decimalToScaledInteger, exceedsDecimalLimit, formatCny, isDecimalInRange, MONEY_MAX, scaledIntegerToDecimal, subtractMoney } from '../domain/money'
import { unicodeCodePointLength } from '../domain/text'
import DateTimeControl from './DateTimeControl.vue'
import EntrySaveBar from './EntrySaveBar.vue'
import FormField from './FormField.vue'
import FormSection from './FormSection.vue'
import MoneySummary from './MoneySummary.vue'
import SegmentedControl from './SegmentedControl.vue'

const props = defineProps<{ source: LedgerItem }>()
const emit = defineEmits<{ saved: [value: ExpenseAdjustmentResponse], busyChange: [value: boolean] }>()
const formId = useId()
const form = reactive({ adjustmentType: 'REFUND' as ExpenseAdjustmentType, amount: '', occurredAt: toShanghaiLocalDateTime(), note: '' })
const submitting = ref(false)
watch(submitting, value => emit('busyChange', value), { flush: 'sync' })
onScopeDispose(() => emit('busyChange', false))
const submitError = ref('')
const attempt = createIdempotencyAttemptTracker()
const initial = JSON.stringify(form)
const dirty = computed(() => JSON.stringify(form) !== initial)
const unregister = registerUnsavedChanges(dirty, () => Object.assign(form, JSON.parse(initial)), inject(unsavedChangeScope, undefined))
onScopeDispose(unregister)

const paid = computed(() => props.source.amount)
const adjusted = computed(() => props.source.effectiveAdjustmentAmount ?? '0.00')
const remaining = computed(() => subtractMoney(paid.value, adjusted.value))
const preview = computed(() => {
  if (!isDecimalInRange(form.amount, 2, MONEY_MAX, true)) return remaining.value
  return subtractMoney(remaining.value, form.amount)
})
const summary = computed(() => [
  { key: 'paid', label: '原支出实付', amount: paid.value, tone: 'expense' as const, sign: '-' as const },
  { key: 'adjusted', label: '已生效调整', amount: adjusted.value, tone: 'income' as const, sign: '+' as const },
  { key: 'net', label: '本次后净支出', amount: preview.value.startsWith('-') ? '0.00' : preview.value, tone: 'expense' as const, sign: '-' as const },
])

const overRemaining = computed(() => exceedsDecimalLimit(form.amount, remaining.value))
const validation = computed(() => {
  const issues: Partial<Record<keyof typeof form, string>> = {}
  if (overRemaining.value) issues.amount = `当前最多还可调整 ${formatCny(remaining.value)}。`
  else issues.amount = decimalFieldError('调整金额', form.amount, 2, MONEY_MAX, true)
  try { shanghaiLocalDateTimeToIso(form.occurredAt) } catch { issues.occurredAt = '请选择有效的上海时间。' }
  if (unicodeCodePointLength(form.note.trim()) > 500) issues.note = '备注最多 500 个字符。'
  return issues
})
const { valid, fieldErrors, errors, edit, touch, finishDecimal, resetValidation } = useFieldValidation<keyof typeof form>(
  validation, key => key === 'amount' && overRemaining.value,
)
const { canSave, beginSubmit, endSubmit, resetSubmission } = useFormState({ submitting, valid, dirty })

function change(key: keyof typeof form) {
  edit(key)
  submitError.value = ''
}

async function submit(): Promise<void> {
  if (!beginSubmit()) return
  resetValidation()
  submitError.value = ''
  try {
    const request = { adjustmentType: form.adjustmentType, amount: scaledIntegerToDecimal(decimalToScaledInteger(form.amount, 2), 2),
      occurredAt: shanghaiLocalDateTimeToIso(form.occurredAt), ...(form.note.trim() ? { note: form.note.trim() } : {}) }
    const saved = await createExpenseAdjustment(props.source.id, request, attempt.keyFor(request))
    attempt.reset()
    resetSubmission()
    Object.assign(form, JSON.parse(initial))
    emit('saved', saved)
  } catch (error) {
    Object.entries(normalizeRequestError(error).fieldErrors)
      .forEach(([field, messages]) => { errors[field as keyof typeof form] = messages?.[0] })
    submitError.value = error instanceof Error ? error.message : '调整保存失败，请重试。'
  } finally { endSubmit() }
}
</script>

<template>
  <form
    :id="formId"
    class="adjustment-form"
    novalidate
    @submit.prevent="submit"
  >
    <FormSection
      title="原支出"
      :icon="ReceiptText"
      description="来源已锁定，调整不会计入收入。"
    >
      <div class="adjustment-source">
        <strong>{{ source.title }}</strong><span>{{ source.categoryName }} · {{ source.fundingChannelName }}</span>
      </div>
      <MoneySummary
        :items="summary"
        label="调整前后金额"
      />
    </FormSection>
    <FormSection
      title="调整信息"
      :icon="SlidersHorizontal"
    >
      <FormField
        field-id="adjustment-type"
        label="调整类型"
      >
        <SegmentedControl
          :model-value="form.adjustmentType"
          label="调整类型"
          :options="[{ value: 'REFUND', label: '退款', disabled: submitting }, { value: 'REIMBURSEMENT', label: '报销', disabled: submitting }]"
          @update:model-value="form.adjustmentType = $event as ExpenseAdjustmentType; change('adjustmentType')"
        />
      </FormField>
      <div class="form-grid-two">
        <FormField
          field-id="adjustment-amount"
          label="调整金额"
          :error="fieldErrors.amount"
          :help="`最多还可调整 ${formatCny(remaining)}`"
        >
          <input
            id="adjustment-amount"
            v-model="form.amount"
            :disabled="submitting"
            inputmode="decimal"
            autocomplete="off"
            placeholder="0"
            :aria-invalid="Boolean(fieldErrors.amount) || undefined"
            @input="change('amount')"
            @focusout="finishDecimal(form, 'amount')"
          >
        </FormField>
        <FormField
          field-id="adjustment-time"
          label="调整时间"
          :error="fieldErrors.occurredAt"
        >
          <DateTimeControl
            id="adjustment-time"
            v-model="form.occurredAt"
            :disabled="submitting"
            :aria-invalid="Boolean(fieldErrors.occurredAt) || undefined"
            @input="change('occurredAt')"
            @focusout="touch('occurredAt')"
          />
        </FormField>
      </div>
      <FormField
        field-id="adjustment-note"
        label="备注"
        :error="fieldErrors.note"
        help="选填，最多 500 字"
      >
        <textarea
          id="adjustment-note"
          v-model="form.note"
          :disabled="submitting"
          rows="3"
          :aria-invalid="Boolean(fieldErrors.note) || undefined"
          @input="change('note')"
          @focusout="touch('note')"
        />
      </FormField>
      <p
        v-if="submitError"
        class="field-error"
        role="alert"
      >
        {{ submitError }}
      </p>
    </FormSection>
    <EntrySaveBar
      :disabled="!canSave"
      :form-id="formId"
      viewport-pinned
      :submitting="submitting"
      primary-label="保存调整"
      :continue-visible="false"
    />
  </form>
</template>
