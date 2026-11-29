/**
 * ★★★ **八档分档：核心行为守卫**（2026-11-29 用户定案）
 *
 * ## 用户需求（原话）
 *
 * > 「设置了临期的阀值后，高于临期阀值的叫临期一档，低于临期阀值的叫临期二档，
 * >  同理短期的分别叫短期一档和短期二档，所以我希望实际上是有六档排序的……
 * >  所以，积分列表的排序列表，先按照档次优先级排序，同档次内再按照帐号顺序排列。」
 *
 * > 「没有六档了，最终方案是按照八档来做」
 *
 * ## 八档
 *
 * | 优先级 | 档位 | 判定 | `[tier, sub]` |
 * |---|---|---|---|
 * | 1 | 临期一档 | 临期 > imminentFloor | `[0,0]` |
 * | 2 | 临期二档 | 0 < 临期 ≤ imminentFloor | `[0,1]` |
 * | 3 | 短期一档 | 纯短期 > expiringFloor | `[1,0]` |
 * | 4 | 短期二档 | 0 < 纯短期 ≤ expiringFloor | `[1,1]` |
 * | 5 | 长期一档 | 长期 > longTermFloor | `[2,0]` |
 * | 6 | 长期二档 | 0 < 长期 ≤ longTermFloor | `[2,1]` |
 * | 7 | 永久 | 无到期日期 | `[2,2]` |
 * | 8 | none | — | `[3,0]` |
 *
 * ## ⚠️ 本文件守的是**用户那个具体实例**（TRAE）
 */
import { describe, expect, it } from 'vitest'

import {
  BUDDY_BALANCE_TIER,
  buddyTierRank,
  compareBuddyTierRank,
  rankBuddyAccountsByBalance,
} from '../../src/buddy-balance-rank.js'

/** 造一个「已分桶」的入参（**不是** `CreditBalance`，见 `buddyBalanceTier` 的警告）。 */
function bal(over: {
  imminent?: number
  short?: number
  longTerm?: number
  permanent?: number
} = {}) {
  const imminent = over.imminent ?? 0
  const short = over.short ?? 0
  return {
    /** ⚠️ 母量 = 临期 + 纯短期（`expiring` 的语义）。 */
    expiringBalance: imminent + short,
    imminentBalance: imminent,
    longTermBalance: over.longTerm ?? 0,
    permanentBalance: over.permanent ?? 0,
  }
}

