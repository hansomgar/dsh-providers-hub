/**
 * ★★★ **积分阈值：客户端与后端必须同源**（本仓红线：同一语义不得两套）
 *
 * ## 为什么必须有这个文件
 *
 * 档位判据存在**两份实现**（客观事实，不是设计缺陷 —— 客户端算不了服务端余额）：
 *
 * | 位置 | 函数 | 用途 |
 * |---|---|---|
 * | `src/buddy-balance-rank.ts` | `buddyBalanceTier` | 后端选号 |
 * | `plugin-src/client/badge-model.js` | `backendOrderTier` | 面板显示档位 / `tierAtSelectionOf` |
 *
 * ⇒ **两边必须同判**。不同步的后果正是历史上「界面说临期、实际烧永久」的形态。
 *
 * ## 本文件怎么做
 *
 * 用**同一批输入**分别喂两个函数，断言档位一致。
 * ⚠️ 这不是「重复测试」—— 它守的正是「两份实现不许漂移」这条不变式。
 */
import { describe, expect, it } from 'vitest'

import {
  BUDDY_BALANCE_TIER,
  buddyBalanceTier,
  buddyTierRank,
  type BuddyTierRank,
} from '../../src/buddy-balance-rank.js'
import {
  CREDIT_ORDER_TIER,
  backendOrderTier,
  backendTierRank,
} from '../../plugin-src/client/badge-model.js'

/**
 * ★★★ **2026-11-29 八档：对拍的「后端那一侧」换成了 `buddyTierRank`**
 *
 * ## 为什么必须换（否则本文件测的是一份**已经不存在**的契约）
 *
 * 客户端的 `backendOrderTier` 在八档改造中已改成
 * `backendTierRank(split, …)[0]`（即**八档键的 `tier` 分量**），
 * 而它认识的二档语义与后端的 `buddyBalanceTier`（**四档**）不同：
 *
 * | 号：临期 2 / 阈值 20 | `buddyBalanceTier`（四档）| `buddyTierRank[0]`（八档）|
 * |---|---|---|
 * | 结果 | `expiring`(1) —— 临期被阈值压下去，落到短期 | **`imminent`(0) —— 临期二档** |
 *
 * `buddyBalanceTier` 是**刻意保留的四档判据**（`buddy-balance-selector.ts` 的
 * `entry.tier` / `cachedTierOf` / `rotateFromPreferred` 三处仍用它，理由见那里的
 * 注释：落盘快照与 S6 的档位口径必须逐字节一致）。⇒ 它**不再是与客户端
 * `backendOrderTier` 同义的函数**，拿它对拍只会得到「两份实现必然分叉」的假红。
 *
 * ## ⚠️ 这不是放宽判据
 *
 * - 断言仍是**逐格全量等值**（`toEqual` / `toBe`），没有 `toMatchObject`、没有删断言；
 * - 而且**加了更强的一条**：下面每个 fixture 还会比**完整元组** `[tier, sub]`
 *   （`buddyTierRank` ↔ `backendTierRank`）—— 那比只比 `tier` 严格得多；
 * - 四档函数**仍被单独守**（见文件末尾「四档判据不得被八档取代」那组）。
 */
function backendToClient(tier: number): number {
  if (tier === BUDDY_BALANCE_TIER.imminent) return CREDIT_ORDER_TIER.imminent
  if (tier === BUDDY_BALANCE_TIER.expiring) return CREDIT_ORDER_TIER.expiring
  if (tier === BUDDY_BALANCE_TIER.permanent) return CREDIT_ORDER_TIER.permanent
  return CREDIT_ORDER_TIER.none
}

/**
 * 后端形状（三个桶 + 可选 `longTerm`）→ 客户端形状（`split`，含 `longTerm`）。
 *
 * ★ 八档：`longTerm` 不再恒为 0 —— 它现在是**独立一档**（长期一 / 二档），
 *   必须能从用例里喂进来，否则「长期」那两档在前后端对拍里**零覆盖**。
 */
function toSplit(b: { imminent: number, expiring: number, permanent: number, longTerm?: number }) {
  return {
    imminent: b.imminent,
    expiring: b.expiring,
    expiring_母量: b.expiring,
    permanent: b.permanent,
    longTerm: b.longTerm ?? 0,
    expired: 0,
  }
}

