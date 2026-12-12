// @vitest-environment jsdom
import { createApp, h, nextTick, reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ExpenseEntryForm from './ExpenseEntryForm.vue'
import IncomeEntryForm from './IncomeEntryForm.vue'
import { LocalError } from '../domain/localError'
import { createMemoryHistory, createRouter } from 'vue-router'
import LedgerEntryPreferenceView from '../views/LedgerEntryPreferenceView.vue'
import { usePreferencesStore } from '../stores/preferences'
import { createExpenseProductSelection } from '../domain/expenseProductSelection'
import { emptyExpenseForm } from '../domain/ledgerEntryForm'
import { sanitizeDraft } from '../domain/ledgerDraft'
import { createPinia } from 'pinia'
import type { ExpenseResponse } from '../api/expenses'
import type { IncomeResponse } from '../api/incomes'
import type { DailyTemplateSelection } from '../api/dailyTemplates'
import { createIncome } from '../api/incomes'

const api = vi.hoisted(() => ({ expense: vi.fn(), income: vi.fn(), latestExpense: vi.fn(), latestIncome: vi.fn() }))
vi.mock('../api/expenses', () => ({ updateExpense: api.expense, getExpense: api.latestExpense, createExpense: vi.fn(),
  listExpenseProducts: vi.fn(async () => ({ items: [] })), undoCreatedExpense: vi.fn() }))
vi.mock('../api/incomes', () => ({ updateIncome: api.income, getIncome: api.latestIncome, createIncome: vi.fn(),
  listRecentIncomeNames: vi.fn(async () => ({ items: [] })), undoCreatedIncome: vi.fn() }))
vi.mock('../api/dictionaries', () => ({ listDictionaryCandidates: vi.fn(async () => ({ items: [] })),
  getDictionaryItem: vi.fn(), createDictionaryItem: vi.fn() }))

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
  return { host, submit, saved }
}

describe('原收支表单消费本地错误与版本', () => {
  it('清理只重置当前类型，保留另一类草稿和初始数量', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: LedgerEntryPreferenceView }] })
    await router.push('/')
    const host = document.createElement('div')
    document.body.append(host)
    const pinia = createPinia()
    const preferences = usePreferencesStore(pinia)
    const app = createApp(LedgerEntryPreferenceView).use(pinia).use(router)
    dispose = () => { app.unmount(); host.remove() }
    app.mount(host)
    await settle()
    const input = (id: string) => host.querySelector<HTMLInputElement>('#' + id)!
    const fill = (id: string, value: string) => {
      input(id).value = value
      input(id).dispatchEvent(new Event('input', { bubbles: true }))
    }
    const clear = () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '清理')!.click()
    fill('expense-unit-price', '12')
    fill('expense-quantity', '3')
    await settle()
    fill('expense-unit-price', '')
    await settle()
    expect(input('expense-paid-amount').value).toBe('36')
    preferences.values.recentEntryType = 'INCOME'
    await settle()
    fill('income-amount', '18')
    await settle()
    clear()
    await settle()
    expect(input('income-amount').value).toBe('')
    preferences.values.recentEntryType = 'EXPENSE'
    await settle()
    expect(input('expense-paid-amount').value).toBe('36')
    clear()
    await settle()
    expect(input('expense-paid-amount').value).toBe('')
    expect(input('expense-quantity').value).toBe('1')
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
    api.income.mockRejectedValueOnce(new LocalError('VALIDATION_FAILED', '字典已停用',
      { fieldErrors: [{ field: 'fundingChannelId', message: '请选择启用的方式' }] }))
    const { host, submit } = await mount('income')
    await submit()
    await vi.advanceTimersByTimeAsync(1999)
    expect(document.querySelector('.app-toast[role="alert"]')?.textContent).toContain('字典已停用')
    await vi.advanceTimersByTimeAsync(51)
    expect(document.querySelector('.app-toast')).toBeNull()
    expect(host.textContent).toContain('请选择启用的方式')
  })
  it('收入保存并继续显示准确成功提示；两秒关闭提示后仍保留保存摘要与撤销入口', async () => {
    vi.useFakeTimers()
    vi.mocked(createIncome).mockResolvedValue(income)
    const host = document.createElement('div')
    document.body.append(host)
    const props = reactive<{ templateRevision: number, templateSelection?: DailyTemplateSelection }>({ templateRevision: 0 })
    const app = createApp({ render: () => h(IncomeEntryForm, props) })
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
    const continueButton = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === '保存并继续')!
    continueButton.click()
    await settle()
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
  it('编辑单价重算计算额，保留手动实付', async () => {
    const { host } = await mount('expense')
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
    const { host, submit, saved } = await mount(kind)
    const field = host.querySelector<HTMLInputElement>(`#${kind}-${kind === 'expense' ? 'paid-amount' : 'amount'}`)!
    await submit()
    expect(host.textContent).toContain('请选择启用的方式')
    expect(field.value).toBe(kind === 'expense' ? '15' : '1000')
    await submit()
    expect(update).toHaveBeenCalledTimes(2)
    expect(update.mock.calls[0]![2]).toBe(update.mock.calls[1]![2])
    expect(saved).not.toHaveBeenCalled()
  })
  it.each(['expense', 'income'] as const)('%s 冲突后保留输入重新确认，版本变化生成新操作 ID', async kind => {
    const update = kind === 'expense' ? api.expense : api.income
    const latest = kind === 'expense' ? api.latestExpense : api.latestIncome
    const value = kind === 'expense' ? expense : income
    update.mockRejectedValueOnce(new LocalError('LEDGER_VERSION_CONFLICT', '账目已变化')).mockResolvedValue({ ...value, version: 3 })
    latest.mockResolvedValue({ ...value, version: 2 })
    const { host, submit, saved } = await mount(kind)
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
