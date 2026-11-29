/**
 * ★★★ **`officeace` 的 `longTerm` 拆桶守卫**（2026-11-29）
 *
 * ## 为什么需要单独一条（变异实测的教训）
 *
 * `splitOfficeAceCreditsByExpiry`（`src/officeace-lock.ts`）是本仓**第二个**
 * split 实现 —— 与 `splitBuddyCreditsByExpiry` 逐格同构、只差数据形状
 * （`creditGroups[].expiresAt` 是 ISO 字符串，`expired` 布尔与 `active` **语义相反**）。
 *
 * 我给 buddy 那份写了 7 条拆桶守卫，但 officeace 那份**一条都没写** ⇒
 * 变异「把 `longTerm += remaining` 改回 `permanent += remaining`」时
 * **0 failed（无牙）**。
 *
 * ⚠️ 这正是本仓记过多次的「同一语义两处实现」风险：一处有守卫、另一处没有，
 * 改动时只看到一处就会漏掉第二处。
 *
 * ## 本文件钉的判据
 *
 * | # | 判据 |
 * |---|---|
 * | 1 | `≥ windowMs` **且有 `expiresAt`** ⇒ 进 `longTerm`（**不是** `permanent`）|
 * | 2 | **无 `expiresAt`** ⇒ 进 `permanent`（用户定案「无日期算永久」）|
 * | 3 | 与 buddy 那份**同输入同输出**（跨实现对拍）|
 */
import { describe, expect, it } from 'vitest'

import { splitBuddyCreditsByExpiry } from '../../src/buddy-balance-rank.js'
import { splitOfficeAceCreditsByExpiry } from '../../src/officeace-lock.js'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 1, 0, 0, 0)
const WINDOW = 15 * DAY
const IMMINENT = 5 * DAY

/** officeace 的分组形状（`expiresAt` 是 **ISO 字符串**）。 */
function group(remaining: number, daysFromNow: number | null) {
  return {
    remaining,
    ...(daysFromNow === null
      ? {}
      : { expiresAt: new Date(NOW + daysFromNow * DAY).toISOString() }),
  }
}

function splitOa(groups: unknown[]) {
  return splitOfficeAceCreditsByExpiry({ creditGroups: groups } as never, NOW, WINDOW, IMMINENT)
}

/** buddy 的包形状（`deductionEndTime` 是**数值**）。 */
function pkg(remaining: number, daysFromNow: number | null) {
  return {
    name: 'P',
    unit: 'credit',
    remaining,
    total: remaining,
    used: 0,
    active: true,
    cycleStartTime: '',
    cycleEndTime: '',
    expiredTime: '',
    ...(daysFromNow === null ? {} : { deductionEndTime: NOW + daysFromNow * DAY }),
  }
}

function splitBuddy(packages: unknown[]) {
  return splitBuddyCreditsByExpiry({ total: 0, packages, expiredTotal: 0 } as never, NOW, WINDOW, IMMINENT)
}

describe('★★★ officeace 的 `longTerm` 拆桶（第二个 split 实现）', () => {
  it('★★★ 30 天到期（≥ 窗口、有 expiresAt）⇒ 进 `longTerm`，**不进** `permanent`', () => {
    /**
     * ⚠️⚠️ **这条就是 M5 变异的靶子**：把 `longTerm += remaining` 改回
     * `permanent += remaining` ⇒ 本用例必红。
     */
    const s = splitOa([group(1000, 30)])
    console.log('  [officeace 30天] ' + JSON.stringify(s))
    expect(s?.longTerm, '★★★ ≥ 窗口且有日期 ⇒ longTerm').toBe(1000)
    expect(s?.permanent, '★★★ 不能同时进 permanent').toBe(0)
  })

  it('★★★ 无 expiresAt ⇒ 进 `permanent`（用户定案）', () => {
    const s = splitOa([group(1000, null)])
    console.log('  [officeace 无日期] ' + JSON.stringify(s))
    expect(s?.permanent, '★★★ 无日期 ⇒ permanent').toBe(1000)
    expect(s?.longTerm ?? 0, '★★★ 无日期不该进 longTerm').toBe(0)
  })

  it('★★★ 混合：各归各的桶', () => {
    const s = splitOa([group(100, 2), group(200, 10), group(300, 30), group(700, null)])
    console.log('  [officeace 混合] ' + JSON.stringify(s))
    expect(s?.imminent, '★ 2 天 ⇒ 临期').toBe(100)
    expect(s?.expiring, '★ 母量含临期 ⇒ 100+200').toBe(300)
    expect(s?.longTerm, '★★ 30 天 ⇒ 长期').toBe(300)
    expect(s?.permanent, '★★ 无日期 ⇒ 永久').toBe(700)
  })
})

describe('★★★ 两个 split 实现必须逐格同判（跨实现对拍）', () => {
  /**
   * ⚠️ **本仓的「同一语义两处实现」防线**：`splitBuddyCreditsByExpiry` 与
   * `splitOfficeAceCreditsByExpiry` 的数据形状不同，但**分桶规则必须完全一致**
   *（`officeace-lock.ts` 的头注释逐字承诺了这点）。
   *
   * ⇒ 用同一份「距今天数 + 余量」表喂两个实现，比 `longTerm / permanent / expiring / imminent`。
   */
  const CASES: Array<[string, number, number | null]> = [
    ['2 天', 100, 2],
    ['10 天', 200, 10],
    ['恰好 15 天', 300, 15],
    ['30 天', 400, 30],
    ['3008 天', 500, 3008],
    ['无日期', 700, null],
  ]

  for (const [name, remaining, days] of CASES) {
    it(`★★★ ${name}：两个实现的每个桶都相等`, () => {
      const a = splitBuddy([pkg(remaining, days)])
      const b = splitOa([group(remaining, days)])
      console.log(`  [${name}] buddy=${JSON.stringify(a)} officeace=${JSON.stringify(b)}`)
      /** ⚠️ 逐个桶比，不用 `toEqual`（两者都有「>0 才出现」的约定，键集合应相同）。 */
      expect(b?.expiring, `★★ ${name} 的 expiring 必须相等`).toBe(a?.expiring)
      expect(b?.imminent ?? 0, `★★ ${name} 的 imminent 必须相等`).toBe(a?.imminent ?? 0)
      expect(b?.permanent, `★★ ${name} 的 permanent 必须相等`).toBe(a?.permanent)
      expect(b?.longTerm ?? 0, `★★★ ${name} 的 longTerm 必须相等（第二个实现漏改就在这里）`)
        .toBe(a?.longTerm ?? 0)
    })
  }
})