describe('★★★ 用户实例（TRAE，临期阈值 20）：位次 2 必须降到第 6', () => {
  /**
   * 用户截图里的 8 个账号（位次 / 临期）。阈值：临期 20、短期 0、长期 0。
   *
   * | 位次 | 临期 | 期望档位 |
   * |---|---|---|
   * | 2 | 11.2 | 临期二档（11.2 > 0 但 ≤ 20）|
   * | 3 | 97.69 | 临期一档 |
   * | 4 | 92.48 | 临期一档 |
   * | 5 | 92 | 临期一档 |
   * | 6 | 80.43 | 临期一档 |
   * | 7 | 100 | 临期一档 |
   * | 1 | 0（短期 698.7）| 短期一档 |
   * | 8 | 0（短期 500）| 短期一档 |
   */
  const OPTIONS = { imminentFloor: 20, expiringFloor: 0, longTermFloor: 0 }

  /** ⚠️ 顺序 = **传入位次**（用户拖拽序），不是当前显示序。 */
  const ACCOUNTS = [
    { id: 'pos2', ...bal({ imminent: 11.2, short: 700 }) },
    { id: 'pos3', ...bal({ imminent: 97.69, short: 700 }) },
    { id: 'pos4', ...bal({ imminent: 92.48, short: 700 }) },
    { id: 'pos5', ...bal({ imminent: 92, short: 700 }) },
    { id: 'pos6', ...bal({ imminent: 80.43, short: 700 }) },
    { id: 'pos7', ...bal({ imminent: 100, short: 700 }) },
    { id: 'pos1', ...bal({ imminent: 0, short: 698.7 }) },
    { id: 'pos8', ...bal({ imminent: 0, short: 500 }) },
  ]

  it('★★★ 排序结果：pos3→pos4→pos5→pos6→pos7→**pos2**→pos1→pos8', () => {
    const ranked = rankBuddyAccountsByBalance(ACCOUNTS, OPTIONS)
    const ids = ranked.map((a) => a.id)
    console.log('  [八档] ' + ids.join(' → '))
    expect(
      ids,
      '★★★ 位次 2（临期 11.2 ≤ 阈值 20）必须降到第 6 —— 用户的核心诉求',
    ).toEqual(['pos3', 'pos4', 'pos5', 'pos6', 'pos7', 'pos2', 'pos1', 'pos8'])
  })

  it('★★★ pos2 是「临期二档」，其余临期是「临期一档」', () => {
    expect(buddyTierRank(bal({ imminent: 11.2, short: 700 }), OPTIONS))
      .toEqual([BUDDY_BALANCE_TIER.imminent, 1])
    expect(buddyTierRank(bal({ imminent: 97.69, short: 700 }), OPTIONS))
      .toEqual([BUDDY_BALANCE_TIER.imminent, 0])
  })

  it('★★ 反向对照：阈值降到 5 ⇒ pos2（11.2 > 5）回到临期一档', () => {
    /**
     * ⚠️ **没有这条，上一条可能是别的原因碰巧**。
     */
    const ranked = rankBuddyAccountsByBalance(ACCOUNTS, { ...OPTIONS, imminentFloor: 5 })
    const ids = ranked.map((a) => a.id)
    console.log('  [阈值 5] ' + ids.join(' → '))
    expect(ids, '★★ 阈值 5 时 pos2 仍算临期一档 ⇒ 按位次排第一').toEqual([
      'pos2', 'pos3', 'pos4', 'pos5', 'pos6', 'pos7', 'pos1', 'pos8',
    ])
  })

  it('★★★ 阈值 0（不配）⇒ 行为与八档之前逐字节相同', () => {
    /**
     * ⚠️ **零回归的判据**：所有临期 > 0 的号都在临期一档 ⇒ 纯按位次。
     */
    const ranked = rankBuddyAccountsByBalance(ACCOUNTS, {})
    const ids = ranked.map((a) => a.id)
    console.log('  [不配阈值] ' + ids.join(' → '))
    expect(ids, '★★★ 不配阈值 ⇒ 按传入位次').toEqual([
      'pos2', 'pos3', 'pos4', 'pos5', 'pos6', 'pos7', 'pos1', 'pos8',
    ])
  })
})

describe('★★★ 八档判定的逐档边界', () => {
  const OPTIONS = { imminentFloor: 20, expiringFloor: 30, longTermFloor: 100 }

  it('★★★ 临期一档 vs 二档（`> 阈值` 是开区间）', () => {
    expect(buddyTierRank(bal({ imminent: 21 }), OPTIONS)[1], '★ 21 > 20 ⇒ 一档').toBe(0)
    expect(buddyTierRank(bal({ imminent: 20 }), OPTIONS)[1], '★★ 恰好 20 不算一档（`>` 不是 `>=`）').toBe(1)
    expect(buddyTierRank(bal({ imminent: 1 }), OPTIONS)[1], '★ 1 > 0 ⇒ 二档').toBe(1)
  })

  it('★★★ 短期一档 vs 二档', () => {
    /** ⚠️ 无临期，纯短期 31 > 30 ⇒ 短期一档。 */
    expect(buddyTierRank(bal({ short: 31 }), OPTIONS)).toEqual([BUDDY_BALANCE_TIER.expiring, 0])
    /** 恰好 30 ⇒ 二档。 */
    expect(buddyTierRank(bal({ short: 30 }), OPTIONS)).toEqual([BUDDY_BALANCE_TIER.expiring, 1])
  })

  it('★★★ 长期一档 vs 二档 vs 永久', () => {
    /** 长期 101 > 100 ⇒ 一档。 */
    expect(buddyTierRank(bal({ longTerm: 101 }), OPTIONS)).toEqual([BUDDY_BALANCE_TIER.permanent, 0])
    /** 长期 100（≤ 阈值）⇒ 二档。 */
    expect(buddyTierRank(bal({ longTerm: 100 }), OPTIONS)).toEqual([BUDDY_BALANCE_TIER.permanent, 1])
    /** 只有永久（无日期）⇒ 永久。 */
    expect(buddyTierRank(bal({ permanent: 500 }), OPTIONS)).toEqual([BUDDY_BALANCE_TIER.permanent, 2])
  })

  it('★★ 全空 ⇒ none', () => {
    expect(buddyTierRank(bal({}), OPTIONS)).toEqual([BUDDY_BALANCE_TIER.none, 0])
  })
})

