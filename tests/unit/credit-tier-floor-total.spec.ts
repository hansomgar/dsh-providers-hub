import { describe, expect, it } from 'vitest'
import {
  splitCreditsByExpiry,
  formatExpirySplitLine,
} from '../../plugin-src/client/credit-expiry.js'
import { buddyTierRank } from '../../src/buddy-balance-rank.js'
import type { CreditPackage } from '../../src/credits.js'

/**
 * ★★★★ **临期/短期/长期的「一档 vs 二档」必须按「汇总后的总量」判**
 * （2026-12-02 用户报障，阻断级）。
 *
 * ## 用户报障（原话）
 *
 * > 「我明明设置了是105临期阀值，但是为什么有些帐号临期积分是187,
 * >   都超过了105,它还显示临二，而不是临」
 *
 * > 「只有低于阀值时才加上二，如果高于阀值则只显示一个单字临」
 *
 * ## 缺陷（改之前：**按单个资源包**判）
 *
 * 原实现把每个包**各自**与阈值比：
 *
 * ```js
 * if (remaining < imminentFloor) imminentTwo += remaining
 * else imminentOne += remaining
 * ```
 *
 * 用户那个账号：3 个包各 73.99 / 100 / 14 —— **每个都 < 105**
 * ⇒ 全部进二档 ⇒ `imminentOne = 0` ⇒ 显示「临二 187.99」
 * ⇒ 而**总量 187.99 明明 > 105**。
 *
 * ## ⚠️⚠️ 这同时是「显示与选号分叉」
 *
 * 宿主 `buddy-balance-rank.ts` 的 `buddyTierRank` 一直是**按总量**判：
 *
 * ```js
 * if (imminent > imminentFloor) return [imminent, 0]   // 一档
 * if (imminent > 0)            return [imminent, 1]   // 二档
 * ```
 *
 * ⇒ 同一个账号：宿主判**一档**、面板显示**二档**。
 *
 * ## 新契约
 *
 * ```
 * 总量 >  floor ⇒ 一档（显示「临 X」，不带「二」）
 * 总量 <= floor ⇒ 二档（显示「临二 X」）
 * floor <= 0    ⇒ 不分子档（全部一档）
 * ```
 */

const DAY = 86_400_000
const NOW = new Date(2026, 12, 2, 19, 0, 0).getTime()
const FLOOR = 105

const pkg = (remaining: number, days: number): CreditPackage => ({
  name: 'Bonus Pack',
  unit: 'credit',
  remaining,
  total: remaining,
  active: true,
  deductionEndTime: NOW + days * DAY,
} as CreditPackage)

const FLOORS = { imminentFloor: FLOOR, expiringFloor: 0, longTermFloor: 0 }
const fmt = (v: number): string => String(Math.round(v * 100) / 100)

/** 临期窗口 3 天 / 临期阈值 2 天（与用户面板一致）。 */
const split = (packages: CreditPackage[], floors = FLOORS) =>
  splitCreditsByExpiry(packages, 3, NOW, 2, floors)

