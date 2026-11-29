/**
 * ★★★ **八档外围层的守卫**（2026-11-29 审核后补）
 *
 * ## 为什么需要这个文件
 *
 * 审核子代理做了 6 个**改变运行时行为**的变异，全部「无牙」（全量测试仍绿）：
 *
 * | 变异 | 行为变化 | 修前 |
 * |---|---|---|
 * | 删 `sumAvailableCredits` 的长期二档累加 | `50 → 0` | 全绿 |
 * | 删 `computeCoverage` 的长期档计数 | 面板「覆盖 N」恒 0 | 全绿 |
 * | `longTermFloor` 不进 `isWindowDirty` | 保存按钮不亮 ⇒ 改不掉 | 全绿 |
 * | `account-pool` 的 `keep('longTermFloor')` 删掉 | 写不进 | 全绿 |
 * | 清子代理时丢 `longTermFloor` | 被静默抹掉 | 全绿 |
 * | `select()` 锁门退回扁平 | 长期二档被拒 | 全绿 |
 *
 * ⇒ 我的 6 个 `eight-tier-*.spec.ts` 只守住**核心判定函数**
 *（`buddyTierRank` / split / 排序），三层外围一个都没守。
 * 这正是本仓反复记的形态：**核心有守卫 ≠ 整条链路有守卫**。
 *
 * ## 本文件守外围三层
 */
import { describe, expect, it } from 'vitest'

import {
  backendTierRank,
  backendTierRankIsUsable,
  computeCoverage,
  isWindowDirty,
  sumAvailableCredits,
} from './_eight-tier-helpers.js'

const DAY = 86_400_000
/** ⚠️ 用 `Date.now()` 而不是写死日期 —— 写死会腐化（`credit-floor-d5` 的教训）。 */
const NOW = Date.now()

function pkgs(imm: number, long: number) {
  return [
    ...(imm > 0
      ? [{
        name: 'B', unit: 'credit', remaining: imm, total: imm, used: 0, active: true,
        cycleStartTime: '', cycleEndTime: '', expiredTime: '',
        deductionEndTime: NOW + 2 * DAY,
      }]
      : []),
    ...(long > 0
      ? [{
        name: 'P', unit: 'credit', remaining: long, total: long, used: 0, active: true,
        cycleStartTime: '', cycleEndTime: '', expiredTime: '',
        deductionEndTime: NOW + 400 * DAY,
      }]
      : []),
  ]
}

function row(id: string, imm: number, long: number) {
  /**
   * ⚠️ **`packages` 在账号条目顶层，不在 `balance` 下**（`computeCoverage` 读的
   * 是 `account?.packages`，见 `credit-window-ui.js` 的 `const packages = account?.packages`）。
   *
   * `sumAvailableCredits` 走的是 `account.balance.packages`（另一条腿）。
   * ⇒ 一个条目**同时**带两处，才能被两个函数都读到 —— 这是本仓两套形状的历史遗留，
   *   不是本次改动引入的。
   */
  return {
    id,
    accountId: id,
    packages: pkgs(imm, long),
    balance: { total: imm + long, packages: pkgs(imm, long), expiredTotal: 0 },
  }
}

describe('★★★ 外围层 1：`sumAvailableCredits` 必须与选号层同源', () => {
  it('★★★ 临期二档（临期 5 / 阈值 20）在锁定态**仍算可用**', () => {
    /**
     * ⚠️⚠️ **审核抓到的判断标准自相矛盾**：
     * `sumAvailableCredits` 原先用扁平 `backendOrderTier` 判可用性
     *（把临期二档判成 `none` ⇒ 不计入），而选号层的锁门用元组
     *（判成 `[0,1]` ⇒ 会真烧那 5 点）。
     *
     * ⇒ 徽标写「可用 0」，请求却真的发出去了 —— 正是 D5 要消灭的「数字骗人」。
     */
    const accounts = [row('a', 5, 800)]
    const on = sumAvailableCredits(accounts, {
      locked: true, windowDays: 15, imminentDays: 5, imminentFloor: 20,
    })
    console.log('  [临期5+长期800, 阈值20, 锁定] 可用积分 = ' + String(on))
    expect(
      on,
      '★★★ 临期二档在锁定态能烧 ⇒ 必须计入可用积分（修前是 0）',
    ).toBe(5)
  })

  it('★★ 反向对照：无阈值时同样算 5（零回归）', () => {
    const accounts = [row('a', 5, 800)]
    const off = sumAvailableCredits(accounts, { locked: true, windowDays: 15, imminentDays: 5 })
    expect(off, '★ 零回归：不配阈值仍是 5').toBe(5)
  })

  it('★★★ 长期二档（长期 50 / 阈值 100）在锁定态**仍算可用**', () => {
    const accounts = [row('a', 0, 50)]
    const on = sumAvailableCredits(accounts, {
      locked: true, windowDays: 15, imminentDays: 5, longTermFloor: 100,
    })
    console.log('  [长期50, 阈值100, 锁定] 可用积分 = ' + String(on))
    expect(on, '★★★ 长期二档锁定后仍可用 ⇒ 必须计入').toBe(50)
  })

  it('★★★ 长期一档（长期 500 / 阈值 100）在锁定态**不计入**', () => {
    const accounts = [row('a', 0, 500)]
    const on = sumAvailableCredits(accounts, {
      locked: true, windowDays: 15, imminentDays: 5, longTermFloor: 100,
    })
    expect(on, '★★ 长期一档会被锁住 ⇒ 不计入').toBe(0)
  })
})