describe('★★★ 锁定长期积分的语义（用户定案）', () => {
  it('★★★ 阈值 0 ⇒ 锁**全部**长期 + 永久（= 八档前的现行为）', () => {
    const OPTIONS = { allowPermanent: false, longTermFloor: 0 }
    expect(buddyTierRank(bal({ longTerm: 500 }), OPTIONS), '★ 有日期的长期 ⇒ 锁').toEqual([3, 0])
    expect(buddyTierRank(bal({ permanent: 500 }), OPTIONS), '★ 无日期的永久 ⇒ 锁').toEqual([3, 0])
  })

  it('★★★ 阈值 > 0 ⇒ 锁长期一档 + 永久，**长期二档仍可用**', () => {
    const OPTIONS = { allowPermanent: false, longTermFloor: 100 }
    expect(buddyTierRank(bal({ longTerm: 500 }), OPTIONS), '★★ 长期一档（>100）⇒ 锁').toEqual([3, 0])
    expect(buddyTierRank(bal({ longTerm: 50 }), OPTIONS), '★★★ 长期二档（≤100）⇒ **仍可用**').toEqual([2, 1])
    expect(buddyTierRank(bal({ permanent: 500 }), OPTIONS), '★ 永久 ⇒ 永远锁').toEqual([3, 0])
  })

  it('★★★ 锁定不影响临期/短期（它们会作废，锁长期时要先用掉）', () => {
    const OPTIONS = { allowPermanent: false, imminentFloor: 0, expiringFloor: 0, longTermFloor: 100 }
    expect(buddyTierRank(bal({ imminent: 5 }), OPTIONS), '★★ 临期照用').toEqual([0, 0])
    expect(buddyTierRank(bal({ short: 5 }), OPTIONS), '★★ 短期照用').toEqual([1, 0])
  })
})

describe('★★★ 元组比较（compareBuddyTierRank）', () => {
  it('★★ 字典序：tier 优先，其次 sub', () => {
    expect(compareBuddyTierRank([0, 0], [0, 1])).toBeLessThan(0)
    expect(compareBuddyTierRank([0, 1], [1, 0])).toBeLessThan(0)
    expect(compareBuddyTierRank([2, 2], [3, 0])).toBeLessThan(0)
    expect(compareBuddyTierRank([1, 1], [1, 0])).toBeGreaterThan(0)
    expect(compareBuddyTierRank([2, 1], [2, 1])).toBe(0)
  })

  it('★★★ 八档全序：临期一 < 临期二 < 短期一 < 短期二 < 长期一 < 长期二 < 永久 < none', () => {
    const ORDER = [
      bal({ imminent: 100 }),   // [0,0]
      bal({ imminent: 10 }),    // [0,1]
      bal({ short: 100 }),      // [1,0]
      bal({ short: 10 }),       // [1,1]
      bal({ longTerm: 500 }),   // [2,0]
      bal({ longTerm: 50 }),    // [2,1]
      bal({ permanent: 500 }),  // [2,2]
      bal({}),                  // [3,0]
    ]
    const OPTIONS = { imminentFloor: 20, expiringFloor: 30, longTermFloor: 100 }
    const ranks = ORDER.map((b) => buddyTierRank(b, OPTIONS))
    console.log('  [八档全序] ' + JSON.stringify(ranks))
    for (let i = 1; i < ranks.length; i += 1) {
      expect(
        compareBuddyTierRank(ranks[i - 1]!, ranks[i]!),
        '★★★ 第 ' + i + ' 档应严格小于第 ' + (i + 1) + ' 档',
      ).toBeLessThan(0)
    }
  })
})