describe('★★★ 一档/二档按「总量」判，不是按单个包', () => {
  it('★★★ 用户截图场景：3 个包各 <105 但合计 187.99 ⇒ 一档', () => {
    const s = split([pkg(73.99, 0.5), pkg(100, 1), pkg(14, 1.5)])
    expect(s.imminent, '总量必须是 187.99').toBeCloseTo(187.99, 2)
    expect(
      s.imminentTwo,
      '★★★ 总量 187.99 > 105 ⇒ 不得有任何二档量',
    ).toBe(0)
    expect(s.imminentOne, '★ 全部进一档').toBeCloseTo(187.99, 2)
  })

  it('★★★ 用户截图场景的显示文案不得含「临二」', () => {
    const s = split([pkg(73.99, 0.5), pkg(100, 1), pkg(14, 1.5)])
    const line = formatExpirySplitLine(s, fmt)
    expect(line, '★★★ 必须显示「临」而不是「临二」').not.toContain('临二')
    expect(line, '★ 必须显示总量').toContain('临 187.99')
  })

  it('★★ 反向：合计 90（< 105）⇒ 必须显示「临二」', () => {
    const s = split([pkg(50, 0.5), pkg(40, 1)])
    expect(s.imminent, '总量 90').toBe(90)
    expect(s.imminentTwo, '★ 总量 90 <= 105 ⇒ 全部二档').toBe(90)
    expect(s.imminentOne, '★ 一档为 0').toBe(0)
    expect(formatExpirySplitLine(s, fmt), '★★ 必须显示「临二 90」').toContain('临二 90')
  })

  it('★★ 边界：总量正好 105 ⇒ 二档（与后端 `>` 判据同构）', () => {
    const s = split([pkg(105, 0.5)])
    expect(s.imminentTwo, '★ 105 <= 105 ⇒ 二档').toBe(105)
    expect(s.imminentOne, '★ 一档为 0').toBe(0)
  })

  it('★★ 边界：总量 105.01 ⇒ 一档', () => {
    const s = split([pkg(105.01, 0.5)])
    expect(s.imminentTwo, '★ 105.01 > 105 ⇒ 一档').toBe(0)
    expect(s.imminentOne).toBeCloseTo(105.01, 2)
  })

  it('★★ 阈值 0 ⇒ 不分子档（全部一档）', () => {
    const s = split([pkg(10, 0.5), pkg(20, 1)], { imminentFloor: 0, expiringFloor: 0, longTermFloor: 0 })
    expect(s.imminentTwo, '★ 阈值关闭 ⇒ 二档恒 0').toBe(0)
    expect(s.imminentOne, '★ 全部一档').toBe(30)
    expect(formatExpirySplitLine(s, fmt), '★ 不得出现「临二」').not.toContain('临二')
  })

  it('★★★ 母量守恒：一档 + 二档 === 母量', () => {
    for (const packages of [
      [pkg(73.99, 0.5), pkg(100, 1), pkg(14, 1.5)],
      [pkg(50, 0.5), pkg(40, 1)],
      [pkg(105, 0.5)],
      [pkg(105.01, 0.5)],
      [pkg(10, 0.5), pkg(200, 1)],
    ]) {
      const s = split(packages)
      expect(
        s.imminentOne + s.imminentTwo,
        '★★ 临期母量守恒',
      ).toBeCloseTo(s.imminent, 6)
    }
  })

  /**
   * ★★★ **与宿主判据逐格对拍** —— 本仓红线「同一语义不得两套判据」。
   *
   * 修复前：面板逐包判（二档）、宿主按总量判（一档）⇒ 分叉。
   * 修复后：两侧都按总量判 ⇒ 必须一致。
   */
  it('★★★ 与宿主 buddyTierRank 判据一致（5 组数据）', () => {
    const cases: CreditPackage[][] = [
      [pkg(73.99, 0.5), pkg(100, 1), pkg(14, 1.5)],   // 187.99 ⇒ 一档
      [pkg(50, 0.5), pkg(40, 1)],                     // 90 ⇒ 二档
      [pkg(105, 0.5)],                                // 边界 ⇒ 二档
      [pkg(105.01, 0.5)],                             // 边界 ⇒ 一档
      [pkg(10, 0.5), pkg(200, 1)],                    // 210 ⇒ 一档
    ]
    for (const packages of cases) {
      const s = split(packages)
      const hostRank = buddyTierRank({
        expiringBalance: s.expiring,
        imminentBalance: s.imminent,
        permanentBalance: s.permanent,
        longTermBalance: s.longTerm,
      }, FLOORS)
      /** 面板的二档量 > 0 ⇒ 宿主必须是 `[0,1]`；否则 `[0,0]`。 */
      const panelIsSecond = s.imminentTwo > 0
      const hostIsSecond = hostRank[0] === 0 && hostRank[1] === 1
      expect(
        panelIsSecond,
        `★★★ 面板与宿主判据分叉（总量 ${s.imminent}）`,
      ).toBe(hostIsSecond)
    }
  })

  it('★★ 短期也按总量判（与临期同构）', () => {
    /** 2 个包都在「2~3 天」区间 ⇒ 短期；合计 90 < expiringFloor 105 ⇒ 二档。 */
    const s = split([pkg(50, 2.5), pkg(40, 2.8)], { imminentFloor: 0, expiringFloor: FLOOR, longTermFloor: 0 })
    expect(s.expiringTwo, '★ 短期总量 90 <= 105 ⇒ 二档').toBe(90)
    expect(s.expiringOne).toBe(0)
  })

  /**
   * ★★★ **短期的正向用例**（变异 M4 第一版无牙：只测了「二档」没测「一档」）。
   *
   * 只断言 `expiringTwo === 90` 挡不住「永远全判二档」的变异
   * ⇒ 必须再给一组「总量 > floor ⇒ 一档」的数据。
   */
  it('★★★ 短期总量 > floor ⇒ 一档（M4 补牙）', () => {
    const s = split([pkg(200, 2.5), pkg(100, 2.8)], { imminentFloor: 0, expiringFloor: FLOOR, longTermFloor: 0 })
    expect(s.shortTerm ?? s.expiring - s.imminent, '短期总量 300').toBe(300)
    expect(s.expiringTwo, '★★ 300 > 105 ⇒ 二档量必须为 0').toBe(0)
    expect(s.expiringOne, '★★ 全部进一档').toBe(300)
  })

  it('★★★ 长期也按总量判（M5 补牙）', () => {
    /** 2 个包都在长期区间（> 3 天窗口）⇒ 合计 300 > longTermFloor 105 ⇒ 一档。 */
    const s = split([pkg(200, 10), pkg(100, 20)], { imminentFloor: 0, expiringFloor: 0, longTermFloor: FLOOR })
    expect(s.longTerm, '长期总量 300').toBe(300)
    expect(s.longTermTwo, '★★ 300 > 105 ⇒ 二档量必须为 0').toBe(0)
    expect(s.longTermOne, '★★ 全部进一档').toBe(300)
  })

  it('★★★ 长期总量 <= floor ⇒ 二档（M5 反向）', () => {
    const s = split([pkg(50, 10), pkg(40, 20)], { imminentFloor: 0, expiringFloor: 0, longTermFloor: FLOOR })
    expect(s.longTerm, '长期总量 90').toBe(90)
    expect(s.longTermTwo, '★★ 90 <= 105 ⇒ 全部二档').toBe(90)
    expect(s.longTermOne, '★ 一档为 0').toBe(0)
  })

  /**
   * ★★★ **阈值 0 时子档必须恒为 0**（M3 补牙）。
   *
   * ⚠️ 实测：`floor > 0` 这个守卫在当前实现下是**等价变异** ——
   * `imminent <= 0` 恒假（因为只有 `imminent > 0` 才进桶）⇒ 去掉守卫行为不变。
   * 但**语义上它仍然必要**（防止将来有人把判据改成 `>=` 或改成别的量），
   * ⇒ 用「大额数据 + 阈值 0」把「二档恒 0」这条不变量钉住。
   */
  it('★★★ 三个阈值都为 0 ⇒ 三个二档量恒为 0（M3 补牙）', () => {
    const s = split(
      [pkg(1000, 0.5), pkg(2000, 2.5), pkg(3000, 10)],
      { imminentFloor: 0, expiringFloor: 0, longTermFloor: 0 },
    )
    expect(s.imminentTwo, '★ 临期二档恒 0').toBe(0)
    expect(s.expiringTwo, '★ 短期二档恒 0').toBe(0)
    expect(s.longTermTwo, '★ 长期二档恒 0').toBe(0)
  })
})
