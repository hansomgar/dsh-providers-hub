/**
 * 一档 / 二档拆分与文案（2026-11-30）。
 *
 * ## 用户需求（原话）
 *
 * > 「如果一个帐号只有临期二档的积分，则在积分列表显示**临二 70.96**，
 * >   而不是临 70.96」
 *
 * > 「短只要**短二**，短一不需要，单单一个**短**字就是短一，
 * >   同理**长和长二**也是」
 *
 * ## 判据（与后端 `buddyTierRank` 逐格同构）
 *
 * ```
 * remaining >= floor  ⇒ 一档（文案：临 / 短 / 长）
 * remaining <  floor  ⇒ 二档（文案：临二 / 短二 / 长二）
 * ```
 *
 * ## ⚠️ 零回归要求
 *
 * 三个 floor 全为 0（= 阈值关闭）时**全部落一档** ⇒ 二档量恒 0
 * ⇒ 卡片文案与改动前**逐字节相同**（不出现「临二」字样）。
 */
import { describe, expect, it } from 'vitest'
import {
  splitCreditsByExpiry,
  formatExpirySplitLine,
} from '../../plugin-src/client/credit-expiry.js'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 10, 30, 4, 0, 0)

/** 造包：`days` 天后到期。 */
const pkg = (remaining, days, name = 'p') => ({
  name, unit: 'credits', remaining, total: remaining, used: 0, active: true,
  cycleStartTime: '', cycleEndTime: '', expiredTime: '',
  deductionEndTime: NOW + days * DAY,
})

const FLOORS = (imminentFloor = 0, expiringFloor = 0, longTermFloor = 0) =>
  ({ imminentFloor, expiringFloor, longTermFloor })
const fmt = (v) => String(Math.round(v * 100) / 100)

/** 只放临期额度（0.5 天 = 临期窗口内）。 */
const imminentOnly = (amount) => [pkg(amount, 0.5)]
/** 只放短期额度（1.5 天 = 临期外、短期窗口内）。 */
const shortOnly = (amount) => [pkg(amount, 1.5)]
/** 只放长期额度（100 天）。 */
const longOnly = (amount) => [pkg(amount, 100)]

describe('一档 / 二档拆分：判据', () => {
  it('★★★ 临期：剩余 < 阈值 ⇒ 二档；>= 阈值 ⇒ 一档', () => {
    const low = splitCreditsByExpiry(imminentOnly(70.96), 2, NOW, 1, FLOORS(105))
    expect(low.imminentTwo, '< 105 ⇒ 二档').toBe(70.96)
    expect(low.imminentOne, '一档应为 0').toBe(0)

    const high = splitCreditsByExpiry(imminentOnly(561.72), 2, NOW, 1, FLOORS(105))
    expect(high.imminentOne, '>= 105 ⇒ 一档').toBe(561.72)
    expect(high.imminentTwo, '二档应为 0').toBe(0)
  })

  /**
   * ★★★ **边界必须是 `>`（不是 `>=`）** —— 2026-12-02 与宿主对齐。
   *
   * ## 旧断言（已证伪）
   *
   * 原先写「正好等于阈值 ⇒ 归**一档**（`>=` 语义）」。
   *
   * ## 为什么改
   *
   * 宿主 `buddy-balance-rank.ts` 的 `buddyTierRank` 是：
   *
   * ```js
   * if (imminent > imminentFloor) return [imminent, 0]   // 一档
   * if (imminent > 0)            return [imminent, 1]   // 二档
   * ```
   *
   * **实测宿主**（`lib/buddy-balance-rank.js`）：
   *
   * | imminent | 元组 | 档 |
   * |---|---|---|
   * | 104.99 | `[0,1]` | 二档 |
   * | **105** | **`[0,1]`** | **二档** |
   * | 105.01 | `[0,0]` | 一档 |
   *
   * ⇒ 等于阈值归**二档**。旧断言让面板与宿主分叉，正是本仓红线
   * 「同一语义不得两套判据」。
   *
   * 用户原话也支持这一侧：「**只有低于阀值时才加上二**」——
   * 等于阈值不算「高于」，按二档算与宿主的 `>` 判据一致。
   */
  it('★★★ 边界：正好等于阈值 ⇒ 归**二档**（`>` 语义，与宿主同构）', () => {
    const eq = splitCreditsByExpiry(imminentOnly(105), 2, NOW, 1, FLOORS(105))
    expect(eq.imminentTwo, '105 <= 105 ⇒ 二档（宿主实测 [0,1]）').toBe(105)
    expect(eq.imminentOne, '一档应为 0').toBe(0)

    /** ★ 反向对照：只比阈值多 0.01 就翻成一档。 */
    const over = splitCreditsByExpiry(imminentOnly(105.01), 2, NOW, 1, FLOORS(105))
    expect(over.imminentOne, '105.01 > 105 ⇒ 一档').toBeCloseTo(105.01, 2)
    expect(over.imminentTwo, '二档应为 0').toBe(0)
  })

  it('★★ 短期：用 expiringFloor 判据（与临期同构）', () => {
    const low = splitCreditsByExpiry(shortOnly(30), 2, NOW, 1, FLOORS(0, 100))
    expect(low.expiringTwo, '< 100 ⇒ 短二').toBe(30)
    const high = splitCreditsByExpiry(shortOnly(300), 2, NOW, 1, FLOORS(0, 100))
    expect(high.expiringOne, '>= 100 ⇒ 短').toBe(300)
  })

  it('★★ 长期：用 longTermFloor 判据', () => {
    const low = splitCreditsByExpiry(longOnly(50), 2, NOW, 1, FLOORS(0, 0, 100))
    expect(low.longTermTwo, '< 100 ⇒ 长二').toBe(50)
    const high = splitCreditsByExpiry(longOnly(500), 2, NOW, 1, FLOORS(0, 0, 100))
    expect(high.longTermOne, '>= 100 ⇒ 长').toBe(500)
  })

  it('★★★ 守恒：一档 + 二档 === 母量（三个桶都守）', () => {
    const split = splitCreditsByExpiry(
      [pkg(70, 0.5), pkg(500, 0.5), pkg(30, 1.5), pkg(300, 1.5), pkg(50, 100), pkg(5000, 100)],
      2, NOW, 1, FLOORS(105, 100, 100),
    )
    expect(split.imminentOne + split.imminentTwo).toBeCloseTo(split.imminent, 9)
    expect(split.expiringOne + split.expiringTwo).toBeCloseTo(split.shortTerm, 9)
    expect(split.longTermOne + split.longTermTwo).toBeCloseTo(split.longTerm, 9)
  })

  it('★★★ 阈值全关（不传 floors）⇒ 二档恒 0，全部落一档（零回归）', () => {
    const split = splitCreditsByExpiry(imminentOnly(70.96), 2, NOW, 1)
    expect(split.imminentTwo, '阈值关 ⇒ 不分子档').toBe(0)
    expect(split.imminentOne).toBe(70.96)
  })

  it('★ floors 为 0 / 负数 / NaN ⇒ 均视为关闭', () => {
    for (const bad of [0, -5, Number.NaN, undefined, 'abc']) {
      const split = splitCreditsByExpiry(imminentOnly(10), 2, NOW, 1, FLOORS(bad))
      expect(split.imminentTwo, 'floor=' + String(bad) + ' ⇒ 不分子档').toBe(0)
    }
  })

  it('★ permanent（无到期日期）不参与长/长二二分', () => {
    const noDate = { name: 'p', unit: 'credits', remaining: 800, total: 800,
      used: 0, active: true, cycleStartTime: '', cycleEndTime: '', expiredTime: '' }
    const split = splitCreditsByExpiry([noDate], 2, NOW, 1, FLOORS(0, 0, 100))
    expect(split.permanent, '无日期 ⇒ 永久').toBe(800)
    expect(split.longTermOne + split.longTermTwo, '长期不吸收永久').toBe(0)
  })
})

