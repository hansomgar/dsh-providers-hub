/**
 * ★★★ **八档拆桶的连锁回归守卫**（2026-11-29）
 *
 * ## 本文件防的是**我本轮引入的一个真实阻断级缺陷**
 *
 * 加八档时，我把后端 `BuddyCreditSplit.permanent` **拆成两个桶**：
 * `longTerm`（≥15 天、**有日期**）与 `permanent`（**无日期**）。
 *
 * ⚠️ 但**旧的 `buddyBalanceTier` 没跟着读 `longTermBalance`** ⇒
 * 「只有长期积分」的号被判成 **`none`（不可用）**。
 *
 * 实测复现（拆桶后 `longTerm: 100` / `permanent: 0`）：
 *
 * ```
 * buddyBalanceTier = 3 (none)   🔴 缺陷
 * buddyTierRank    = [2, 0]     ✅ 新写的那个是对的
 * ```
 *
 * ## 为什么后果严重（不是「显示不对」那么轻）
 *
 * | 消费点 | 症状 |
 * |---|---|
 * | `rankBuddyAccountsByManualOrder`（严格手动序）| 把该号**沉底** ⇒ 用户可见的排序错 |
 * | `cachedTierOf` 返回 3 | `subagent-start.ts:483` 的 `tier >= none` 把它**过滤** ⇒ 子代理锚点丢失 |
 * | `:818` 的 `definitive` 判 | 算成「明确只剩永久」⇒ 报 `exhausted`，**不走降级** |
 *
 * ⇒ 一个号只要「长期有额度、永久为 0」，就会在整个链路里**消失**。
 *
 * ⚠️ 而它**只在 `longTerm > 0 且 permanent === 0` 时暴露** ——
 * 大多数 fixture 两者都 > 0 或都为 0，所以**很容易漏测**。
 * 本文件专门钉这个形状。
 */
import { describe, expect, it } from 'vitest'

import {
  BUDDY_BALANCE_TIER,
  buddyBalanceTier,
  buddyTierRank,
} from '../../src/buddy-balance-rank.js'

/** 拆桶后的入参（`longTerm` 与 `permanent` 独立给）。 */
function buckets(over: {
  imminent?: number
  short?: number
  longTerm?: number
  permanent?: number
} = {}) {
  const imminent = over.imminent ?? 0
  const short = over.short ?? 0
  return {
    expiringBalance: imminent + short,
    imminentBalance: imminent,
    longTermBalance: over.longTerm ?? 0,
    permanentBalance: over.permanent ?? 0,
  }
}

describe('★★★ 拆桶连锁：`buddyBalanceTier` 必须把「长期」也算进 permanent 档', () => {
  it('★★★ 只有长期（有日期）⇒ **必须判 permanent，不能判 none**', () => {
    /**
     * ## 这就是那个真缺陷的形状
     *
     * `longTerm: 100` / `permanent: 0`（= 上游给了日期、且 ≥15 天）。
     * 修前：`buddyBalanceTier` 只读 `permanentBalance` ⇒ 返回 `none`（3）。
     */
    const entry = buckets({ longTerm: 100 })
    const tier = buddyBalanceTier(entry, {})
    console.log('  [只长期 100] buddyBalanceTier = ' + tier)
    expect(
      tier,
      '★★★ 拆桶后「只有长期」的号必须仍是 permanent 档 —— 判 none 会让它在全链路消失',
    ).toBe(BUDDY_BALANCE_TIER.permanent)
  })

  it('★★★ 只有永久（无日期）⇒ permanent（零回归）', () => {
    expect(buddyBalanceTier(buckets({ permanent: 100 }), {})).toBe(BUDDY_BALANCE_TIER.permanent)
  })

  it('★★★ 长期 + 永久都有 ⇒ permanent', () => {
    expect(buddyBalanceTier(buckets({ longTerm: 50, permanent: 50 }), {})).toBe(BUDDY_BALANCE_TIER.permanent)
  })

  it('★★★ 锁定态下长期仍不可用（锁定语义不因拆桶而变）', () => {
    /**
     * ⚠️ **反向对照**：上一条修的是「未锁定时要认长期」，
     * 但不能顺手把「锁定态」也放行 —— 那会让锁定形同虚设。
     */
    expect(
      buddyBalanceTier(buckets({ longTerm: 100 }), { allowPermanent: false }),
      '★★★ 锁定长期积分 ⇒ 只有长期的号必须不可用',
    ).toBe(BUDDY_BALANCE_TIER.none)
    expect(
      buddyBalanceTier(buckets({ permanent: 100 }), { allowPermanent: false }),
      '★★ 锁定 ⇒ 只有永久的号也不可用',
    ).toBe(BUDDY_BALANCE_TIER.none)
  })

  it('★★ 临期/短期仍优先于长期（拆桶不影响前四档顺序）', () => {
    /** ⚠️ 有临期时即使长期有 1000 也先判临期。 */
    expect(buddyBalanceTier(buckets({ imminent: 5, longTerm: 1000 }), {}))
      .toBe(BUDDY_BALANCE_TIER.imminent)
    expect(buddyBalanceTier(buckets({ short: 5, longTerm: 1000 }), {}))
      .toBe(BUDDY_BALANCE_TIER.expiring)
  })
})

describe('★★★ 两个判据在「拆桶形状」上必须一致', () => {
  /**
   * ⚠️ **这是本缺陷的元判据**：`buddyBalanceTier`（四档）与 `buddyTierRank`（八档）
   * 是**同一份事实的两种精度**。若它们在「某档是否成立」上分叉，下游就会出现
   * 「排序说可用、选号说不可用」这类矛盾。
   *
   * ⇒ 用一张表逐格对拍：**四档判 none ⇔ 八档判 [3,0]**。
   */
  const CASES: Array<[string, ReturnType<typeof buckets>]> = [
    ['只临期', buckets({ imminent: 100 })],
    ['只短期', buckets({ short: 100 })],
    ['只长期', buckets({ longTerm: 100 })],
    ['只永久', buckets({ permanent: 100 })],
    ['长期+永久', buckets({ longTerm: 50, permanent: 50 })],
    ['临期+长期', buckets({ imminent: 10, longTerm: 100 })],
    ['全空', buckets({})],
  ]

  for (const [name, entry] of CASES) {
    it(`★★ ${name}：四档 none ⇔ 八档 [3,0]`, () => {
      const tier = buddyBalanceTier(entry, {})
      const rank = buddyTierRank(entry, {})
      const tierUsable = tier !== BUDDY_BALANCE_TIER.none
      const rankUsable = rank[0] !== BUDDY_BALANCE_TIER.none
      console.log(`  [${name}] 四档=${tier} 八档=${JSON.stringify(rank)}`)
      expect(
        tierUsable,
        `★★ 「${name}」在两个判据里的可用性必须一致（四档 ${tier} vs 八档 ${JSON.stringify(rank)}）`,
      ).toBe(rankUsable)
    })
  }

  it('★★★ 锁定态下两判据也一致', () => {
    for (const [name, entry] of CASES) {
      const tier = buddyBalanceTier(entry, { allowPermanent: false })
      const rank = buddyTierRank(entry, { allowPermanent: false })
      expect(
        tier !== BUDDY_BALANCE_TIER.none,
        `★★★ 锁定态「${name}」两判据必须一致（四档 ${tier} vs 八档 ${JSON.stringify(rank)}）`,
      ).toBe(rank[0] !== BUDDY_BALANCE_TIER.none)
    }
  })
})
