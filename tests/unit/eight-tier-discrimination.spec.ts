/**
 * ★★★ **八档 vs 四档的判别用例**（2026-11-29）
 *
 * ## 为什么单独建这个文件（变异实测的教训）
 *
 * 我在 `eight-tier-core.spec.ts` 里用 TRAE 那组数据做核心用例，
 * 但**把那组数据喂给四档判据也会得到同样顺序** —— 变异「排序退回单 tier 比较」
 * 时 **0 failed（无牙）**。
 *
 * ## 为什么 TRAE 那组区分不出来
 *
 * 阈值 20 下：
 *
 * | 号 | 临期 | 短期 | 八档 | 四档（`buddyBalanceTier`）|
 * |---|---|---|---|---|
 * | pos2 | 11.2 | 700 | 临期二档 `[0,1]` | `imminent>20` 假 ⇒ `shortTerm>0` 真 ⇒ **expiring(1)** |
 * | pos1 | 0 | 698.7 | 短期一档 `[1,0]` | expiring(1) |
 *
 * ⇒ **pos2 与 pos1 在四档里同档**，只能按位次（pos2 位次 2 < pos1 位次 1？不 —— ）
 *
 * ⚠️ 实际上那组数据里 pos2 的位次正好在 pos1 之前，两种判据给出**同一顺序**。
 *
 * ## 能区分的数据形状
 *
 * 让「临期二档」的号在**位次上靠后**、而「短期一档」的号**靠前**：
 *
 * | 传入序 | 号 | 临期 | 短期 | 八档 | 四档 |
 * |---|---|---|---|---|---|
 * | 0 | `short-only` | 0 | 700 | 短期一档 `[1,0]` | expiring(1) |
 * | 1 | `imminent-low` | 11.2 | 700 | 临期二档 `[0,1]` | expiring(1) |
 *
 * - **八档**：`[0,1] < [1,0]` ⇒ `imminent-low` **在前**
 * - **四档**：两者同为 `expiring(1)` ⇒ **按位次** ⇒ `short-only` 在前
 *
 * ⇒ 顺序**必然不同**，这条用例就能钉住「八档真的生效」。
 */
import { describe, expect, it } from 'vitest'

import { buddyBalanceTier, rankBuddyAccountsByBalance } from '../../src/buddy-balance-rank.js'

function bal(over: { imminent?: number; short?: number } = {}) {
  const imminent = over.imminent ?? 0
  const short = over.short ?? 0
  return {
    expiringBalance: imminent + short,
    imminentBalance: imminent,
    longTermBalance: 0,
    permanentBalance: 0,
  }
}

describe('★★★ 八档判别：临期二档必须**严格优先**于短期一档', () => {
  /**
   * ⚠️ 阈值 20：`imminent-low`（临期 11.2）落临期二档；`short-only`（无临期）落短期一档。
   *
   * **传入序刻意把短期一档放前面** —— 这样四档判据（同档按位次）与
   * 八档判据（临期二档优先）会给出**相反**的顺序。
   */
  const ACCOUNTS = [
    { id: 'short-only', ...bal({ short: 700 }) },
    { id: 'imminent-low', ...bal({ imminent: 11.2, short: 700 }) },
  ]
  const OPTIONS = { imminentFloor: 20, expiringFloor: 0, longTermFloor: 0 }

  it('★★★ 八档：`imminent-low` 在前（临期二档 [0,1] < 短期一档 [1,0]）', () => {
    const ranked = rankBuddyAccountsByBalance(ACCOUNTS, OPTIONS)
    const ids = ranked.map((a) => a.id)
    console.log('  [八档排序] ' + ids.join(' → '))
    expect(
      ids,
      '★★★ 临期二档必须排在短期一档之前 —— 这是用户明确要求（「临期二档要比短期档优先使用」）',
    ).toEqual(['imminent-low', 'short-only'])
  })

  it('★★★ 对照：**四档判据**下两者同档（`expiring`），只剩位次能区分', () => {
    /**
     * ⚠️ **这条证明上一条的判别力**：四档判据给不出「临期二档优先」，
     * 因为它把两者都算成 `expiring`。
     *
     * ⇒ 若将来有人把排序退回 `buddyBalanceTier` 的单值比较，上一条会红。
     */
    const t1 = buddyBalanceTier(bal({ short: 700 }), OPTIONS)
    const t2 = buddyBalanceTier(bal({ imminent: 11.2, short: 700 }), OPTIONS)
    console.log('  [四档] short-only=' + t1 + '  imminent-low=' + t2)
    expect(t1, '★ 四档判据里 short-only 是 expiring').toBe(1)
    expect(t2, '★★ 四档判据里 imminent-low **也是** expiring（无法区分）').toBe(1)
  })

  it('★★★ 反向对照：把临期阈值降到 5 ⇒ `imminent-low` 成一档，顺序不变但理由不同', () => {
    const ranked = rankBuddyAccountsByBalance(ACCOUNTS, { ...OPTIONS, imminentFloor: 5 })
    expect(ranked.map((a) => a.id), '★ 11.2 > 5 ⇒ 临期一档，仍在前').toEqual([
      'imminent-low', 'short-only',
    ])
  })

  it('★★★ 再对照：把阈值升到 15（11.2 ≤ 15）⇒ 仍是临期二档，仍在前', () => {
    /**
     * ⚠️ 这条守的是「二档 ≠ 降级到短期」：只要还有临期，它就比纯短期优先 ——
     * 这正是用户说的「临期二档要比短期档优先使用」。
     */
    const ranked = rankBuddyAccountsByBalance(ACCOUNTS, { ...OPTIONS, imminentFloor: 15 })
    expect(ranked.map((a) => a.id), '★★ 11.2 ≤ 15 仍在临期二档 ⇒ 优先于短期').toEqual([
      'imminent-low', 'short-only',
    ])
  })
})

describe('★★★ 八档判别：短期二档必须**严格优先**于长期档', () => {
  it('★★★ 短期二档（[1,1]）排在长期一档（[2,0]）之前', () => {
    /** 阈值：短期 30。`short-low` 短期 10 ≤ 30 ⇒ 短期二档；`long-only` 只有长期。 */
    const ACCOUNTS = [
      { id: 'long-only', expiringBalance: 0, imminentBalance: 0, longTermBalance: 500, permanentBalance: 0 },
      { id: 'short-low', expiringBalance: 10, imminentBalance: 0, longTermBalance: 0, permanentBalance: 0 },
    ]
    const ranked = rankBuddyAccountsByBalance(ACCOUNTS, {
      imminentFloor: 0, expiringFloor: 30, longTermFloor: 0,
    })
    console.log('  [短期二 vs 长期一] ' + ranked.map((a) => a.id).join(' → '))
    expect(
      ranked.map((a) => a.id),
      '★★ 短期二档仍比长期优先（它会作废，长期不会）',
    ).toEqual(['short-low', 'long-only'])
  })
})
