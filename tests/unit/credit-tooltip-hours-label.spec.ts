import { describe, expect, it } from 'vitest'
import { expiryBucketLabel } from '../../plugin-src/client/credit-expiry.js'
import type { CreditPackage } from '../../src/credits.js'

/**
 * ★★★ **不足 1 天到期 ⇒ 报「xx 小时 xx 分」**（2026-12-02 用户要求）。
 *
 * ## 用户原话
 *
 * > 「浮层中，1天内到期的，改成xx小时xx分到期」
 *
 * ## 缺陷（改之前）
 *
 * 原实现对「不足 1 天」也走 `${Math.ceil(left)} 天内到期` ⇒
 * 所有 24 小时内的包**全部显示「1 天内到期」**，彼此毫无区分度。
 *
 * 用户截图实况：6 个包的到期时刻分别距现在 1 小时、2 小时、5 小时……
 * **全都写「1 天内到期」** ⇒ 无法判断哪个真的快作废。
 *
 * ## 新规则
 *
 * | 剩余 | 文案 |
 * |---|---|
 * | `< 1 分钟` | `不到 1 分钟到期` |
 * | `< 1 小时` | `N 分到期` |
 * | `整点` | `N 小时到期`（省掉「0 分」）|
 * | `< 1 天（非整点）` | `N 小时 M 分到期` |
 * | `>= 1 天` | 保持原样（`N 天内到期` / `N~M 天内到期`）|
 */

const HOUR = 3_600_000
const NOW = new Date(2026, 12, 2, 19, 0, 0).getTime()

const pkgIn = (hours: number): CreditPackage => ({
  name: 'Bonus Pack',
  unit: 'credit',
  remaining: 100,
  total: 100,
  active: true,
  deductionEndTime: NOW + hours * HOUR,
} as CreditPackage)

/** 窗口 3 天 / 临期 2 天（与用户面板一致）。 */
const label = (hours: number): string => expiryBucketLabel(pkgIn(hours), 3, NOW, 2)

describe('★★★ 不足 1 天到期报「xx 小时 xx 分」', () => {
  it('★★★ 1 小时 ⇒ 「1 小时到期」（整点省掉「0 分」）', () => {
    expect(label(1)).toBe('1 小时到期')
  })

  it('★★★ 5 小时 ⇒ 「5 小时到期」', () => {
    expect(label(5)).toBe('5 小时到期')
  })

  it('★★★ 1.5 小时 ⇒ 「1 小时 30 分到期」', () => {
    expect(label(1.5)).toBe('1 小时 30 分到期')
  })

  it('★★★ 0.5 小时 ⇒ 「30 分到期」', () => {
    expect(label(0.5)).toBe('30 分到期')
  })

  it('★★★ 23.99 小时 ⇒ 「23 小时 59 分到期」（分钟必须 floor）', () => {
    /**
     * ⚠️ 若分钟用 `Math.round`/`Math.ceil`，这里会渲染成
     * 「23 小时 60 分」或「24 小时 0 分」—— 都是不可能/误导的组合。
     */
    expect(label(23.99)).toBe('23 小时 59 分到期')
  })

  /**
   * ★★★ **分钟必须 `floor` 而不是 `round`**（变异 M2 补牙）。
   *
   * ⚠️ 用 `23.99` 测不出 round —— 那得到 1439.4 分钟，floor 与 round 同为 1439。
   * 必须取**小数部分 ≥ 0.5 分钟**的值：`23.996 小时 = 1439.76 分钟`
   * - `floor` ⇒ 1439 ⇒ 「23 小时 59 分到期」✅
   * - `round` ⇒ 1440 ⇒ 「24 小时到期」❌（凭空多给 1 分钟）
   */
  it('★★★ 23.996 小时 ⇒ 「23 小时 59 分到期」（round 会说成 24 小时）', () => {
    expect(label(23.996)).toBe('23 小时 59 分到期')
  })

  it('★★ 不足 1 分钟 ⇒ 「不到 1 分钟到期」（不能报「0 小时 0 分」）', () => {
    /** 「0 小时 0 分」读起来像「已经到期」，而它其实还没到期。 */
    const tiny = { ...pkgIn(0), deductionEndTime: NOW + 20_000 } as CreditPackage
    expect(expiryBucketLabel(tiny, 3, NOW, 2)).toBe('不到 1 分钟到期')
  })

  it('★★★ 正好 24 小时 ⇒ 仍报「1 天内到期」（天边界不跨）', () => {
    expect(label(24)).toBe('1 天内到期')
  })

  it('★★ 48 小时 ⇒ 保持「2~3 天内到期」（三档标签不变）', () => {
    expect(label(48)).toBe('2~3 天内到期')
  })

  it('★★ 已过期 ⇒ 「已过期」（不得被小时分支截走）', () => {
    const past = { ...pkgIn(0), deductionEndTime: NOW - 1000 } as CreditPackage
    expect(expiryBucketLabel(past, 3, NOW, 2)).toBe('已过期')
  })

  it('★★ 文案里不得再出现「1 天内到期」以外的整日写法（1~23 小时都报时分）', () => {
    for (const h of [0.25, 0.5, 1, 1.5, 2, 5, 10, 23.5, 23.99]) {
      const text = label(h)
      expect(
        text,
        `剩 ${h} 小时不该报「天内到期」`,
      ).not.toContain('天内到期')
      expect(text, `剩 ${h} 小时必须报时分`).toMatch(/小时|分/)
    }
  })
})
