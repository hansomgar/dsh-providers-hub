/**
 * ★★★ **同档次内循环请求**（2026-12-06 用户要求）。
 *
 * ## 用户原话
 *
 * > 「在它们的档次窗口中增加一个开关：同档次内循环请求，主要作用就是开启这个
 * >  开关后，当选择了轮换起点为默认时，则请求按照同档次内每次请求都循环切换账号
 * >  来进行」
 *
 * ## 为什么只对这五家
 *
 * 用户实测确认**推理缓存账号间共享**：`qodercn` / `raccoon` / `astudio` /
 * `officeace` / `qwenworkintl`。
 *
 * 反例（同样是用户实测）：`buddy` 换号后缓存命中率**立即归零**
 * （A1=0 → B1=0 → A2 回到 93.1%）⇒ 对它在同档内换号会让缓存全失效、成本上升
 * ⇒ **不渲染**那个开关。
 *
 * ## 三条硬约束（本文件逐条守卫）
 *
 * 1. **档次优先不变**：临期一档永远先于临期二档；
 * 2. **用户显式设了起点时，开关不生效**（起点是明确意图）；
 * 3. **游标按 sessionId 分开**（与 `activeAccountOf` 同款：内存、不落盘）。
 */

import { describe, expect, it } from 'vitest'
import {
  rotateWithinTopTier,
  type BuddyAccountBalance,
} from '../../src/buddy-balance-rank.js'
import {
  SAME_TIER_ROUND_ROBIN_PROVIDERS,
  sharesPromptCacheAcrossAccounts,
  supportsSameTierRoundRobin,
} from '../../src/provider-registry.js'

/** 造一个账号余额：`imminent` / `expiring` / `longTerm` / `permanent` 四个桶。 */
function acc(
  id: string,
  buckets: {
    imminent?: number
    expiring?: number
    longTerm?: number
    permanent?: number
  },
): BuddyAccountBalance & { id: string } {
  return {
    id,
    expiringBalance: buckets.expiring ?? 0,
    imminentBalance: buckets.imminent ?? 0,
    longTermBalance: buckets.longTerm ?? 0,
    permanentBalance: buckets.permanent ?? 0,
  } as BuddyAccountBalance & { id: string }
}

/** 统一的分档选项（窗口 15 天 / 临期 5 天，无阈值）。 */
const OPTS = { allowPermanent: true }

describe('★★★ 五家渠道的能力判据', () => {
  it('★★★ 恰好是实测确认共享的七家', () => {
    /**
     * ⚠️ 排序必须与 `.sort()` 的字典序**逐字一致**（`astudio` < `codearts` < `officeace`）。
     * 我第一版把 codearts 写到末尾 ⇒ 期望值顺序不对 ⇒ 用例红。
     */
    expect([...SAME_TIER_ROUND_ROBIN_PROVIDERS].sort()).toEqual([
      'astudio',
      'codearts',
      'officeace',
      'qodercn',
      'qwenworkintl',
      'raccoon',
      'trae',
    ])
  })

  it('★★★ 这五家判据为 true', () => {
    for (const id of SAME_TIER_ROUND_ROBIN_PROVIDERS) {
      expect(supportsSameTierRoundRobin(id), id).toBe(true)
    }
  })

  it('★★★ **缓存是否共享**的判据：只有那 7 家为 true', () => {
    /**
     * ⚠️⚠️ 2026-12-06 语义拆分（用户要求）：这两个判据**不再等价**：
     *
     * | 判据 | 语义 | 范围 |
     * |---|---|---|
     * | `supportsSameTierRoundRobin` | **能不能开这个开关** | 20 家（所有能进档次窗口的）|
     * | **`sharesPromptCacheAcrossAccounts`** | 缓存是否**账号间共享** | **只有 7 家** |
     *
     * 后者决定提示条**绿还是红**。本条钉住它的范围。
     */
    for (const id of SAME_TIER_ROUND_ROBIN_PROVIDERS) {
      expect(sharesPromptCacheAcrossAccounts(id), id).toBe(true)
    }
    /** 反例：能开开关但**不共享缓存** ⇒ 提示应为红色。 */
    for (const id of ['buddy', 'workbuddy', 'qoder', 'minimax', 'doubao', 'today']) {
      expect(sharesPromptCacheAcrossAccounts(id), id).toBe(false)
      /** ★ 但它们**仍然能开**这个开关（用户 2026-12-06 要求铺到全部）。 */
      expect(supportsSameTierRoundRobin(id), `${id} 应能开开关`).toBe(true)
    }
  })

  it('★★★ `supportsSameTierRoundRobin` 现在覆盖**全部**能进档次窗口的渠道', () => {
    /**
     * 用户定案：「全部可以进入档次窗口设置的供应商都设置开启这个循环开关」
     * ⇒ 判据改为 `usesExpiryWindow === true`（20 家）。
     */
    const TIERED = [
      'astudio', 'autoclaw', 'autoclawintl', 'buddy', 'codearts', 'doubao',
      'lobsterai', 'magicrew', 'magicrewintl', 'minimax', 'minimaxintl',
      'officeace', 'qoder', 'qodercn', 'qwenworkintl', 'raccoon',
      'today', 'todayintl', 'trae', 'workbuddy',
    ]
    for (const id of TIERED) {
      expect(supportsSameTierRoundRobin(id), `${id} 应能开开关`).toBe(true)
    }
    /** 反例：不能进档次窗口 ⇒ 也不该有开关。 */
    for (const id of ['cline', 'gemini', 'qiniu', 'aggregate', 'zcode']) {
      expect(supportsSameTierRoundRobin(id), `${id} 不该有开关`).toBe(false)
    }
  })

  it('★★ 空串 / 未知渠道 ⇒ false（不抛错）', () => {
    expect(supportsSameTierRoundRobin('')).toBe(false)
    expect(supportsSameTierRoundRobin('nope')).toBe(false)
  })
})

