// @vitest-environment jsdom
import { createApp, h, nextTick, reactive, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ExpenseEntryForm from './ExpenseEntryForm.vue'
import IncomeEntryForm from './IncomeEntryForm.vue'
import { LocalError } from '../domain/localError'
import { createMemoryHistory, createRouter } from 'vue-router'
import LedgerEntryPreferenceView from '../views/LedgerEntryPreferenceView.vue'
import { DraftService } from '../data/personal/draftService'
import { flushDrafts } from '../platform/draftLifecycle'
import { useBootstrapStore } from '../stores/bootstrap'
import { usePreferencesStore } from '../stores/preferences'
import { createExpenseProductSelection } from '../domain/expenseProductSelection'
import { emptyExpenseForm } from '../domain/ledgerEntryForm'
import { sanitizeDraft } from '../domain/ledgerDraft'
import { createPinia } from 'pinia'
import { expectQuietForm, expectSaveDisabled, submitForm } from '../../test-support/formStateAssertions'
import { createExpense, type ExpenseResponse } from '../api/expenses'
import type { IncomeResponse } from '../api/incomes'
import type { DailyTemplateSelection } from '../api/dailyTemplates'
import { createIncome } from '../api/incomes'

const api = vi.hoisted(() => ({ expense: vi.fn(), income: vi.fn(), latestExpense: vi.fn(), latestIncome: vi.fn() }))
vi.mock('../api/expenses', () => ({ updateExpense: api.expense, getExpense: api.latestExpense, createExpense: vi.fn(),
  listExpenseProducts: vi.fn(async () => ({ items: [] })), undoCreatedExpense: vi.fn() }))
vi.mock('../api/incomes', () => ({ updateIncome: api.income, getIncome: api.latestIncome, createIncome: vi.fn(),
  listRecentIncomeNames: vi.fn(async () => ({ items: [] })), undoCreatedIncome: vi.fn() }))
vi.mock('../api/dictionaries', () => ({ listDictionaryCandidates: vi.fn(async () => ({ items: [] })),
  getDictionaryItem: vi.fn(async () => ({ id: 'cash', name: '现金' })), createDictionaryItem: vi.fn() }))

const common = { id: 'entry', occurredAt: '2026-11-17T01:00:00.000Z', businessDate: '2026-11-17', fundingChannelId: 'cash',
  fundingChannelName: '现金', createdAt: '2026-11-17T01:00:00.000Z', updatedAt: '2026-11-17T01:00:00.000Z', version: 1 }
const expense: ExpenseResponse = { ...common, productId: 'apple', productName: '苹果', primaryCategoryId: 'fruit', primaryCategoryName: '水果',
  unitId: 'unit', unitName: '斤', unitPrice: '12.3456', quantity: '1.250', calculatedAmount: '15.43', paidAmount: '15.00', effectiveAdjustmentAmount: '0.00' }
const income: IncomeResponse = { ...common, incomeName: '工资', payerId: 'company', payerName: '合成公司', incomeCategoryId: 'salary', incomeCategoryName: '工资', amount: '1000.00' }
let dispose = () => {}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
})
afterEach(() => {
  dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.mocked(createExpense).mockReset()
  vi.mocked(createIncome).mockReset()
  Object.values(api).forEach(mock => mock.mockReset())
})
async function settle() {
  for (let i = 0; i < 20; i++) {
    await nextTick()
  }
}

