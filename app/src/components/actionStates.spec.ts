// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref, type VNode } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useFilterActions } from '../composables/useFilterActions'
import type { LedgerFilters } from '../api/ledgerEntries'
import type { ReportFilters } from '../api/reports'
import FilterSheet from './FilterSheet.vue'
import DailyEntryPicker from './DailyEntryPicker.vue'
import DataExportAction from './DataExportAction.vue'
import DictionaryDetailView from '../views/me/dictionaries/DictionaryDetailView.vue'

const api = vi.hoisted(() => ({
  rename: vi.fn(), select: vi.fn(), remove: vi.fn(), createExport: vi.fn(), cancelExport: vi.fn(),
}))
vi.mock('../api/dictionaries', () => ({
  listDictionaryItems: async () => ({ page: 0, total: 1, items: [{ id: 'one', name: 'Apple', status: 'ACTIVE' }] }),
  renameDictionaryItem: api.rename,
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
async function mount(render: () => VNode) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:type', component: DictionaryDetailView }] })
  await router.push('/product')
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

it.each(['明细', '报表'])('%s 仅应用有效差异，移除已有条件也算变更', async kind => {
  const base: ReportFilters | LedgerFilters = kind === '明细'
    ? { type: 'ALL', lifecycle: 'ACTIVE', query: '', range: 'TODAY' }
    : { scope: 'ALL', query: '', range: 'THIS_MONTH' }
  const applied = ref<LedgerFilters | ReportFilters>({ ...base, fundingChannelId: 'cash' })
  const draft = ref({ ...applied.value })
  const open = ref(true)
  const { canApply, rangeError } = useFilterActions(open, draft, applied)
  const apply = vi.fn()
  const root = await mount(() => h(FilterSheet, { id: 'filters', open: open.value, canApply: canApply.value, onApply: apply }))
  const submit = () => root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
  expect(button('应用筛选').disabled).toBe(true)
  submit()
  draft.value.range = 'CUSTOM'
  await settle()
  expect(rangeError.value).not.toBe('')
  submit()
  expect(apply).not.toHaveBeenCalled()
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