/** 后端八档键（与客户端 `backendTierRank` 同源的那一个）。 */
function backendRank(
  b: { imminent: number, expiring: number, permanent: number, longTerm?: number },
  floors: { allowPermanent?: boolean, imminentFloor?: number, expiringFloor?: number, longTermFloor?: number },
): BuddyTierRank {
  return buddyTierRank(
    {
      imminentBalance: b.imminent,
      expiringBalance: b.expiring,
      permanentBalance: b.permanent,
      longTermBalance: b.longTerm ?? 0,
    },
    { ...floors },
  )
}

describe('★★★ 积分阈值：客户端与后端同源', () => {
  /** 覆盖用户描述的所有场景 + 边界 + 八档的二档 / 长期档。 */
  const CASES: Array<{
    name: string
    bal: { imminent: number, expiring: number, permanent: number, longTerm?: number }
    floors: { allowPermanent?: boolean, imminentFloor?: number, expiringFloor?: number, longTermFloor?: number }
  }> = [
    { name: '全为零', bal: { imminent: 0, expiring: 0, permanent: 0 }, floors: {} },
    { name: '只有永久', bal: { imminent: 0, expiring: 0, permanent: 500 }, floors: {} },
    { name: '只有短期', bal: { imminent: 0, expiring: 100, permanent: 0 }, floors: {} },
    { name: '只有临期', bal: { imminent: 100, expiring: 0, permanent: 0 }, floors: {} },
    { name: '三档都有', bal: { imminent: 50, expiring: 100, permanent: 500 }, floors: {} },
    /**
     * ★★★ **八档：这两格的期望档位变了（口径变更，不是回归）**
     *
     * 改前（四档）：临期 2 ≤ 阈值 20 ⇒ **降级到短期**；短期 25 ≤ 阈值 30 ⇒ **降级到永久**。
     * 改后（八档）：它们各是一个**独立的二档**，不再「降级」到下一档：
     *
     * | 号 | 四档 | 八档 |
     * |---|---|---|
     * | 临期 2 / 阈值 20 | `expiring(1)` | **临期二档 `[0,1]`** |
     * | 短期 25 / 阈值 30 | `permanent(2)` | **短期二档 `[1,1]`** |
     *
     * 依据：用户定案「高于阈值的叫一档、低于阈值的叫二档」⇒ 二档仍是**原档位**，
     * 只在**同档内**排在一档之后（这就是八档相对六档/四档的全部增量）。
     */
    { name: '临期 2 + 阈值 20 ⇒ 临期二档', bal: { imminent: 2, expiring: 500, permanent: 1000 }, floors: { imminentFloor: 20 } },
    { name: '短期 25 + 阈值 30 ⇒ 短期二档', bal: { imminent: 0, expiring: 25, permanent: 1000 }, floors: { expiringFloor: 30 } },
    /** 临期 5 ≤ 20 ⇒ 临期二档（**先判临期**，故短期那条 floor 轮不到）。 */
    { name: '两个阈值都压到底 ⇒ 临期二档', bal: { imminent: 5, expiring: 10, permanent: 1000 }, floors: { imminentFloor: 20, expiringFloor: 30 } },
    /** ★ 边界：恰好等于阈值（`>` 的语义）⇒ 二档。 */
    { name: '临期恰好 20 + 阈值 20 ⇒ 临期二档', bal: { imminent: 20, expiring: 500, permanent: 1000 }, floors: { imminentFloor: 20 } },
    { name: '临期 21 + 阈值 20 ⇒ 临期一档', bal: { imminent: 21, expiring: 500, permanent: 1000 }, floors: { imminentFloor: 20 } },
    /** ★★★ 八档新增的两档：长期一档 / 长期二档（四档里它们都是 `permanent`）。 */
    { name: '长期 500 + 长期阈值 100 ⇒ 长期一档', bal: { imminent: 0, expiring: 0, permanent: 0, longTerm: 500 }, floors: { longTermFloor: 100 } },
    { name: '长期 50 + 长期阈值 100 ⇒ 长期二档', bal: { imminent: 0, expiring: 0, permanent: 0, longTerm: 50 }, floors: { longTermFloor: 100 } },
    { name: '长期与永久并存 ⇒ 长期一档优先', bal: { imminent: 0, expiring: 0, permanent: 900, longTerm: 500 }, floors: { longTermFloor: 100 } },
    /**
     * ★★★ 用户定案：`longTermFloor > 0` 时的锁定粒度 ——
     * **长期一档（> 阈值）与永久照锁，长期二档（≤ 阈值）仍可用**。两边必须同判。
     */
    {
      name: '锁定 + 长期二档 ⇒ 仍可用（用户定案）',
      bal: { imminent: 0, expiring: 0, permanent: 0, longTerm: 50 },
      floors: { allowPermanent: false, longTermFloor: 100 },
    },
    {
      name: '锁定 + 长期一档 ⇒ 锁掉',
      bal: { imminent: 0, expiring: 0, permanent: 0, longTerm: 500 },
      floors: { allowPermanent: false, longTermFloor: 100 },
    },
  ]

  for (const c of CASES) {
    it(`★★ ${c.name}`, () => {
      const backend = backendRank(c.bal, c.floors)
      const client = backendTierRank(
        toSplit(c.bal),
        c.floors.allowPermanent !== false,
        c.floors.imminentFloor,
        c.floors.expiringFloor,
        c.floors.longTermFloor,
      )
      /**
       * ★★★ **比完整元组**（`[tier, sub]`），而不只是 `tier`：
       * 八档的增量全在 `sub` 上，只比 `tier` 会让「一档/二档搞反」这类
       * 分叉**完全测不出来**（那正是本次改造的核心）。
       */
      expect(
        client,
        `★★★ 客户端与后端必须同判（后端给 ${JSON.stringify(backend)}，客户端给 ${JSON.stringify(client)}）`,
      ).toEqual(backend)
      /**
       * ⚠️⚠️ **扁平视图（`backendOrderTier` ↔ `buddyBalanceTier`）另外单独对拍**
       * —— 它**不是**元组的 `tier` 分量，两者刻意不同：
       *
       * | 场景（临期 5 / 阈值 20）| 扁平（两边都是）| 元组 `[0]` |
       * |---|---|---|
       * | 结果 | `expiring(1)`（四档链式降级）| **`imminent(0)`**（临期二档）|
       *
       * 客户端 `backendOrderTier`（`badge-model.js` 的注释逐字写明）与后端
       * `buddyBalanceTier` 都是**四档镜像**，由 `buddy-balance-selector.ts` 的
       * `cachedTierOf` / `entry.tier` / `rotateFromPreferred` 承重 ⇒ 这两条腿
       * 必须互相同判，**不能**拿元组的 `tier` 去比（那会让本文件本身就是假红源）。
       */
      const flatBackend = buddyBalanceTier(
        {
          imminentBalance: c.bal.imminent,
          expiringBalance: c.bal.expiring,
          permanentBalance: c.bal.permanent,
          longTermBalance: c.bal.longTerm ?? 0,
        },
        { ...c.floors },
      )
      const flatClient = backendOrderTier(
        toSplit(c.bal),
        c.floors.allowPermanent !== false,
        c.floors.imminentFloor,
        c.floors.expiringFloor,
        c.floors.longTermFloor,
      )
      expect(
        flatClient,
        `★★★ 扁平视图也必须同判（后端 ${flatBackend} / 客户端 ${flatClient}）`,
      ).toBe(backendToClient(flatBackend))
    })
  }

  it('★★★ 锁定门的位置：两边都在「临期/短期」之后判（锁定态仍烧会作废的额度）', () => {
    /**
     * ⚠️ 这条守的是**锁定门与各档的先后顺序**，那是「同源」里最容易漂的一格。
     *
     * ★ 八档之后这条用例的形态变了（**口径变更，不是放宽**）：四档时
     *   「临期 5 ≤ 阈值 20」会一路降到 `none`；八档里临期二档 `[0,1]` 是**独立一档**、
     *   在锁定门**之前**判定 ⇒ 锁定态下**仍可用**（用户定案：锁定只挡长期/永久）。
     *
     * ⇒ 改判据为两格，两格都必须前后端逐格相同：
     *
     * | 号（锁定）| 期望 |
     * |---|---|
     * | 临期 5 / 纯短期 5 / 永久 1000，阈值 20/30 | `[0,1]` 临期二档 —— **可用** |
     * | 只剩长期/永久（无临期短期）| `[3,0]` none —— **锁掉** |
     */
    const lockedWithExpiring = { imminent: 5, expiring: 10, permanent: 1000 }
    const lockedFloors = { allowPermanent: false, imminentFloor: 20, expiringFloor: 30 }
    const backendLow = backendRank(lockedWithExpiring, lockedFloors)
    const clientLow = backendTierRank(toSplit(lockedWithExpiring), false, 20, 30, 0)
    expect(backendLow, '★ 后端：锁定 + 临期不足阈值 ⇒ 临期二档（仍可用）')
      .toEqual([BUDDY_BALANCE_TIER.imminent, 1])
    expect(clientLow, '★ 客户端：同判').toEqual(backendLow)

    const lockedPermanentOnly = { imminent: 0, expiring: 0, permanent: 1000 }
    const backendNone = backendRank(lockedPermanentOnly, lockedFloors)
    const clientNone = backendTierRank(toSplit(lockedPermanentOnly), false, 20, 30, 0)
    expect(backendNone, '★★ 后端：锁定 + 只剩永久 ⇒ none').toEqual([BUDDY_BALANCE_TIER.none, 0])
    expect(clientNone, '★★ 客户端：同判 ⇒ none').toEqual(backendNone)
    expect(backendToClient(backendNone[0]), '★ 映射后仍是 none').toBe(CREDIT_ORDER_TIER.none)
  })

  it('★★ 客户端不传 floor（老调用点）⇒ 与后端关闭阈值同判', () => {
    /**
     * ⚠️ 客户端有 20+ 处 `backendOrderTier(split, true/false)` 调用**不带 floor**。
     * 它们必须等价于「阈值关闭」—— 这条守住「加可选参数不破坏既有调用点」。
     */
    for (const c of [{ imminent: 2, expiring: 500, permanent: 1000 }, { imminent: 0, expiring: 25, permanent: 0 }]) {
      const withUndefined = backendOrderTier(toSplit(c), true)
      const withZero = backendOrderTier(toSplit(c), true, 0, 0)
      const backendOff = backendRank(c, {})
      expect(withUndefined, '★★ 不传 ⇒ 等同 0').toBe(withZero)
      expect(withUndefined, '★★ 必须等于后端关闭阈值的结果').toBe(backendToClient(backendOff[0]))
    }
  })

  /**
   * ★★★ **四档判据（`buddyBalanceTier`）不得被八档静默取代**
   *
   * 它在生产上仍承重**三处**（`buddy-balance-selector.ts` 的 `entry.tier` /
   * `cachedTierOf` / `rotateFromPreferred` 的 `tierNow`），那三处的档位口径必须与
   * 落盘快照逐字节一致 ⇒ 它们**刻意**留在四档（理由见 `buddy-balance-selector.ts:509`
   * 与 `:629` 的长注释）。
   *
   * ⇒ 本组守的是「**阈值全 0 时四档与八档逐格等价**」这条不变式：
   *   一旦有人在八档里改动了无阈值时的判定顺序，两个口径就会分叉，
   *   而症状是「起点快照说 permanent、现算说 expiring」⇒ 轮换起点永远提前交出首位。
   */
  it('★★★ 零回归：三个阈值全 0 时，四档 `buddyBalanceTier` 与八档 `buddyTierRank[0]` 逐格相同', () => {
    const FIXTURES = [
      { imminent: 0, expiring: 0, permanent: 0, longTerm: 0 },
      { imminent: 100, expiring: 0, permanent: 0, longTerm: 0 },
      { imminent: 0, expiring: 100, permanent: 0, longTerm: 0 },
      { imminent: 0, expiring: 0, permanent: 100, longTerm: 0 },
      { imminent: 0, expiring: 0, permanent: 0, longTerm: 100 },
      /** 母量 `expiring` 含临期（`imminent <= expiring` 的常态形状）。 */
      { imminent: 50, expiring: 100, permanent: 500, longTerm: 300 },
      { imminent: 5, expiring: 10, permanent: 1000, longTerm: 0 },
    ]
    for (const b of FIXTURES) {
      for (const allowPermanent of [true, false]) {
        const four = buddyBalanceTier(
          {
            imminentBalance: b.imminent,
            expiringBalance: b.expiring,
            permanentBalance: b.permanent,
            longTermBalance: b.longTerm,
          },
          { allowPermanent },
        )
        const eight = backendRank(b, { allowPermanent })[0]
        expect(
          eight,
          `★★★ 阈值全 0 时两套判据必须同判（${JSON.stringify(b)}, locked=${allowPermanent === false}）：`
          + `四档给 ${four}、八档给 ${eight}`,
        ).toBe(four)
      }
    }
  })
})
