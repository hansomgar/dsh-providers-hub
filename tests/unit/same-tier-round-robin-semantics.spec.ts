/**
 * ★★★ **同档次内循环请求 —— 语义守卫**（2026-12-06 用户追问后补）。
 *
 * ## 用户原话
 *
 * > 「在轮换时候，应该只会在优先档次内轮换，直到全部账号都降档了，然后再到
 * >  降档内轮换吧，如果账号不可用或者积分不够了，它会跳过然后到下一个账号吧」
 *
 * ## 两句话都是**要求**，不是提问 —— 本文件把它们钉成不变量。
 *
 * | # | 不变量 | 反例（违反时会怎样）|
 * |---|---|---|
 * | 1 | **只在最高可用档内轮换**，全池都降档后才降到下一档 | 临期还有额度时就去烧永久 ⇒ 临期积分白白过期 |
 * | 2 | **不可用 / 无额度的账号会被跳过** | 轮转卡在一个已烧空的号上 ⇒ 每次都失败或空转 |
 *
 * ⚠️ 这两条与 `rotateFromPreferred` 的「起点绝对第一」**不冲突**：那个是用户
 * 显式设了起点时的语义，本文件只管「起点 = 默认 + 开关开」那条腿
 *（`BuddyBalanceSelector.select` 里 `rotationStartId === undefined` 才走轮转）。
 */

import { describe, expect, it } from 'vitest'
import {
  buddyTierRank,
  rankBuddyAccountsByBalance,
  rotateWithinTopTier,
  type BuddyAccountBalance,
} from '../../src/buddy-balance-rank.js'

type Account = BuddyAccountBalance & { id: string }

/** 造账号：四桶任填；全 0 ⇒ `none` 档（不可用）。 */
function acc(
  id: string,
  b: { imminent?: number; expiring?: number; longTerm?: number; permanent?: number } = {},
): Account {
  return {
    id,
    expiringBalance: b.expiring ?? 0,
    imminentBalance: b.imminent ?? 0,
    longTermBalance: b.longTerm ?? 0,
    permanentBalance: b.permanent ?? 0,
  } as Account
}

const OPTS = { allowPermanent: true }

/** 模拟「连发 N 次请求」：每次读游标 → 轮转 → 取第一个 → 推进游标。 */
function simulate(
  pool: readonly Account[],
  times: number,
  options: { sameTierRoundRobin?: boolean } = {},
): string[] {
  const out: string[] = []
  let cursor: string | undefined
  for (let i = 0; i < times; i += 1) {
    const ranked = rankBuddyAccountsByBalance(pool, OPTS)
    const rotated = options.sameTierRoundRobin === false
      ? [...ranked]
      : rotateWithinTopTier(ranked, OPTS, cursor)
    const picked = rotated[0]!
    out.push(picked.id)
    cursor = picked.id
  }
  return out
}

