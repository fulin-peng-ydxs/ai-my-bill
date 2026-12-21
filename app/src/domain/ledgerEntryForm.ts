import type { CreateExpenseRequest, ExpenseResponse } from '../api/expenses'
import type { CreateIncomeRequest, IncomeResponse } from '../api/incomes'
import { isShanghaiLocalDateTime, shanghaiLocalDateTimeToIso, toShanghaiLocalDateTime } from './businessTime'
import {
  calculateExpenseTotal, decimalFieldError, decimalToScaledInteger, formatCny, formatDecimalDisplay, isDecimalInRange, MONEY_MAX, QUANTITY_MAX, UNIT_PRICE_MAX,
} from './money'
import { unicodeCodePointLength } from './text'

export interface ExpenseFormState {
  productId: string
  productName: string
  primaryCategoryId: string
  secondaryCategoryId: string
  unitId: string
  unitPrice: string
  quantity: string
  paidAmount: string
  fundingChannelId: string
  purchaseChannelId: string
  locationLabelId: string
  occurredAt: string
  note: string
}

export type ExpenseField = keyof ExpenseFormState | 'calculatedAmount'

export interface IncomeFormState {
  incomeName: string
  payerId: string
  payerName: string
  incomeCategoryId: string
  amount: string
  fundingChannelId: string
  occurredAt: string
  note: string
}

export type IncomeField = Exclude<keyof IncomeFormState, 'payerName'>

const decimalErrors = {
  unitPrice: (value: string) => decimalFieldError('单价', value, 4, UNIT_PRICE_MAX),
  quantity: (value: string) => decimalFieldError('数量', value, 3, QUANTITY_MAX, true),
  paidAmount: (value: string) => decimalFieldError('实付金额', value, 2, MONEY_MAX),
  amount: (value: string) => decimalFieldError('收入金额', value, 2, MONEY_MAX, true),
}

// 草稿可以带有未完成、超精度或越界的值，不能通过去零让它们变成合法输入。
export function formatEntryDecimal(field: keyof typeof decimalErrors, value: string): string {
  return decimalErrors[field](value) ? value : formatDecimalDisplay(value)
}

// 比较实际写入的内容，忽略仅用于回显的名称和十进制末尾的零。
export function entryEditKey(form: ExpenseFormState | IncomeFormState): string {
  const common = [form.fundingChannelId, form.occurredAt, form.note.trim()]
  return JSON.stringify('incomeName' in form
    ? [...common, form.incomeName.trim(), form.payerId, form.incomeCategoryId, formatDecimalDisplay(form.amount)]
    : [...common, form.productId, form.primaryCategoryId, form.secondaryCategoryId, form.unitId,
      formatDecimalDisplay(form.unitPrice), formatDecimalDisplay(form.quantity), formatDecimalDisplay(form.paidAmount),
      form.purchaseChannelId, form.locationLabelId])
}

export function emptyExpenseForm(defaultFundingChannelId?: string | null): ExpenseFormState {
  return {
    productId: '', productName: '', primaryCategoryId: '', secondaryCategoryId: '', unitId: '', unitPrice: '',
    quantity: '1', paidAmount: '', fundingChannelId: defaultFundingChannelId ?? '', purchaseChannelId: '',
    locationLabelId: '', occurredAt: toShanghaiLocalDateTime(), note: '',
  }
}

export function expenseFormFromResponse(value: ExpenseResponse): ExpenseFormState {
  return {
    productId: value.productId, productName: value.productName, primaryCategoryId: value.primaryCategoryId,
    secondaryCategoryId: value.secondaryCategoryId ?? '', unitId: value.unitId, unitPrice: formatDecimalDisplay(value.unitPrice),
    quantity: formatDecimalDisplay(value.quantity), paidAmount: formatDecimalDisplay(value.paidAmount), fundingChannelId: value.fundingChannelId,
    purchaseChannelId: value.purchaseChannelId ?? '', locationLabelId: value.locationLabelId ?? '',
    occurredAt: toShanghaiLocalDateTime(new Date(value.occurredAt)), note: value.note ?? '',
  }
}