describe('★★★ 外围层 2：`computeCoverage` 的长期档计数', () => {
  it('★★★ 长期一档必须计入 `longTermAccounts`（面板「覆盖 N」靠它）', () => {
    /**
     * ⚠️ **删掉这个累加 ⇒ 面板「覆盖 N 个账号」恒为 0，全量测试不红**（审核实测）。
     */
    const cov = computeCoverage([row('a', 0, 500)], 15, 5, NOW, 0, 0, 100)
    console.log('  [长期500, 阈值100] longTermAccounts=' + cov.longTermAccounts)
    expect(cov.longTermAccounts, '★★★ > 阈值的长期号必须计入一档覆盖').toBe(1)
  })

  it('★★★ 长期二档必须计入 `longTermLowAccounts`', () => {
    const cov = computeCoverage([row('a', 0, 50)], 15, 5, NOW, 0, 0, 100)
    expect(cov.longTermLowAccounts, '★★★ ≤ 阈值的长期号必须计入二档覆盖').toBe(1)
  })

  it('★★ 零回归：不配阈值时 `longTermLowAccounts` 为 0', () => {
    const cov = computeCoverage([row('a', 0, 500)], 15, 5, NOW)
    expect(cov.longTermLowAccounts, '★ 阈值 0 ⇒ 不存在「二档」').toBe(0)
  })
})

describe('★★★ 外围层 3：`isWindowDirty` 必须认 `longTermFloor`', () => {
  it('★★★ 只改长期阈值 ⇒ 必须判「有改动」（否则保存按钮不亮）', () => {
    /**
     * ⚠️ 漏了这条 ⇒ 用户改了长期阈值，保存按钮**恒灰** ⇒ **阈值静默改不掉**。
     * 这是本仓 2026-11-27 为另两个阈值踩过的同型缺陷。
     */
    const saved = { windowDays: 15, imminentDays: 5, longTermFloor: 100 }
    const base = {
      saved, draftWindow: '15', draftImminent: '5', subDraft: null,
      draftImminentFloor: '', draftExpiringFloor: '',
    }
    const dirty = isWindowDirty({ ...base, draftLongTermFloor: '200' })
    console.log('  [长期阈值 100 → 200] dirty = ' + String(dirty))
    expect(dirty, '★★★ 改了长期阈值必须判 dirty（否则保存按钮不亮）').toBe(true)
  })

  it('★★ 反向对照：没改 ⇒ 不算 dirty', () => {
    const saved = { windowDays: 15, imminentDays: 5, longTermFloor: 100 }
    const base = {
      saved, draftWindow: '15', draftImminent: '5', subDraft: null,
      draftImminentFloor: '', draftExpiringFloor: '',
    }
    expect(isWindowDirty({ ...base, draftLongTermFloor: '100' }), '★ 同值不算脏').toBe(false)
  })

  it('★★ 零回归：`longTermFloor` 缺席时不影响另两个阈值的 dirty 判定', () => {
    const saved = { windowDays: 15, imminentDays: 5 }
    const base = {
      saved, draftWindow: '15', draftImminent: '5', subDraft: null,
      draftImminentFloor: '', draftExpiringFloor: '', draftLongTermFloor: '',
    }
    expect(isWindowDirty(base), '★ 全空不算脏').toBe(false)
    expect(isWindowDirty({ ...base, draftImminentFloor: '20' }), '★ 临期阈值改动仍能识别').toBe(true)
  })
})

describe('★★★ 外围层 4：元组判据的可用性与扁平一致性', () => {
  it('★★★ 长期二档在锁定态「可用」，但扁平档判「不可用」—— 这个差异是**刻意的**', () => {
    /**
     * ⚠️ 本用例把「为什么必须两套判据」钉在测试里：
     * - 扁平 `buddyBalanceTier` 用于**落盘快照 / S6 现算**（必须与 `tierNow` 同源）
     * - 元组 `buddyTierRank` 用于**排序 / 锁门 / 覆盖数**
     *
     * ⇒ 两者在「二档 + 锁定」上**必然不同**，谁误用都会出问题。
     */
    const split = { expiring: 0, imminent: 0, shortTerm: 0, longTerm: 50, permanent: 0 }
    const rank = backendTierRank(split, false, 0, 0, 100)
    console.log('  [长期50, 阈值100, 锁定] rank=' + JSON.stringify(rank) + ' usable=' + backendTierRankIsUsable(rank))
    expect(rank, '★★★ 长期二档 = [2,1]').toEqual([2, 1])
    expect(backendTierRankIsUsable(rank), '★★★ 长期二档锁定后仍可用').toBe(true)
  })
})
