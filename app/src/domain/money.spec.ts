import { describe, expect, it } from 'vitest'
import { formatLedgerCounterparty } from './ledgerFormatting'

import { calculateExpenseTotal, decimalFieldError, decimalToScaledInteger, exceedsDecimalLimit, formatCny, formatDecimalDisplay, multiplyDecimalHalfUp, subtractMoney } from './money'

describe('exact decimal money helpers', () => {
  it('never accepts binary floating point or silently truncates decimals', () => {
    expect(decimalToScaledInteger('999999999.99', 2)).toBe(99_999_999_999n)
    expect(() => decimalToScaledInteger('1.001', 2)).toThrow('最多允许 2 位小数')
    expect(() => decimalToScaledInteger('-1', 2)).toThrow('非负十进制字符串')
    expect(() => decimalToScaledInteger(0.1 as unknown as string, 2)).toThrow('十进制字符串')
  })

  it('超限判断保留超出允许精度的尾数，半成品和等值多余零不误报', () => {
    expect(exceedsDecimalLimit('1.', '8.00')).toBe(false)
    expect(exceedsDecimalLimit('9.', '8.00')).toBe(true)
    expect(exceedsDecimalLimit('8.00000000000000000001', '8.00')).toBe(true)
    expect(exceedsDecimalLimit('8.000', '8.00')).toBe(false)
    expect(exceedsDecimalLimit('7.999', '8.00')).toBe(false)
    expect(decimalFieldError('单价', '99999999.99991', 4, '99999999.9999')).toBe('单价不能超过 99,999,999.9999。')
    expect(decimalFieldError('数量', '1000000', 3, '999999.999', true)).toBe('数量不能超过 999,999.999。')
    expect(decimalFieldError('实付金额', '0.00', 2, '999999999.99')).toBeUndefined()
  })

  it('multiplies price and quantity with ROUND_HALF_UP', () => {
    expect(multiplyDecimalHalfUp('0.0050', 4, '1.000', 3, 2)).toBe('0.01')
    expect(multiplyDecimalHalfUp('12.3456', 4, '2.500', 3, 2)).toBe('30.86')
    expect(multiplyDecimalHalfUp('99999999.9999', 4, '1.000', 3, 2)).toBe('100000000.00')
  })

  it('formats CNY without converting through Number', () => {
    expect(formatCny('0')).toBe('¥0')
    expect(formatCny('18.00')).toBe('¥18')
    expect(formatCny('-1200.00')).toBe('-¥1,200')
    expect(formatCny('0.01')).toBe('¥0.01')
    expect(formatCny('3.50')).toBe('¥3.5')
    expect(formatCny('3.5000', 4)).toBe('¥3.5')
    expect(formatCny('3.0500', 4)).toBe('¥3.05')
    expect(() => formatCny('3.500')).toThrow('最多允许 2 位小数')
    expect(formatCny('12.3', 4)).toBe('¥12.3')
    expect(formatCny('12.3456', 4)).toBe('¥12.3456')
    expect(formatCny('18.0000', 4)).toBe('¥18')
    expect(formatCny('999999999.99')).toBe('¥999,999,999.99')
    expect(formatCny('-1234567890.50')).toBe('-¥1,234,567,890.5')
  })

  it('removes only trailing fractional zeros without losing precision or rewriting partial input', () => {
    expect(formatDecimalDisplay('9007199254740993.000')).toBe('9007199254740993')
    expect(formatDecimalDisplay('-1.000')).toBe('-1')
    expect(formatDecimalDisplay('0.00')).toBe('0')
    expect(formatDecimalDisplay('1.250')).toBe('1.25')
    expect(formatDecimalDisplay('-10.050')).toBe('-10.05')
    expect(formatDecimalDisplay('90071992547409930.0000100')).toBe('90071992547409930.00001')
    expect(formatDecimalDisplay('1000')).toBe('1000')
    expect(formatDecimalDisplay('03.50')).toBe('03.50')
    expect(formatDecimalDisplay('3..00')).toBe('3..00')
    expect(formatDecimalDisplay('1.')).toBe('1.')
    expect(formatDecimalDisplay('')).toBe('')
  })

  it('只精简明细中的支出数量，保留含数字的单位和付款方原名', () => {
    const counterpartyName = '3.500 件 2.00'
    expect(formatLedgerCounterparty({ entryType: 'EXPENSE', counterpartyName })).toBe('3.5 件 2.00')
    expect(formatLedgerCounterparty({ entryType: 'INCOME', counterpartyName })).toBe(counterpartyName)
  })

  it('subtracts adjustment amounts without binary floating point drift', () => {
    expect(subtractMoney('100.00', '30.10')).toBe('69.90')
    expect(subtractMoney('30.00', '30.01')).toBe('-0.01')
  })

  it('enforces the confirmed price, quantity and total boundaries', () => {
    expect(calculateExpenseTotal('99999999.9999', '1.000')).toBe('100000000.00')
    expect(() => calculateExpenseTotal('100000000.0000', '1')).toThrow('单价超出允许范围')
    expect(() => calculateExpenseTotal('1', '0')).toThrow('数量超出允许范围')
    expect(() => calculateExpenseTotal('99999999.9999', '999999.999')).toThrow('计算金额超出允许范围')
  })
})