export function validateExpenseForm(form: ExpenseFormState): Partial<Record<ExpenseField, string>> {
  const errors: Partial<Record<ExpenseField, string>> = {}
  if (!form.productId) errors.productId = '请选择或新增商品。'
  if (!form.primaryCategoryId) errors.primaryCategoryId = '请选择一级分类。'
  if (!form.unitId) errors.unitId = '请选择单位。'
  const price = decimalErrors.unitPrice(form.unitPrice)
  const quantity = decimalErrors.quantity(form.quantity)
  const paid = decimalErrors.paidAmount(form.paidAmount)
  if (price) errors.unitPrice = price
  if (quantity) errors.quantity = quantity
  if (paid) errors.paidAmount = paid
  if (!form.fundingChannelId) errors.fundingChannelId = '请选择支付方式。'
  if (!isShanghaiLocalDateTime(form.occurredAt)) errors.occurredAt = '请选择有效消费时间。'
  if (unicodeCodePointLength(form.note.trim()) > 500) errors.note = '备注最多 500 个字符。'
  if (!errors.unitPrice && !errors.quantity) {
    try { calculateExpenseTotal(form.unitPrice, form.quantity) } catch { errors.calculatedAmount = '计算金额超出允许范围。' }
  }
  return errors
}

export function validateExpensePaidMinimum(paidAmount: string, effectiveAdjustmentAmount: string): string | undefined {
  if (!isDecimalInRange(paidAmount, 2, MONEY_MAX) || !isDecimalInRange(effectiveAdjustmentAmount, 2, MONEY_MAX)) {
    return undefined
  }
  if (decimalToScaledInteger(paidAmount, 2) < decimalToScaledInteger(effectiveAdjustmentAmount, 2)) {
    return `实付金额不能低于已生效退款/报销合计 ${formatCny(effectiveAdjustmentAmount)}。`
  }
  return undefined
}

export function expenseRequestFromForm(form: ExpenseFormState): CreateExpenseRequest {
  return {
    productId: form.productId, primaryCategoryId: form.primaryCategoryId,
    ...(form.secondaryCategoryId ? { secondaryCategoryId: form.secondaryCategoryId } : {}),
    unitId: form.unitId, unitPrice: formatEntryDecimal('unitPrice', form.unitPrice), quantity: formatEntryDecimal('quantity', form.quantity),
    paidAmount: formatEntryDecimal('paidAmount', form.paidAmount),
    fundingChannelId: form.fundingChannelId,
    ...(form.purchaseChannelId ? { purchaseChannelId: form.purchaseChannelId } : {}),
    ...(form.locationLabelId ? { locationLabelId: form.locationLabelId } : {}),
    occurredAt: shanghaiLocalDateTimeToIso(form.occurredAt), ...(form.note.trim() ? { note: form.note.trim() } : {}),
  }
}

export function emptyIncomeForm(defaultFundingChannelId?: string | null): IncomeFormState {
  return { incomeName: '', payerId: '', payerName: '', incomeCategoryId: '', amount: '',
    fundingChannelId: defaultFundingChannelId ?? '', occurredAt: toShanghaiLocalDateTime(), note: '' }
}

export function incomeFormFromResponse(value: IncomeResponse): IncomeFormState {
  return { incomeName: value.incomeName, payerId: value.payerId, payerName: value.payerName,
    incomeCategoryId: value.incomeCategoryId, amount: formatDecimalDisplay(value.amount), fundingChannelId: value.fundingChannelId,
    occurredAt: toShanghaiLocalDateTime(new Date(value.occurredAt)), note: value.note ?? '' }
}

export function validateIncomeForm(form: IncomeFormState): Partial<Record<IncomeField, string>> {
  const errors: Partial<Record<IncomeField, string>> = {}
  if (!form.incomeName.trim()) errors.incomeName = '请输入收入名称。'
  else if (unicodeCodePointLength(form.incomeName.trim()) > 200) errors.incomeName = '收入名称最多 200 个字符。'
  if (!form.payerId) errors.payerId = '请选择或新增付款方。'
  if (!form.incomeCategoryId) errors.incomeCategoryId = '请选择收入分类。'
  const amount = decimalErrors.amount(form.amount)
  if (amount) errors.amount = amount
  if (!form.fundingChannelId) errors.fundingChannelId = '请选择收款方式。'
  if (!isShanghaiLocalDateTime(form.occurredAt)) errors.occurredAt = '请选择有效收入时间。'
  if (unicodeCodePointLength(form.note.trim()) > 500) errors.note = '备注最多 500 个字符。'
  return errors
}

export function incomeRequestFromForm(form: IncomeFormState): CreateIncomeRequest {
  return { incomeName: form.incomeName.trim(), payerId: form.payerId, incomeCategoryId: form.incomeCategoryId,
    amount: formatEntryDecimal('amount', form.amount), fundingChannelId: form.fundingChannelId, occurredAt: shanghaiLocalDateTimeToIso(form.occurredAt),
    ...(form.note.trim() ? { note: form.note.trim() } : {}) }
}
