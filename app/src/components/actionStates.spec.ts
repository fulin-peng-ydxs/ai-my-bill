// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref, type VNode } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LocalError } from '../domain/localError'
import { useFilterActions } from '../composables/useFilterActions'
import type { LedgerFilters } from '../api/ledgerEntries'
import type { ReportFilters } from '../api/reports'
import ExpenseAdjustmentForm from './ExpenseAdjustmentForm.vue'
import { expectQuietForm, expectSaveDisabled, submitForm } from '../../test-support/formStateAssertions'
import FilterDateRange from './FilterDateRange.vue'
import FilterSheet from './FilterSheet.vue'
import DailyEntryPicker from './DailyEntryPicker.vue'
import DataExportAction from './DataExportAction.vue'
import DictionaryDetailView from '../views/me/dictionaries/DictionaryDetailView.vue'

const api = vi.hoisted(() => ({
  adjustment: vi.fn(), create: vi.fn(), rename: vi.fn(), select: vi.fn(), remove: vi.fn(), createExport: vi.fn(), cancelExport: vi.fn(),
}))
vi.mock('../api/expenseAdjustments', () => ({ createExpenseAdjustment: api.adjustment }))
vi.mock('../api/dictionaries', () => ({
  listDictionaryItems: async () => ({ page: 0, total: 1, items: [{ id: 'one', name: 'Apple', status: 'ACTIVE' }] }),
  createDictionaryItem: api.create, renameDictionaryItem: api.rename,
}))
vi.mock('../api/dailyTemplates', () => ({
  listDailyTemplates: async () => ({ items: [{ id: 'one', entryType: 'EXPENSE', displayName: '苹果', amount: '2.00' }] }),
  selectDailyTemplate: api.select, removeDailyTemplate: api.remove,
}))
vi.mock('../api/exports', () => ({ createExport: api.createExport, cancelExport: api.cancelExport }))
// 只隔离原生弹层，保留真实表单、保存栏和操作事件。
vi.mock('./AppDrawer.vue', () => ({ default: defineComponent({
  props: ['open'], setup: (props, { slots }) => () => props.open ? h('section', [slots.default?.(), slots.footer?.()]) : null,
}) }))
vi.mock('./AppDialog.vue', () => ({ default: defineComponent({
  props: ['open', 'busy', 'confirmDisabled', 'confirmLabel'], emits: ['confirm'],
  setup: (props, { slots, emit }) => () => props.open ? h('section', [slots.default?.(),
    h('button', { disabled: props.busy || props.confirmDisabled, onClick: () => emit('confirm') }, props.confirmLabel)]) : null,
}) }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

let dispose = () => {}
async function settle() { for (let i = 0; i < 12; i++) await nextTick() }
async function mount(render: () => VNode, path = '/product') {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:type', component: DictionaryDetailView }] })
  await router.push(path)
  const root = document.createElement('div')
  document.body.append(root)
  const app = createApp({ render }).use(createPinia()).use(router)
  dispose = () => { app.unmount(); root.remove() }
  app.mount(root)
  await settle()
  return root
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
})
afterEach(() => {
  dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!

it('字典同级只有一项不能排序，等价名称点击和回车均不改名', async () => {
  const root = await mount(() => h(DictionaryDetailView))
  expect(root.querySelector<HTMLButtonElement>('.reorder-handle')!.disabled).toBe(true)
  root.querySelector<HTMLButtonElement>('[aria-label="管理Apple"]')!.click()
  await settle()
  button('修改名称').click()
  await settle()
  const input = document.querySelector<HTMLInputElement>('#dictionary-name')!
  const change = async (name: string) => {
    input.value = name
    input.dispatchEvent(new Event('input'))
    await settle()
  }
  for (const name of ['Apple', '  ', 'ＡＰＰＬＥ']) {
    await change(name)
    expect(button('保存名称').disabled).toBe(true)
    expect(root.querySelector('.field-error')).toBeNull()
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await settle()
    expect(input.hasAttribute('aria-invalid')).toBe(!name.trim())
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  }
  expect(api.rename).not.toHaveBeenCalled()
  await change('Pear')
  api.rename.mockResolvedValue({ id: 'one', name: 'Pear' })
  button('保存名称').click()
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await settle()
  expect(api.rename).toHaveBeenCalledTimes(1)
})

it('字典改名失败时操作错误独立于名称，重试后按实际字段反馈', async () => {
  const root = await mount(() => h(DictionaryDetailView))
  root.querySelector<HTMLButtonElement>('[aria-label="管理Apple"]')!.click()
  await settle()
  button('修改名称').click()
  await settle()
  const name = root.querySelector<HTMLInputElement>('#dictionary-name')!
  function change(value: string) {
    name.value = value
    name.dispatchEvent(new Event('input'))
  }
  change('Pear')
  await settle()
  api.rename.mockRejectedValueOnce(new LocalError('LOCAL_DATABASE_FAILED', '本地数据库不可用', { retryable: true }))
    .mockRejectedValueOnce(new LocalError('VALIDATION_FAILED', '名称有误', {
      fieldErrors: [{ field: 'name', message: '名称重复' }],
    }))
  button('保存名称').click()
  await settle()
  expect(root.textContent).toContain('本地数据库不可用')
  expect(name.hasAttribute('aria-invalid')).toBe(false)
  expect(root.querySelector('#dictionary-name-error')).toBeNull()
  change('Peach')
  await settle()
  expect(root.textContent).toContain('本地数据库不可用')
  button('保存名称').click()
  await settle()
  expect(root.textContent).not.toContain('本地数据库不可用')
  expect(root.querySelector('#dictionary-name-error')?.textContent).toBe('名称重复')
  change('Plum')
  await settle()
  expectQuietForm(root)
})

it('父分类错误只标记父分类，修改名称不消除该错误，清除父分类时消除', async () => {
  const root = await mount(() => h(DictionaryDetailView), '/expense-category')
  root.querySelector<HTMLButtonElement>('.dictionary-add-button')!.click()
  await settle()
  const name = root.querySelector<HTMLInputElement>('#dictionary-name')!
  name.value = '水果'
  name.dispatchEvent(new Event('input'))
  const parent = root.querySelector<HTMLElement>('#dictionary-parent')!
  // jsdom 没有真实布局，给候选锚点提供可见位置，避免按离屏处理。
  parent.getBoundingClientRect = () => new DOMRect(20, 120, 260, 44)
  parent.click()
  await settle()
  document.querySelector<HTMLButtonElement>('[role=option]')!.click()
  await settle()
  api.create.mockRejectedValueOnce(new LocalError('VALIDATION_FAILED', '父分类无效', {
    fieldErrors: [{ field: 'parentId', message: '不能在已停用分类下新增。' }],
  }))
  name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await settle()
  expect(api.create).toHaveBeenCalledWith('expense-category', '水果', 'one')
  expect(parent.getAttribute('aria-invalid')).toBe('true')
  expect(name.hasAttribute('aria-invalid')).toBe(false)
  name.value = '果品'
  name.dispatchEvent(new Event('input'))
  await settle()
  expect(root.textContent).toContain('不能在已停用分类下新增。')
  parent.click()
  await settle()
  document.querySelector<HTMLButtonElement>('[aria-label="清除选择"]')!.click()
  await settle()
  expectQuietForm(root)
})

it.each(['明细', '报表'])('%s 仅应用有效差异，移除已有条件也算变更', async kind => {
  const base: ReportFilters | LedgerFilters = kind === '明细'
    ? { type: 'ALL', lifecycle: 'ACTIVE', query: '', range: 'TODAY' }
    : { scope: 'ALL', query: '', range: 'THIS_MONTH' }
  const applied = ref<LedgerFilters | ReportFilters>({ ...base, fundingChannelId: 'cash' })
  const draft = ref({ ...applied.value })
  const open = ref(true)
  const { canApply, dateErrors, touchDate } = useFilterActions(open, draft, applied)
  const apply = vi.fn()
  const prefix = kind === '明细' ? 'ledger' : 'report'
  const root = await mount(() => h(FilterSheet, { id: 'filters', open: open.value, canApply: canApply.value, onApply: apply },
    () => draft.value.range === 'CUSTOM' ? h(FilterDateRange, {
      prefix, errors: dateErrors.value, onTouch: touchDate,
      startDate: draft.value.startDate, endDate: draft.value.endDate,
      'onUpdate:startDate': value => { draft.value.startDate = value },
      'onUpdate:endDate': value => { draft.value.endDate = value },
    }) : null))
  const submit = () => root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
  expect(button('应用筛选').disabled).toBe(true)
  submit()
  draft.value.range = 'CUSTOM'
  await settle()
  expectQuietForm(root)
  expect(button('应用筛选').disabled).toBe(true)
  const start = root.querySelector<HTMLInputElement>('#' + prefix + '-start-date')!
  const end = root.querySelector<HTMLInputElement>('#' + prefix + '-end-date')!
  function expectError(input: HTMLInputElement, message: string) {
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toBe(input.id + '-error')
    expect(document.getElementById(input.id + '-error')?.textContent).toBe(message)
  }
  start.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await settle()
  expectError(start, '请选择开始日期。')
  expect(end.hasAttribute('aria-describedby')).toBe(false)
  end.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await settle()
  expectError(start, '请选择开始日期。')
  expectError(end, '请选择结束日期。')
  start.value = '2026-01-02'
  start.dispatchEvent(new Event('input'))
  await settle()
  expect(start.hasAttribute('aria-invalid')).toBe(false)
  expect(start.hasAttribute('aria-describedby')).toBe(false)
  expectError(end, '请选择结束日期。')
  end.value = '2026-01-01'
  end.dispatchEvent(new Event('input'))
  await settle()
  expectError(end, '结束日期不能早于开始日期。')
  expect(root.querySelectorAll('.field-error')).toHaveLength(1)
  submit()
  expect(apply).not.toHaveBeenCalled()
  end.value = start.value
  end.dispatchEvent(new Event('input'))
  await settle()
  expectQuietForm(root)
  expect(button('应用筛选').disabled).toBe(false)
  open.value = false
  draft.value = { ...base, range: 'CUSTOM' }
  open.value = true
  await settle()
  expectQuietForm(root)
  expect(button('应用筛选').disabled).toBe(true)
  draft.value.startDate = '2026-01-02'
  await settle()
  expectQuietForm(root)
  draft.value.endDate = '2026-02-30'
  await settle()
  expectError(end, '请选择结束日期。')
  expect(button('应用筛选').disabled).toBe(true)
  draft.value = { ...base }
  await settle()
  expect(button('应用筛选').disabled).toBe(false)
  submit()
  expect(apply).toHaveBeenCalledOnce()
})

it('模板回填中不能重复选择或移除，失败后允许重试', async () => {
  const root = await mount(() => h(DailyEntryPicker, { entryType: 'EXPENSE' }))
  button('日常支出').click()
  await settle()
  const choice = root.querySelector<HTMLButtonElement>('.daily-template-choice')!
  const remove = root.querySelector<HTMLButtonElement>('.daily-template-remove')!
  const pending = deferred<void>()
  api.select.mockReturnValueOnce(pending.promise)
  choice.click()
  await nextTick()
  expect(remove.disabled).toBe(true)
  remove.dispatchEvent(new MouseEvent('click'))
  choice.dispatchEvent(new MouseEvent('click'))
  expect(api.remove).not.toHaveBeenCalled()
  expect(api.select).toHaveBeenCalledOnce()
  pending.reject(new Error('读取未完成'))
  await settle()
  expect(choice.disabled).toBe(false)
})

it('导出提交期间禁用，任务生成中可以取消且不能重复取消', async () => {
  const root = await mount(() => h(DataExportAction, { request: { scope: 'ALL_DATA' } }))
  const action = root.querySelector('button')!
  const pending = deferred<{ id: string, status: string }>()
  api.createExport.mockReturnValueOnce(pending.promise)
  action.click()
  action.click()
  await nextTick()
  expect(action.disabled).toBe(true)
  expect(api.createExport).toHaveBeenCalledOnce()
  pending.resolve({ id: 'file', status: 'RUNNING' })
  await settle()
  expect(action.disabled).toBe(false)
  expect(action.getAttribute('aria-label')).toBe('取消数据导出')
  api.cancelExport.mockResolvedValueOnce({ id: 'file', status: 'CANCELLED' })
  action.click()
  action.click()
  await settle()
  expect(api.cancelExport).toHaveBeenCalledOnce()
  expect(action.disabled).toBe(false)
  expect(action.getAttribute('aria-label')).toBe('导出数据')
})

it('调整金额实时限制余额，半成品保持安静，提交中拦截重复写入，失败可改正重试', async () => {
  const root = await mount(() => h(ExpenseAdjustmentForm, { source: {
    id: 'expense', entryType: 'EXPENSE', title: '苹果', amount: '10.00', effectiveAdjustmentAmount: '2.00',
    categoryName: '食品', counterpartyName: '', fundingChannelName: '现金', adjustmentType: null,
    netExpenseAmount: '8.00', originalExpenseId: null, fullyAdjusted: false, version: 1, lifecycleStatus: 'ACTIVE',
    linkedAdjustmentCount: 1, occurredAt: '2026-01-01T00:00:00Z', businessDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z',
  } }))
  const input = root.querySelector<HTMLInputElement>('#adjustment-amount')!
  const fill = async (value: string) => {
    input.value = value
    input.dispatchEvent(new Event('input'))
    await settle()
  }
  expectQuietForm(root)
  expectSaveDisabled(root)
  await fill('3.50')
  expect(input.value).toBe('3.50')
  input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await settle()
  expect(input.value).toBe('3.5')
  await fill('8.10')
  input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await settle()
  expect(input.value).toBe('8.10')
  expectSaveDisabled(root)
  await fill('8.')
  expectQuietForm(root)
  expectSaveDisabled(root)
  await fill('8.001')
  expect(root.querySelector('.field-error')?.textContent).toContain('最多还可调整 ¥8')
  await fill('8.01')
  expect(root.querySelector('.field-error')?.textContent).toContain('最多还可调整')
  submitForm(root)
  expect(api.adjustment).not.toHaveBeenCalled()
  await fill('8')
  expectQuietForm(root)
  expect(button('保存调整').disabled).toBe(false)
  const pending = deferred<void>()
  api.adjustment.mockReturnValueOnce(pending.promise)
  submitForm(root)
  submitForm(root)
  await settle()
  expectSaveDisabled(root)
  expect(api.adjustment).toHaveBeenCalledOnce()
  pending.reject(new Error('写入失败'))
  await settle()
  expect(root.textContent).toContain('写入失败')
  expect(input.value).toBe('8')
  await fill('7')
  expectQuietForm(root)
  submitForm(root)
  await settle()
  expect(api.adjustment).toHaveBeenCalledTimes(2)
  expect(input.value).toBe('')
  expectSaveDisabled(root)
  expectQuietForm(root)
})
