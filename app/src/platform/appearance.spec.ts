// @vitest-environment jsdom
import { createPinia,setActivePinia } from 'pinia'
import { afterEach,beforeEach,expect,it,vi } from 'vitest'
const state = vi.hoisted(() => ({ setTheme:vi.fn(async (_:{ theme:string }) => {}) }))
vi.mock('@capacitor/core',() => ({ registerPlugin:() => state }))
import { useThemeStore } from '../stores/theme'
import { setNativeTheme } from './appearance'
beforeEach(() => {
  document.documentElement.dataset.theme = 'light'
  const style = document.createElement('style')
  style.id = 'appearance-test-tokens'
  style.textContent = ':root { --color-background: #fafafa; } :root[data-theme="dark"] { --color-background: #111111; }'
  document.head.append(style)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  state.setTheme.mockClear()
  document.getElementById('appearance-test-tokens')?.remove()
  document.documentElement.style.removeProperty('--color-background')
})
it('手选明暗通知原生状态栏，系统模式继续消费真实媒体偏好',() => {
  let dark = false, change = () => {}
  vi.stubGlobal('matchMedia',() => ({ get matches() { return dark },addEventListener:(_:string,callback:() => void) => { change = callback } }))
  setActivePinia(createPinia()); const theme = useThemeStore(); theme.initialize()
  theme.setMode('dark'); expect(state.setTheme).toHaveBeenLastCalledWith({ theme:'dark', backgroundColor:'#111111' })
  expect(window.matchMedia('(prefers-color-scheme: dark)').matches).toBe(false)
  theme.setMode('system'); expect(document.documentElement.dataset.theme).toBe('light')
  dark = true; change(); expect(document.documentElement.dataset.theme).toBe('dark')
  expect(state.setTheme).toHaveBeenLastCalledWith({ theme:'dark', backgroundColor:'#111111' })
  vi.unstubAllGlobals()
})
it('原生背景读取当前主题 token，重复应用也同步背景而不另存颜色值', async () => {
  await setNativeTheme('light')
  expect(state.setTheme).toHaveBeenLastCalledWith({ theme:'light', backgroundColor:'#fafafa' })
  document.documentElement.style.setProperty('--color-background', '#202020')
  await setNativeTheme('dark')
  expect(state.setTheme).toHaveBeenLastCalledWith({ theme:'dark', backgroundColor:'#202020' })
  document.documentElement.style.setProperty('--color-background', '#fcfcfc')
  await setNativeTheme('dark')
  expect(state.setTheme).toHaveBeenLastCalledWith({ theme:'dark', backgroundColor:'#fcfcfc' })
  document.documentElement.style.setProperty('--color-background', '#abc')
  await setNativeTheme('dark')
  expect(state.setTheme).toHaveBeenLastCalledWith({ theme:'dark', backgroundColor:'#aabbcc' })
})
it('外观桥失败不回滚页面主题或阻断本地偏好',async () => {
  vi.stubGlobal('matchMedia',() => ({ matches:false,addEventListener:() => {} }))
  state.setTheme.mockRejectedValueOnce(new Error('unavailable'))
  setActivePinia(createPinia()); const theme = useThemeStore()
  theme.setMode('dark'); await Promise.resolve()
  expect(document.documentElement.dataset.theme).toBe('dark')
  vi.unstubAllGlobals()
})
