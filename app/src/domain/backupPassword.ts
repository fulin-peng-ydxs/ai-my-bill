import { unicodeCodePointLength } from './text'

/** 创建要求至少八个字符。读取旧备份沿用文件格式的字节限制。 */
export function backupPasswordError(password: string, creating: boolean): string | undefined {
  if (creating && unicodeCodePointLength(password) < 8) return '备份密码至少需要 8 个字符。'
  const length = new TextEncoder().encode(password).length
  if (length < 8 || length > 1024) return '备份密码长度不符合要求，请检查或缩短后重试。'
}
