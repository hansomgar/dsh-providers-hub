/**
 * ★★★ **`longTerm` 拆桶的行为守卫**（2026-11-29 八档）
 *
 * ## 为什么单独建（变异实测的教训）
 *
 * 我前面三个八档 spec 都**只用「已分桶的入参」**（`{longTermBalance, permanentBalance}`），
 * 于是变异「把 `≥ windowMs` 那行改回 `permanent += remaining`」（= **撤销拆桶**）
 * 时 **0 failed（无牙）** —— 因为没有一个用例真正喂**原始包**给
 * `splitBuddyCreditsByExpiry`。
 *
 * ⇒ 这是 #179 那次的同型：**测了消费端，没测生产端**。
 *
 * ## 本文件钉的三件事
 *
 * | # | 判据 |
 * |---|---|
 * | 1 | `≥ windowMs` **且有日期** ⇒ 进 `longTerm`（**不是** `permanent`）|
 * | 2 | **无 `deductionEndTime`** ⇒ 进 `permanent`（用户定案：「无到期日期算永久」）|
 * | 3 | 两者**互斥且守恒**（`longTerm + permanent` = 改动前的 `permanent`）|
 */
import { describe, expect, it } from 'vitest'

import { splitBuddyCreditsByExpiry } from '../../src/buddy-balance-rank.js'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 1, 0, 0, 0)
/** 短期窗口 15 天、临期窗口 5 天（与默认值一致，便于按「距今天数」构造）。 */
const WINDOW = 15 * DAY
const IMMINENT = 5 * DAY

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
    /** ⚠️ `null` = **无到期日期**（用户定案「算永久」）。 */
    ...(daysFromNow === null ? {} : { deductionEndTime: NOW + daysFromNow * DAY }),
  }
}

function split(packages: unknown[]) {
  return splitBuddyCreditsByExpiry(
    { total: 0, packages, expiredTotal: 0 } as never,
    NOW,
    WINDOW,
    IMMINENT,
  )
}

describe('★★★ `longTerm` 拆桶（本文件钉的是**生产端**，不是消费端）', () => {
  it('★★★ 30 天到期（≥ 窗口、有日期）⇒ 进 `longTerm`，**不进** `permanent`', () => {
    /**
     * ⚠️⚠️ **这条就是 M3 变异的靶子**：把 `else longTerm += …` 改回
     * `else permanent += …`（撤销拆桶）⇒ 本用例必红。
     *
     * 用户原话：「无到期日期的积分算永久的」——
     * 反过来说，**有日期且超出窗口**的不该算永久，而要算长期。
     */
    const s = split([pkg(1000, 30)])
    console.log('  [30 天] ' + JSON.stringify(s))
    expect(s?.longTerm, '★★★ ≥ 窗口且有日期 ⇒ longTerm').toBe(1000)
    expect(s?.permanent, '★★★ 不能同时进 permanent').toBe(0)
  })

  it('★★★ 无到期日期 ⇒ 进 `permanent`（用户定案）', () => {
    const s = split([pkg(1000, null)])
    console.log('  [无日期] ' + JSON.stringify(s))
    expect(s?.permanent, '★★★ 无日期 ⇒ permanent').toBe(1000)
    /** ⚠️ 反向：不能因为「没日期」就当成长期。 */
    expect(s?.longTerm ?? 0, '★★★ 无日期不该进 longTerm').toBe(0)
  })

  it('★★★ 两者并存时各归各的桶', () => {
    const s = split([pkg(300, 30), pkg(700, null)])
    console.log('  [30天 300 + 无日期 700] ' + JSON.stringify(s))
    expect(s?.longTerm).toBe(300)
    expect(s?.permanent).toBe(700)
  })

  it('★★★ 守恒：`longTerm + permanent` = 拆桶前的 `permanent` 总量', () => {
    /**
     * 拆桶是**纯切分**，不该丢掉或重复计入任何积分。
     */
    const s = split([pkg(100, 2), pkg(200, 10), pkg(300, 30), pkg(700, null)])
    console.log('  [混合] ' + JSON.stringify(s))
    /** 2 天 ⇒ 临期；10 天 ⇒ 短期；30 天 ⇒ 长期；无日期 ⇒ 永久。 */
    expect(s?.imminent, '★ 2 天进临期').toBe(100)
    expect(s?.expiring, '★ 短期母量含临期 ⇒ 100+200').toBe(300)
    expect(s?.longTerm, '★★ 30 天进长期').toBe(300)
    expect(s?.permanent, '★★ 无日期进永久').toBe(700)
  })

  it('★★ 窗口内的仍归 expiring（拆桶不影响前两档）', () => {
    const s = split([pkg(500, 10)])
    expect(s?.expiring, '★ 10 天（< 15）⇒ expiring').toBe(500)
    expect(s?.longTerm ?? 0, '★ 不该进 longTerm').toBe(0)
    expect(s?.permanent, '★ 不该进 permanent').toBe(0)
  })

  it('★★ 恰好 15 天（边界）⇒ 长期（`<` 才是窗口内）', () => {
    /**
     * ⚠️ 边界方向与既有实现一致：`left < windowMs` 才算窗口内。
     * ⇒ 正好 15 天 = **不在**窗口内 ⇒ 长期。
     */
    const s = split([pkg(100, 15)])
    console.log('  [恰好 15 天] ' + JSON.stringify(s))
    expect(s?.longTerm, '★★ 恰好窗口边界 ⇒ 长期（与既有 `<` 判据一致）').toBe(100)
  })
})

describe('★★★ 零回归：没有长期积分时行为与拆桶前相同', () => {
  it('★★ 只有临期/短期/无日期永久 ⇒ `longTerm` 恒缺席', () => {
    const s = split([pkg(100, 2), pkg(200, 10), pkg(700, null)])
    console.log('  [无长期] ' + JSON.stringify(s))
    expect(s?.longTerm ?? 0, '★★ 没有 ≥窗口且有日期的包 ⇒ longTerm 不出现').toBe(0)
    expect(s?.permanent).toBe(700)
  })
})