describe('★★★ 不变量 1：只在「最高可用档」内轮换', () => {
  it('★★★ 临期档有 2 个号 ⇒ 5 次请求**全在临期档内**，永不去烧永久', () => {
    const pool = [
      acc('临期A', { imminent: 100 }),
      acc('永久A', { permanent: 900 }),
      acc('临期B', { imminent: 100 }),
      acc('永久B', { permanent: 800 }),
    ]
    const seq = simulate(pool, 5)
    /** ⚠️ 这是本不变量最核心的断言：一个永久号都不能出现。 */
    expect(
      seq.filter((id) => id.startsWith('永久')),
      '★★★ 临期档还有额度时**绝不能**去烧永久积分（否则临期会白白过期）',
    ).toEqual([])
    /** 且确实在临期档内轮换（不是恒选同一个）。 */
    expect(new Set(seq).size, '★ 应在这两个临期号之间轮换').toBe(2)
    expect(seq, '★ 轮换序列').toEqual(['临期A', '临期B', '临期A', '临期B', '临期A'])
  })

  it('★★★ 临期档烧空后 ⇒ **自动降到下一档并在该档内轮换**', () => {
    const pool = [
      /** 两个临期号都已烧空（`none` 档） */
      acc('临期A'),
      acc('永久A', { permanent: 900 }),
      acc('临期B'),
      acc('永久B', { permanent: 800 }),
    ]
    const seq = simulate(pool, 3)
    expect(
      seq.every((id) => id.startsWith('永久')),
      '★★★ 临期烧空后必须降到永久档（且不得再选回临期号）',
    ).toBe(true)
    expect(new Set(seq).size, '★ 在永久档内也要轮换').toBe(2)
  })

  it('★★★ 三档混合 ⇒ 只在前两档依次消费，`none` 档永不选中', () => {
    const pool = [
      acc('临期', { imminent: 100 }),
      acc('短期', { expiring: 100 }),
      acc('永久', { permanent: 500 }),
      acc('无额度'),
    ]
    const seq = simulate(pool, 6)
    expect(seq.includes('无额度'), '★★ `none` 档（无任何额度）绝不能选中').toBe(false)
    /** 前几次必然在临期档（档位更高）。 */
    expect(seq[0]).toBe('临期')
  })

  it('★★★ 八档细分：临期一档 / 二档是**不同档**，一档还有额度时不去二档', () => {
    /**
     * `imminentFloor` 把临期拆成一/二档：`> floor` 是一档，`0 < x <= floor` 是二档。
     * 一档更优先 ⇒ 一档还有额度时**只在一档内**轮换。
     */
    const opts = { ...OPTS, imminentFloor: 150 }
    const pool = [acc('一档A', { imminent: 200 }), acc('二档A', { imminent: 100 }), acc('一档B', { imminent: 300 })]
    const ranked = rankBuddyAccountsByBalance(pool, opts)
    /** 一档两个在前、二档在后 */
    expect(ranked.map((x) => x.id)).toEqual(['一档A', '一档B', '二档A'])
    let cursor: string | undefined
    const seq: string[] = []
    for (let i = 0; i < 4; i += 1) {
      const rotated = rotateWithinTopTier(ranked, opts, cursor)
      const picked = rotated[0]!
      seq.push(picked.id)
      cursor = picked.id
    }
    expect(seq.includes('二档A'), '★★★ 一档还有额度时不得降到二档').toBe(false)
    expect(new Set(seq).size, '★ 在一档的两个号之间轮换').toBe(2)
  })
})

