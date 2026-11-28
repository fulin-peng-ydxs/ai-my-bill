import { reactive } from 'vue'

/** 仅保存面板意图，不保存密码、原生能力或账本正文。面板驻留在启动外壳之外。 */
export const recoveryState = reactive({ open: false, source: 'files' as 'files' | 'snapshots' | 'all', unavailable: false })
export function openRecovery(source: typeof recoveryState.source, unavailable = false) {
  if (recoveryState.open) return
  Object.assign(recoveryState, { open: true, source, unavailable })
}
