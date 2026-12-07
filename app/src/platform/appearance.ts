import { registerPlugin,type PluginListenerHandle } from '@capacitor/core'
import type { ResolvedTheme } from '../theme/theme'
export interface NativeAppearance {
  getTextScale():Promise<{ scale:number }>
  addListener(event:'textScale',callback:(value:{ scale:number }) => void):Promise<PluginListenerHandle>
  setTheme(options:{ theme:ResolvedTheme; backgroundColor:string }):Promise<void>
}
export const nativeAppearance = registerPlugin<NativeAppearance>('LedgerAppearance')
export async function setNativeTheme(theme:ResolvedTheme,bridge:Pick<NativeAppearance,'setTheme'> = nativeAppearance) {
  // 原生安全区消费同一主题 token，避免手选主题与系统背景各自取色。
  try {
    const token = getComputedStyle(document.documentElement).getPropertyValue('--color-background').trim()
    // 随包 CSS 会压缩成 #RGB；原生 UIColor 接口统一接收不透明的 #RRGGBB。
    const backgroundColor = token.replace(/^#([\da-f])([\da-f])([\da-f])$/i, '#$1$1$2$2$3$3')
    await bridge.setTheme({ theme, backgroundColor })
  }
  catch { /* 原生外观不可用不撤销已保存偏好，也不阻断账本打开。 */ }
}
