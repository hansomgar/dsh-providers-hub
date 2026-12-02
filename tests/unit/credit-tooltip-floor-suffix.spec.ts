import { describe, expect, it } from 'vitest'
import { formatFloorSuffix } from '../../plugin-src/client/credit-expiry.js'

/**
 * ★★★ **tooltip 积分后面追加阈值**（2026-12-02 用户要求）。
 *
 * ## 用户原话
 *
 * > 「积分弹窗的积分tooltip在对应的积分后面加上阀值，如果有设置阀值不为0
 * >   的话，比如，设置了临期阀值为105，则显示为 `临期 295 积分（阀值105）`」
 *
 * ## 为什么判据在 `credit-expiry.js` 而不是 `usage-badge.js`
 *
 * `usage-badge.js` 顶层 `import * as React` ⇒ **单测 import 不进来**
 *（本仓既定约束，已有十余处注释记录）。而这条判据有「0 / 负数 / 非法值
 * 必须不追加」这类边界 ⇒ 必须抽到可测模块。
 */

describe('★★★ formatFloorSuffix：阈值括号后缀', () => {
  it('★★★ 105 ⇒「（阀值105）」（用户示例逐字）', () => {
    expect(formatFloorSuffix(105)).toBe('（阀值105）')
  })

  it('★★★ 0 ⇒ 空串（用户明确「如果有设置阀值不为0的话」）', () => {
    expect(formatFloorSuffix(0)).toBe('')
  })

  it('★★★ 缺席 ⇒ 空串', () => {
    expect(formatFloorSuffix(undefined)).toBe('')
    expect(formatFloorSuffix(null)).toBe('')
  })

  it('★★ 负数 ⇒ 空串', () => {
    expect(formatFloorSuffix(-1)).toBe('')
  })

  it('★★ 非法值 ⇒ 空串（不得渲染出「（阀值NaN）」）', () => {
    for (const bad of [NaN, Infinity, -Infinity, 'abc', {}, []]) {
      expect(formatFloorSuffix(bad), `bad=${String(bad)}`).toBe('')
    }
  })

  it('★★ 小数走 formatAmountShort 同口径（不补尾 0）', () => {
    expect(formatFloorSuffix(105.5)).toBe('（阀值105.5）')
    expect(formatFloorSuffix(105.0)).toBe('（阀值105）')
    /** ⚠️ 不得出现「（阀值105.00）」—— 与金额格式不一致会显得突兀。 */
    expect(formatFloorSuffix(105)).not.toContain('.00')
  })

  it('★★ 浮点尾数被截断到两位', () => {
    expect(formatFloorSuffix(105.4999999)).toBe('（阀值105.5）')
  })

  it('★★ 用「阀值」不是「阈值」（用户写的就是这个字）', () => {
    const text = formatFloorSuffix(105)
    expect(text, '必须用用户写的「阀值」').toContain('阀值')
    expect(text, '不得写成「阈值」').not.toContain('阈值')
  })

  it('★★ 中文全角括号 + 数字间无空格（用户示例逐字是「（阀值105）」）', () => {
    expect(formatFloorSuffix(105)).toBe('（阀值105）')
    expect(formatFloorSuffix(105), '不得用半角括号').not.toContain('(')
    expect(formatFloorSuffix(105), '括号与数字间不得有空格').not.toContain(' 105')
  })
})
