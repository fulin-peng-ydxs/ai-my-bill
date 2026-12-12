import { expect } from 'vitest'

/** 从已渲染控件检查错误、辅助技术标记和独立浮层，避免仅断言某句错误文案。 */
export function expectQuietForm(root: ParentNode) {
  expect(root.querySelector('.field-error, [aria-invalid="true"]')).toBeNull()
  expect(document.querySelector('.app-toast:not([inert])')).toBeNull()
}

export function expectSaveDisabled(root: ParentNode) {
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('.entry-savebar button')]
  expect(buttons.length).toBeGreaterThan(0)
  for (const button of buttons) expect(button.disabled).toBe(true)
}

export function submitForm(root: ParentNode) {
  root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}