describe('★★★ rotateWithinTopTier：同档内按游标轮转', () => {
  /** 三个号都在**临期**档（档位相同 ⇒ 才轮转）。 */
  const SAME_TIER = [
    acc('a', { imminent: 100 }),
    acc('b', { imminent: 200 }),
    acc('c', { imminent: 300 }),
  ]

  it('★★★ 首次（无游标）⇒ 原样返回', () => {
    const out = rotateWithinTopTier(SAME_TIER, OPTS, undefined)
    expect(out.map((x) => x.id)).toEqual(['a', 'b', 'c'])
  })

  it('★★★ 游标 = a ⇒ 下次从 b 开始（a 绕到末尾）', () => {
    const out = rotateWithinTopTier(SAME_TIER, OPTS, 'a')
    expect(out.map((x) => x.id), '★ 应该从游标的**下一个**开始').toEqual(['b', 'c', 'a'])
  })

  it('★★★ 游标 = c ⇒ 绕回 a（循环语义）', () => {
    const out = rotateWithinTopTier(SAME_TIER, OPTS, 'c')
    expect(out.map((x) => x.id)).toEqual(['a', 'b', 'c'])
  })

  it('★★★ 游标不在组内 ⇒ 原样（不猜）', () => {
    const out = rotateWithinTopTier(SAME_TIER, OPTS, 'zzz')
    expect(out.map((x) => x.id)).toEqual(['a', 'b', 'c'])
  })

  it('★★★ **档次优先不变**：临期永远排在永久前面（即使游标在永久档）', () => {
    /**
     * ⚠️⚠️ 这是**最关键的守卫**：同档内循环**绝不能**让永久档的号抢到临期档前面
     * —— 否则临期积分会白白过期，正是三档机制要避免的事。
     */
    const mixed = [
      acc('imminent-1', { imminent: 100 }),
      acc('imminent-2', { imminent: 100 }),
      acc('permanent-1', { permanent: 999 }),
      acc('permanent-2', { permanent: 888 }),
    ]
    /** 游标指向**永久档**的账号 ⇒ 也不能把它提到临期档之前 */
    const out = rotateWithinTopTier(mixed, OPTS, 'permanent-1')
    const order = out.map((x) => x.id)
    expect(
      order.indexOf('imminent-1'),
      '★★★ 临期档必须在永久档之前（同档循环不得破坏档序）',
    ).toBeLessThan(order.indexOf('permanent-1'))
    expect(order.indexOf('imminent-2')).toBeLessThan(order.indexOf('permanent-1'))
  })

  it('★★★ 游标在**临期档**内 ⇒ 只在临期档内轮转，永久档一个字不动', () => {
    const mixed = [
      acc('i1', { imminent: 100 }),
      acc('i2', { imminent: 100 }),
      acc('p1', { permanent: 999 }),
      acc('p2', { permanent: 888 }),
    ]
    const out = rotateWithinTopTier(mixed, OPTS, 'i1')
    expect(out.map((x) => x.id)).toEqual(['i2', 'i1', 'p1', 'p2'])
  })

  it('★★ 单账号 ⇒ 原样（不报错）', () => {
    const one = [acc('only', { imminent: 5 })]
    expect(rotateWithinTopTier(one, OPTS, 'only').map((x) => x.id)).toEqual(['only'])
  })

  it('★★ 空数组 ⇒ 空数组', () => {
    expect(rotateWithinTopTier([], OPTS, 'a')).toEqual([])
  })

  it('★★★ **不修改入参**（纯函数）', () => {
    const input = [...SAME_TIER]
    const before = input.map((x) => x.id)
    rotateWithinTopTier(input, OPTS, 'a')
    expect(input.map((x) => x.id), '★ 入参必须原样').toEqual(before)
  })

  it('★★★ 连续轮转三次 = 遍历全部三个号（每次换一个）', () => {
    /**
     * 模拟「同一档内每次请求换一个号」的真实序列：
     * 每次用**上次选中的那个**当游标 ⇒ 三次应覆盖全部三个号。
     */
    let cursor: string | undefined = undefined
    const seen: string[] = []
    for (let i = 0; i < 3; i += 1) {
      const out = rotateWithinTopTier(SAME_TIER, OPTS, cursor)
      const picked = out[0]!
      seen.push(picked.id)
      cursor = picked.id
    }
    expect(seen, '★★★ 三次请求必须轮到三个不同的号').toEqual(['a', 'b', 'c'])
  })

  it('★★ 八档细分：临期一档 / 二档是**不同的组**（不互相轮转）', () => {
    /**
     * ⚠️ 「临期一档」= `imminent > floor`，「临期二档」= `0 < imminent <= floor`。
     * 两者是**独立的档**（用户定案），游标不能跨档轮转。
     */
    const withFloor = { ...OPTS, imminentFloor: 150 }
    const two = [
      acc('tier1', { imminent: 200 }), // > 150 ⇒ 临期一档
      acc('tier2', { imminent: 100 }), // <= 150 ⇒ 临期二档
    ]
    const out = rotateWithinTopTier(two, withFloor, 'tier2')
    expect(
      out.map((x) => x.id),
      '★ 游标在二档 ⇒ 一档不动、二档保持（它只有自己）',
    ).toEqual(['tier1', 'tier2'])
  })
})