async function mount(kind: 'expense' | 'income') {
  const host = document.createElement('div')
  document.body.append(host)
  const component = kind === 'expense' ? ExpenseEntryForm : IncomeEntryForm
  const saved = vi.fn()
  const app = createApp({ render: () => h(component as typeof ExpenseEntryForm, { editEntry: (kind === 'expense' ? expense : income) as ExpenseResponse, onSaved: saved }) })
  app.use(createPinia())
  dispose = () => {
    app.unmount()
    host.remove()
  }
  app.mount(host)
  await settle()
  const submit = async () => {
    host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle()
  }
  const changeAmount = (value = '16') => {
    const input = host.querySelector<HTMLInputElement>(kind === 'expense' ? '#expense-paid-amount' : '#income-amount')!
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  return { host, submit, saved, changeAmount }
}

describe('原收支表单消费本地错误与版本', () => {
  async function mountEntry() {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: LedgerEntryPreferenceView }] })
    await router.push('/')
    const host = document.createElement('div')
    document.body.append(host)
    const pinia = createPinia()
    useBootstrapStore(pinia).datasetId = 'test-ledger'
    const preferences = usePreferencesStore(pinia)
    preferences.values.defaultFundingChannelId = 'cash'
    const app = createApp(LedgerEntryPreferenceView).use(pinia).use(router)
    dispose = () => { app.unmount(); host.remove() }
    app.mount(host)
    await settle()
    const input = (id: string) => host.querySelector<HTMLInputElement>('#' + id)!
    const fill = (id: string, value: string) => {
      input(id).value = value
      input(id).dispatchEvent(new Event('input', { bubbles: true }))
    }
    const button = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '清理')!
    expect(button.matches('.compact-action.danger-text')).toBe(true)
    return { host, button, input, fill, preferences }
  }

  it.each([
    ['EXPENSE', 'expense-unit-price', '100000000'],
    ['INCOME', 'income-amount', '1000000000'],
  ] as const)('%s 空表、半成品、失焦、明确超限、修正和清理均按字段反馈', async (type, id, over) => {
    vi.spyOn(DraftService.prototype, 'read').mockResolvedValue({})
    const saveDraft = vi.spyOn(DraftService.prototype, 'save').mockResolvedValue(undefined)
    const { host, input, fill, preferences, button } = await mountEntry()
    preferences.values.recentEntryType = type
    await settle()
    expectQuietForm(host)
    expectSaveDisabled(host)
    expect(button.disabled).toBe(true)
    submitForm(host)
    button.dispatchEvent(new MouseEvent('click'))
    await settle()
    await flushDrafts()
    expect(saveDraft).not.toHaveBeenCalled()
    expectQuietForm(host)
    fill(id, '1.')
    await settle()
    expectQuietForm(host)
    expectSaveDisabled(host)
    expect(button.disabled).toBe(false)
    submitForm(host)
    input(id).dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await settle()
    expect(host.querySelectorAll('.field-error')).toHaveLength(1)
    expect(input(id).getAttribute('aria-invalid')).toBe('true')
    fill(id, '1.2')
    await settle()
    expectQuietForm(host)
    expectSaveDisabled(host)
    fill(id, over)
    await settle()
    expect(input(id).getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelectorAll('.field-error')).toHaveLength(1)
    submitForm(host)
    button.click()
    await settle()
    expectQuietForm(host)
    expectSaveDisabled(host)
    expect(button.disabled).toBe(true)
    expect(createExpense).not.toHaveBeenCalled()
    expect(createIncome).not.toHaveBeenCalled()
  })

  it('超过收入上限时优先说明上限，增加小数位不撤销提示，修正后再按精度校验', async () => {
    const { host, changeAmount, submit } = await mount('income')
    const amount = host.querySelector<HTMLInputElement>('#income-amount')!
    const message = () => host.querySelector('#income-amount-error')?.textContent
    for (const value of ['1000000000.00', '1000000000.001', '999999999.991']) {
      changeAmount(value)
      await settle()
      expect(message()).toBe('收入金额不能超过 999,999,999.99。')
      expect(amount.getAttribute('aria-invalid')).toBe('true')
      expectSaveDisabled(host)
      await submit()
    }
    changeAmount('999999999.990')
    await settle()
    expectQuietForm(host)
    expectSaveDisabled(host)
    amount.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await settle()
    expect(message()).toBe('收入金额最多 2 位小数。')
    changeAmount('999999999.99')
    await settle()
    expectQuietForm(host)
    expect(host.querySelector<HTMLButtonElement>('.entry-savebar [type=submit]')!.disabled).toBe(false)
    expect(api.income).not.toHaveBeenCalled()
  })

  it('量价只在失焦后去尾零，自动和手动实付各自保留，超精度草稿不能变成有效输入', async () => {
    vi.spyOn(DraftService.prototype, 'read').mockResolvedValue({ unitPrice: '3.50000', quantity: '1.250' })
    const save = vi.spyOn(DraftService.prototype, 'save').mockResolvedValue(undefined)
    const { input, fill, host } = await mountEntry()
    const blur = async (id: string) => {
      input(id).dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      await settle()
    }
    const price = 'expense-unit-price', quantity = 'expense-quantity', paid = 'expense-paid-amount'
    expect(input(quantity).value).toBe('1.25')
    await blur(price)
    expect(input(price).value).toBe('3.50000')
    expect(input(price).getAttribute('aria-invalid')).toBe('true')
    expectSaveDisabled(host)
    fill(quantity, '1.000')
    fill(price, '3.5000')
    await settle()
    expect(input(price).value).toBe('3.5000')
    expect(input(quantity).value).toBe('1.000')
    expect(input(paid).value).toBe('3.5')
    expect(host.textContent).toContain('计算金额 ¥3.5')
    expect(host.textContent).not.toContain('¥3.50')
    await blur(price)
    await blur(quantity)
    expect(input(price).value).toBe('3.5')
    expect(input(quantity).value).toBe('1')
    fill(paid, '3.20')
    await settle()
    expect(input(paid).value).toBe('3.20')
    await blur(paid)
    fill(quantity, '1.200')
    await blur(quantity)
    expect(input(paid).value).toBe('3.2')
    expect(input(quantity).value).toBe('1.2')
    await flushDrafts()
    expect(save).toHaveBeenLastCalledWith('test-ledger', 'EXPENSE',
      expect.objectContaining({ unitPrice: '3.5', quantity: '1.2', paidAmount: '3.2' }))
    expect(createExpense).not.toHaveBeenCalled()
  })

  it('旧草稿自动量价精简后仍能撤回，手动修改的数量不随换商品撤回', () => {
    const form = { ...emptyExpenseForm(), productId: 'old', unitPrice: '3.5', quantity: '1.2' }
    const selection = createExpenseProductSelection(form)
    selection.restore(JSON.stringify({ version: 1, productId: 'old', paidManual: false, rollback: {
      unitPrice: { before: '2.0500', applied: '3.5000' }, quantity: { before: '1', applied: '1.200' },
    } }))
    selection.touch('quantity')
    selection.select({ id: 'new', name: '苹果' })
    expect(form).toMatchObject({ unitPrice: '2.05', quantity: '1.2' })
    selection.select({ id: 'next', name: '橙子', lastUnitPrice: '3.5000' })
    expect(form).toMatchObject({ unitPrice: '3.5', paidAmount: '4.2' })
  })

  it.each(['expense', 'income'] as const)('%s 失焦去零不改变重试身份，超精度尾零保留并阻止提交', async kind => {
    const update = kind === 'expense' ? api.expense : api.income
    update.mockRejectedValue(new LocalError('LOCAL_DATABASE_FAILED', '稍后重试', { retryable: true }))
    const { host, changeAmount, submit } = await mount(kind)
    const field = host.querySelector<HTMLInputElement>(kind === 'expense' ? '#expense-paid-amount' : '#income-amount')!
    const blur = () => field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    changeAmount('3.500')
    blur()
    await submit()
    expect(field.value).toBe('3.500')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(update).not.toHaveBeenCalled()
    changeAmount('3.50')
    await submit()
    expect(field.value).toBe('3.50')
    blur()
    await settle()
    expect(field.value).toBe('3.5')
    await submit()
    expect(update).toHaveBeenCalledTimes(2)
    expect(update.mock.calls[1]).toEqual(update.mock.calls[0])
  })

  it('空表和无效量价不报总额超限，合法量价的乘积超限才提示', async () => {
    vi.spyOn(DraftService.prototype, 'read').mockResolvedValue({})
    vi.spyOn(DraftService.prototype, 'save').mockResolvedValue(undefined)
    const { button, input, fill } = await mountEntry()
    const overflow = '计算金额超出允许范围'
    expect(document.body.textContent).not.toContain(overflow)
    expect(input('expense-paid-amount').hasAttribute('aria-invalid')).toBe(false)
    fill('expense-quantity', '')
    fill('expense-unit-price', '99999999.9999')
    await settle()
    expect(document.body.textContent).not.toContain(overflow)
    fill('expense-quantity', '0')
    await settle()
    expect(document.body.textContent).not.toContain('数量须大于 0')
    input('expense-quantity').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await settle()
    expect(document.body.textContent).toContain('数量须大于 0')
    expect(document.body.textContent).not.toContain(overflow)
    fill('expense-quantity', '11')
    await settle()
    expect(document.body.textContent).toContain(overflow)
    fill('expense-quantity', '1')
    await settle()
    expect(document.body.textContent).not.toContain(overflow)
    fill('expense-unit-price', '')
    await settle()
    expect(document.body.textContent).not.toContain(overflow)
    button.click()
    await settle()
    expect(document.body.textContent).not.toContain(overflow)
    expect(button.disabled).toBe(true)
  })

  it('默认值和时间流逝不启用清理，手动改回后不再保存空草稿', async () => {
    vi.useFakeTimers()
    vi.spyOn(DraftService.prototype, 'read').mockResolvedValue({})
    const save = vi.spyOn(DraftService.prototype, 'save').mockResolvedValue(undefined)
    const { button, input, fill } = await mountEntry()
    expect(button.disabled).toBe(true)
    const initial = input('expense-occurred-at').value
    await vi.advanceTimersByTimeAsync(120000)
    fill('expense-occurred-at', '2025-01-01T10:00')
    await settle()
    expect(button.disabled).toBe(false)
    fill('expense-occurred-at', initial)
    await settle()
    expect(button.disabled).toBe(true)
    fill('expense-quantity', '')
    await settle()
    expect(button.disabled).toBe(false)
    await flushDrafts()
    expect(save).toHaveBeenLastCalledWith('test-ledger', 'EXPENSE', expect.objectContaining({ quantity: '' }))
    fill('expense-quantity', '1')
    await settle()
    expect(button.disabled).toBe(true)
    await flushDrafts()
    expect(save).toHaveBeenLastCalledWith('test-ledger', 'EXPENSE', {})
  })

  it('恢复期间无法清理、编辑或提交，未完成的小数随草稿恢复且不提前报错', async () => {
    let restore!: (value: Record<string, string>) => void
    const pending = new Promise<Record<string, string>>(resolve => { restore = resolve })
    vi.spyOn(DraftService.prototype, 'read').mockReturnValue(pending)
    const save = vi.spyOn(DraftService.prototype, 'save').mockResolvedValue(undefined)
    const { host, button, input } = await mountEntry()
    expect(input('expense-unit-price').disabled).toBe(true)
    expect(button.disabled).toBe(true)
    expectSaveDisabled(host)
    submitForm(host)
    restore({ unitPrice: '1.' })
    await settle()
    expect(input('expense-unit-price').value).toBe('1.')
    expect(input('expense-unit-price').disabled).toBe(false)
    expect(button.disabled).toBe(false)
    expectQuietForm(host)
    expectSaveDisabled(host)
    expect(createExpense).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it('恢复有效草稿启用清理，清理后禁用', async () => {
    vi.spyOn(DraftService.prototype, 'read').mockResolvedValue({ note: '草稿备注' })
    vi.spyOn(DraftService.prototype, 'save').mockResolvedValue(undefined)
    const { button, host } = await mountEntry()
    expectQuietForm(host)
    expectSaveDisabled(host)
    expect(button.disabled).toBe(false)
    button.click()
    await settle()
    expect(button.disabled).toBe(true)
  })

  it('清理只重置当前类型，保留另一类草稿和初始数量', async () => {
    vi.spyOn(DraftService.prototype, 'read').mockResolvedValue({})
    vi.spyOn(DraftService.prototype, 'save').mockResolvedValue(undefined)
    const { button, input, fill, preferences } = await mountEntry()
    const clear = () => {
      expect(button.disabled).toBe(false)
      button.click()
    }
    fill('expense-unit-price', '12')
    fill('expense-quantity', '3')
    await settle()
    fill('expense-unit-price', '')
    await settle()
    expect(input('expense-paid-amount').value).toBe('36')
    expect(document.body.textContent).toContain('计算金额 —')
    expect(document.body.textContent).not.toContain('高于计算金额')
    preferences.values.recentEntryType = 'INCOME'
    await settle()
    expect(button.disabled).toBe(true)
    fill('income-amount', '18')
    await settle()
    expect(button.disabled).toBe(false)
    fill('income-amount', '')
    await settle()
    expect(button.disabled).toBe(true)
    fill('income-amount', '18')
    await settle()
    clear()
    await settle()
    expect(button.disabled).toBe(true)
    expect(input('income-amount').value).toBe('')
    preferences.values.recentEntryType = 'EXPENSE'
    await settle()
    expect(input('expense-paid-amount').value).toBe('36')
    clear()
    await settle()
    expect(input('expense-paid-amount').value).toBe('')
    expect(input('expense-quantity').value).toBe('1')
    expect(button.disabled).toBe(true)
  })
  it('清商品保留其他值，草稿显式清空不重新套用默认值', () => {
    const form = emptyExpenseForm('cash')
    const selection = createExpenseProductSelection(form)
    selection.select({ id: 'apple', name: '苹果', lastUnitPrice: '3', unitId: 'kg', primaryCategoryId: 'fruit' })
    const before = { ...form }
    selection.clear()
    expect(form).toEqual({ ...before, productId: '', productName: '' })
    expect(sanitizeDraft('EXPENSE', { quantity: '', fundingChannelId: '' })).toEqual({ quantity: '', fundingChannelId: '' })
  })
  it('错误悬浮提示两秒自动关闭，字段错误仍保留', async () => {
    vi.useFakeTimers()
    api.income.mockRejectedValue(new LocalError('VALIDATION_FAILED', '字典已停用',
      { fieldErrors: [{ field: 'fundingChannelId', message: '请选择启用的方式' }] }))
    const { host, submit, changeAmount } = await mount('income')
    changeAmount()
    await submit()
    await vi.advanceTimersByTimeAsync(1200)
    await submit()
    expect(api.income).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1999)
    expect(document.querySelector('.app-toast[role="alert"]')?.textContent).toContain('字典已停用')
    await vi.advanceTimersByTimeAsync(51)
    expect(document.querySelector('.app-toast')).toBeNull()
    expect(host.textContent).toContain('请选择启用的方式')
  })
  it.each([false, true])('收入模板回填与保存后清理状态正确，提示关闭仍可撤销（继续填报 %s）', async continueEntry => {
    vi.useFakeTimers()
    vi.mocked(createIncome).mockResolvedValue(income)
    const host = document.createElement('div')
    document.body.append(host)
    const props = reactive<{ templateRevision: number, templateSelection?: DailyTemplateSelection }>({ templateRevision: 0 })
    const form = ref<InstanceType<typeof IncomeEntryForm>>()
    const app = createApp({ render: () => h(IncomeEntryForm, { ...props, ref: form }) })
    app.use(createPinia())
    dispose = () => { app.unmount(); host.remove() }
    app.mount(host)
    await settle()
    // 在草稿恢复后沿正式模板入口填充，不直接修改组件内部状态。
    props.templateSelection = { id: 'template', entryType: 'INCOME', displayName: '工资', incomeName: '工资',
      incomeAmount: '1000.00', payerId: 'company', payerName: '合成公司', incomeCategoryId: 'salary',
      incomeCategoryName: '工资', fundingChannelId: 'cash', fundingChannelName: '现金', unavailableFields: [] }
    props.templateRevision = 1
    await settle()
    expect(form.value?.canReset).toBe(true)
    if (continueEntry) {
      const continueButton = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === '保存并继续')!
      continueButton.click()
    } else {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    }
    await settle()
    expect(form.value?.canReset).toBe(continueEntry)
    expectSaveDisabled(host)
    expect(host.querySelector('.field-error, [aria-invalid="true"]')).toBeNull()
    expect(createIncome).toHaveBeenCalledTimes(1)
    expect(createIncome).toHaveBeenCalledWith(expect.objectContaining({ incomeName: '工资', amount: '1000' }), expect.any(String))
    expect(document.querySelector('.app-toast[role="status"]')?.textContent).toContain('收入已保存，可撤销本次保存。')
    await vi.advanceTimersByTimeAsync(1999)
    expect(document.querySelector('.app-toast')).not.toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(document.querySelector('.app-toast')?.hasAttribute('inert')).toBe(true)
    // Vue 的退场节点在两帧后移除；两秒边界先核对不可交互，再核对 DOM 回收。
    await vi.advanceTimersByTimeAsync(50)
    expect(document.querySelector('.app-toast')).toBeNull()
    const summary = host.querySelector('.saved-entry-summary')!
    expect(summary.textContent).toContain('刚刚保存')
    expect(summary.textContent).toContain('工资')
    expect(summary.textContent).toContain('1,000')
    expect(summary.textContent).toContain('合成公司 · 工资 · 现金')
    expect(summary.querySelector('button')?.textContent).toBe('撤销')
    expect(summary.querySelector('button')?.disabled).toBe(false)
    expect(host.querySelector<HTMLInputElement>('#income-amount')?.value).toBe('')
  })
  it.each(['expense', 'income'] as const)('%s 编辑未改、等值金额、无效输入和改回原值均不提交', async kind => {
    const { host, submit, changeAmount } = await mount(kind)
    const button = host.querySelector<HTMLButtonElement>('.entry-savebar [type=submit]')!
    const original = kind === 'expense' ? '15' : '1000'
    expect(button.disabled).toBe(true)
    await submit()
    for (const value of [original + '.00', '', '16', original]) {
      changeAmount(value)
      await settle()
      expect(button.disabled).toBe(value !== '16')
      if (button.disabled) await submit()
    }
    expect(kind === 'expense' ? api.expense : api.income).not.toHaveBeenCalled()
  })

  it('编辑单价重算计算额，保留手动实付', async () => {
    const { host } = await mount('expense')
    expect(host.querySelector<HTMLInputElement>('#expense-quantity')!.value).toBe('1.25')
    const price = host.querySelector<HTMLInputElement>('#expense-unit-price')!
    price.value = '13'
    price.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    expect(host.querySelector<HTMLInputElement>('#expense-paid-amount')!.value).toBe('15')
    expect(host.textContent).toContain('16.25')
  })
  it.each(['expense', 'income'] as const)('%s 字段错误/存储失败保留输入，不发出成功；原内容重试复用操作 ID', async kind => {
    const update = kind === 'expense' ? api.expense : api.income
    update.mockRejectedValueOnce(new LocalError('VALIDATION_FAILED', '字典已停用', { fieldErrors: [{ field: 'fundingChannelId', message: '请选择启用的方式' }] }))
      .mockRejectedValueOnce(new LocalError('LOCAL_DATABASE_FAILED', '本地操作未完成', { retryable: true }))
    const { host, submit, saved, changeAmount } = await mount(kind)
    changeAmount()
    const field = host.querySelector<HTMLInputElement>(`#${kind}-${kind === 'expense' ? 'paid-amount' : 'amount'}`)!
    await submit()
    expect(host.textContent).toContain('请选择启用的方式')
    expect(field.value).toBe('16')
    await submit()
    expect(update).toHaveBeenCalledTimes(2)
    expect(update.mock.calls[0]![2]).toBe(update.mock.calls[1]![2])
    expect(saved).not.toHaveBeenCalled()
  })
  it('冲突时改动的收入金额也在保留输入后重新校验', async () => {
    api.income.mockRejectedValueOnce(new LocalError('LEDGER_VERSION_CONFLICT', '账目已变化'))
    api.latestIncome.mockResolvedValue({ ...income, version: 2 })
    const { host, submit, changeAmount } = await mount('income')
    changeAmount('2')
    await submit()
    changeAmount('0')
    await settle()
    const retain = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '保留输入并重新确认')!
    retain.click()
    await settle()
    expect(host.querySelector('#income-amount-error')?.textContent).toBe('收入金额须大于 0。')
    expectSaveDisabled(host)
    await submit()
    expect(api.income).toHaveBeenCalledOnce()
  })

  it('保留输入后按最新调整下限立即标记实付，修正后才能以新版本保存', async () => {
    api.expense.mockRejectedValueOnce(new LocalError('LEDGER_VERSION_CONFLICT', '账目已变化'))
      .mockResolvedValue({ ...expense, version: 3, paidAmount: '3.00' })
    api.latestExpense.mockResolvedValue({ ...expense, version: 2, effectiveAdjustmentAmount: '3.00' })
    const { host, submit, saved, changeAmount } = await mount('expense')
    changeAmount('2')
    await submit()
    const retain = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '保留输入并重新确认')!
    retain.click()
    await settle()
    const input = host.querySelector<HTMLInputElement>('#expense-paid-amount')!
    expect(input.value).toBe('2')
    expect(host.querySelector('#expense-paid-amount-error')?.textContent).toContain('不能低于已生效退款/报销合计 ¥3')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expectSaveDisabled(host)
    await submit()
    expect(api.expense).toHaveBeenCalledOnce()
    changeAmount('3')
    await settle()
    expect(host.querySelector('.field-error')).toBeNull()
    expect(input.hasAttribute('aria-invalid')).toBe(false)
    await submit()
    expect(api.expense.mock.calls[1]![1].version).toBe(2)
    expect(saved).toHaveBeenCalledOnce()
  })

  it.each(['expense', 'income'] as const)('%s 冲突后保留输入重新确认，版本变化生成新操作 ID', async kind => {
    const update = kind === 'expense' ? api.expense : api.income
    const latest = kind === 'expense' ? api.latestExpense : api.latestIncome
    const value = kind === 'expense' ? expense : income
    update.mockRejectedValueOnce(new LocalError('LEDGER_VERSION_CONFLICT', '账目已变化')).mockResolvedValue({ ...value, version: 3 })
    latest.mockResolvedValue({ ...value, version: 2 })
    const { host, submit, saved, changeAmount } = await mount(kind)
    changeAmount()
    await submit()
    expect(host.querySelector('.edit-conflict')).not.toBeNull()
    const retain = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === '保留输入并重新确认')!
    retain.click()
    await settle()
    expect(saved).not.toHaveBeenCalled()
    await submit()
    expect(update.mock.calls[1]![1].version).toBe(2)
    expect(update.mock.calls[1]![2]).not.toBe(update.mock.calls[0]![2])
    expect(saved).toHaveBeenCalledTimes(1)
  })
})