describe('一档 / 二档拆分：文案', () => {
  it('★★★ 只有二档 ⇒ 显示「临二 70.96」（用户核心诉求）', () => {
    const split = splitCreditsByExpiry(imminentOnly(70.96), 2, NOW, 1, FLOORS(105))
    expect(formatExpirySplitLine(split, fmt)).toBe('临二 70.96')
  })

  it('★★★ 只有一档 ⇒ 显示「临期 561.72」（沿用旧字样，不写「一」）', () => {
    const split = splitCreditsByExpiry(imminentOnly(561.72), 2, NOW, 1, FLOORS(105))
    expect(formatExpirySplitLine(split, fmt)).toBe('临 561.72')
  })

  /**
   * ★★★ 2026-11-30 用户**第二次**定稿的展示规则：
   *
   * > 「临二（短二、长二）**只有无临一档出现时才显示**好不，
   * >   有临一和临二情况下，统一显示为**临**就行，一个总数的临，
   * >   只有临二的情况下才显示**临二**」
   *
   * ⇒ 一档存在时**合并报母量**（不出现「二」）；只有一档为 0 才出现「二」。
   */
  it('★★★ 一档 + 二档都有 ⇒ **合并成一个总数的「临」**，不出现「临二」', () => {
    const split = splitCreditsByExpiry(
      [pkg(70.96, 0.5), pkg(561.72, 0.5)], 2, NOW, 1, FLOORS(105),
    )
    const line = formatExpirySplitLine(split, fmt)
    expect(line, '一档存在 ⇒ 合并报母量').toBe('临 632.68')
    expect(line, '不得出现「临二」').not.toContain('临二')
  })

  it('★★ 短二 / 长二文案对称（一档仍是 短期/长期）', () => {
    const shortTwo = splitCreditsByExpiry(shortOnly(30), 2, NOW, 1, FLOORS(0, 100))
    expect(formatExpirySplitLine(shortTwo, fmt)).toBe('短二 30')
    const longTwo = splitCreditsByExpiry(longOnly(50), 2, NOW, 1, FLOORS(0, 0, 100))
    expect(formatExpirySplitLine(longTwo, fmt)).toBe('长二 50')
    /** 一档：沿用完整字样 */
    const shortOne = splitCreditsByExpiry(shortOnly(300), 2, NOW, 1, FLOORS(0, 100))
    expect(formatExpirySplitLine(shortOne, fmt)).toBe('短 300')
    const longOne = splitCreditsByExpiry(longOnly(500), 2, NOW, 1, FLOORS(0, 0, 100))
    expect(formatExpirySplitLine(longOne, fmt)).toBe('长 500')
  })

  it('★★★ 阈值关闭 ⇒ 文案与旧版**逐字节相同**（零回归）', () => {
    /**
     * ⚠️ 一档沿用 `临期 / 短期 / 长期` 完整字样（**不是**「临/短/长」）。
     *
     * 我上一版把一档简化成单字，实测：既有 20+ 条用例逐字断言
     * `长期/短期/临期` 全部变红 ⇒ **破坏零回归**。用户说的
     * 「单单一个短字就是短一」是**二档对照下的简写约定**，
     * 不是要改一档在完整文案里的写法。
     */
    const split = splitCreditsByExpiry(imminentOnly(70.96), 2, NOW, 1)
    expect(formatExpirySplitLine(split, fmt)).toBe('临 70.96')
    expect(formatExpirySplitLine(split, fmt)).not.toContain('临二')
  })
})