describe('★★★ 不变量 2：不可用 / 无额度的账号必须被跳过', () => {
  it('★★★ 游标停在一个「已烧空」的号上 ⇒ 下次请求跳开它', () => {
    /**
     * 这是最危险的形态：上一轮选中 A，下一轮 A 烧空了。
     * 若轮转卡在 A 上，用户会看到「一直失败」或「一直选同一个空号」。
     */
    const pool = [
      acc('B', { imminent: 100 }),
      acc('C', { permanent: 500 }),
      /** A 已烧空 —— 排在最后（`none` 档） */
      acc('A'),
    ]
    const ranked = rankBuddyAccountsByBalance(pool, OPTS)
    expect(ranked.map((x) => x.id), '★ 已烧空的号应被排到最后').toEqual(['B', 'C', 'A'])
    const rotated = rotateWithinTopTier(ranked, OPTS, 'A')
    expect(
      rotated[0]!.id,
      '★★★ 游标指向已烧空的号时，必须跳到下一个**可用**号（不能停在它身上）',
    ).not.toBe('A')
  })

  it('★★★ 游标指向的号已被删除 / 不在候选里 ⇒ 从档首开始', () => {
    const pool = [acc('X', { imminent: 100 }), acc('Y', { imminent: 100 })]
    const rotated = rotateWithinTopTier(pool, OPTS, '已删除的Z')
    expect(rotated.map((x) => x.id), '★★ 游标失效 ⇒ 回落档首（合理，不能抛错）').toEqual(['X', 'Y'])
  })

  it('★★★ 某档只剩 1 个号 ⇒ 仍选它（不能为了「轮转」去烧更低档）', () => {
    /**
     * ⚠️ 这一格容易写反：有人会以为「轮转不了就该换档」。
     * 但那个号**还有额度**，跳过它去烧永久 = 浪费临期 ⇒ 正确的是仍选它。
     */
    const pool = [acc('唯一临期', { imminent: 100 }), acc('永久', { permanent: 500 })]
    const seq = simulate(pool, 3)
    expect(seq.every((id) => id === '唯一临期'), '★★ 该档唯一的号仍应被反复使用').toBe(true)
  })

  it('★★★ `none` 档的号在轮转后仍排在最后（不会被游标提到前面）', () => {
    const pool = [
      acc('临期A', { imminent: 100 }),
      acc('空号'),
      acc('临期B', { imminent: 100 }),
    ]
    /** 游标指向空号（它独占 `none` 档）⇒ 绝不能让它排到前面 */
    const rotated = rotateWithinTopTier(rankBuddyAccountsByBalance(pool, OPTS), OPTS, '空号')
    expect(rotated[0]!.id, '★★ 空号（none 档）不得因游标而排到首位').toBe('临期A')
    expect(
      buddyTierRank(rotated[0]!, OPTS)[0],
      '★ 首位必须是可用档（`none` = 3）',
    ).not.toBe(3)
  })

  it('★★★ 全池只有 `none` 档时 ⇒ 原样返回（不抛错、不假装能轮转）', () => {
    /**
     * ⚠️ 这一格钉的是「选最高可用档」那段循环的**边界**：
     * 若判据写成「取第一个组」（不看可用性），那么一个「全是空号」的池
     * 仍会走到旋转分支 —— 虽然结果看着一样，但那是**巧合**，不是判据正确。
     *
     * 真正的判据判据是：**没有任何可用组时就该立即原样返回**。
     */
    const pool = [acc('空1'), acc('空2')]
    const rotated = rotateWithinTopTier(rankBuddyAccountsByBalance(pool, OPTS), OPTS, '空1')
    expect(rotated.map((x) => x.id), '★★ 全不可用 ⇒ 原样返回').toEqual(['空1', '空2'])
  })

  it('★★★ 游标指向「不可用档里的号」时，**不得**把它提到可用号前面', () => {
    /**
     * ⚠️ 钉的是旋转分支的「游标必须在**当前最高可用档**的组里」这条前置判据。
     *
     * 构造：临期档（可用，2 个）+ `none` 档（1 个空号）。
     * 游标刻意指向那个空号 —— 它在 `none` 组里，**不在**临期组里。
     * 正确行为：`findIndex` 得 -1 ⇒ **原样返回**（不旋转）。
     * 错误行为：把它当成 `at = 0` 强转 ⇒ 用 `none` 组的顺序去动临期组。
     */
    const pool = [
      acc('临期A', { imminent: 100 }),
      acc('临期B', { imminent: 100 }),
      acc('空号'),
    ]
    const ranked = rankBuddyAccountsByBalance(pool, OPTS)
    expect(ranked.map((x) => x.id)).toEqual(['临期A', '临期B', '空号'])
    const rotated = rotateWithinTopTier(ranked, OPTS, '空号')
    expect(
      rotated.map((x) => x.id),
      '★★ 游标在别的档里 ⇒ 临期组**原样不动**（不能拿 none 组的位置去转它）',
    ).toEqual(['临期A', '临期B', '空号'])
  })
})

describe('★★★ 开关关闭 = 现状（不轮转）', () => {
  it('★★★ 关掉开关 ⇒ 恒选同一个（与加这个功能之前逐字节相同）', () => {
    const pool = [acc('A', { imminent: 100 }), acc('B', { imminent: 100 }), acc('C', { imminent: 100 })]
    const seq = simulate(pool, 4, { sameTierRoundRobin: false })
    expect(new Set(seq).size, '★★ 不开开关就不该轮转').toBe(1)
  })
})
