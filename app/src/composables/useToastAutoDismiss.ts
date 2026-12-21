import { onScopeDispose, watch } from 'vue'

interface ToastState {
  open: boolean
  message: string
  kind: 'success' | 'error'
  active: boolean
  notificationKey?: string
}

/** 成功与错误反馈统一两秒关闭，隐藏页面的旧提示不在返回时重放。 */
export function useToastAutoDismiss(state: () => ToastState, dismiss: () => void) {
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined
  function cancel(): void {
    if (timer !== undefined) globalThis.clearTimeout(timer)
    timer = undefined
  }
  watch(state, (current) => {
    cancel()
    if (!current.open) return
    if (!current.active) { dismiss(); return }
    timer = globalThis.setTimeout(() => { timer = undefined; dismiss() }, 2000)
  }, { immediate: true })
  onScopeDispose(cancel)
}
