import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { orderCreditRows, rotationOrderOptionsOf } from '../../plugin-src/client/badge-model.js'
import { rankBuddyAccountsByBalance, rotateFromPreferred, buddyTierRank } from '../../src/buddy-balance-rank.js'
import { splitCreditsByExpiry } from '../../plugin-src/client/credit-expiry.js'
import type { CreditPackage } from '../../src/credits.js'

/**
 * ★★★ **面板序 === 宿主选号序**（2026-12-02，用户报障后修）。
 *
 * ## 用户报障
 *
 * > 「这个积分弹窗的排序还是有问题，像图中，实际上在用的是位次15，
 * >   但是为什么位次15没有排到最前面」
 *
 * ## 真根因（真实 29 个 workbuddy 账号实测）
 *
 * `orderCreditRows` 的最终 tiebreak 是**输入数组下标** `a.index - b.index`，
 * 而宿主 `rankBuddyAccountsByBalance` 的 tiebreak 也是 `index` ——
 * **但两侧传入的数组顺序不同**：
 *
 * | | 输入数组 | 顺序来源 |
 * |---|---|---|
 * | 宿主 | `state.accounts` 过滤后的池序 | 稳定 |
 * | 面板 | `value.accounts` | 另一处构造，**与池序不一致** |
 *
 * ⇒ 同档账号的先后完全由输入顺序决定 ⇒ **面板第一行 ≠ 实际会用谁**。
 *
 * 实测：同一批 29 个账号换个输入顺序，第 1 名从 `ffa67af2` 变成 `98233544`。
 *
 * ## 修法
 *
 * tiebreak 改用**池位次**（`enabledAccountIds` 里的位置），两侧共用同一基准。
 */

const DAY = 86_400_000
const NOW = new Date(2026, 12, 2, 15, 0, 0).getTime()

const pkg = (over: Partial<CreditPackage> = {}): CreditPackage => ({
  name: 'Bonus Pack',
  unit: 'credit',
  remaining: 100,
  total: 100,
  active: true,
  deductionEndTime: NOW + 10 * DAY,
  ...over,
} as CreditPackage)

const row = (accountId: string, packages: CreditPackage[]) => ({
  accountId,
  balance: { total: 0, packages, expiredTotal: 0 },
})

const BASE = {
  limit: 100,
  expanded: true,
  strictManualOrder: false,
  allowPermanent: true,
  windowDays: 3,
  imminentDays: 2,
  now: NOW,
  imminentFloor: 0,
  expiringFloor: 0,
  longTermFloor: 0,
}

describe('★★★ 面板序必须与宿主选号序一致（同档时）', () => {
  /**
   * 复现用户现场：**全部账号同档**（都是「只有长期」`[2,0]`），
   * 此时档位排序完全不起作用，先后 100% 由 tiebreak 决定。
   */
  const sameTier = (id: string) => row(id, [pkg({ deductionEndTime: NOW + 30 * DAY })])

  it('★★★ 输入顺序打乱后，结果必须完全相同', () => {
    const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']
    const forward = ids.map(sameTier)
    const backward = [...ids].reverse().map(sameTier)

    const r1 = orderCreditRows(forward, { ...BASE, enabledAccountIds: ids })
    const r2 = orderCreditRows(backward, { ...BASE, enabledAccountIds: ids })

    expect(
      r2.shown.map((r) => r.accountId),
      '★ 换输入顺序后顺序必须不变（修复前这里会反转）',
    ).toEqual(r1.shown.map((r) => r.accountId))
  })

  it('★★★ 同档时按「池位次」排，不是按输入下标', () => {
    /** 池序：p1 p2 p3；但输入顺序故意打乱成 p3 p1 p2 */
    const ids = ['p1', 'p2', 'p3']
    const scrambled = [sameTier('p3'), sameTier('p1'), sameTier('p2')]
    const res = orderCreditRows(scrambled, { ...BASE, enabledAccountIds: ids })
    expect(
      res.shown.map((r) => r.accountId),
      '★ 必须按池位次 p1 p2 p3 排，而不是输入顺序 p3 p1 p2',
    ).toEqual(['p1', 'p2', 'p3'])
  })

  /**
   * ★★★ **与宿主逐格对拍**：同一份池序，两侧必须给出完全相同的顺序。
   *
   * 这是本仓红线的直接检验（「面板序 = 真实选号序」）。
   */
  it('★★★ 与 rankBuddyAccountsByBalance 逐格一致（混合档位）', () => {
    const ids = ['q1', 'q2', 'q3', 'q4', 'q5']
    /** 故意混合：临期 / 长期 / 同档多个 */
    const packagesOf: Record<string, CreditPackage[]> = {
      q1: [pkg({ deductionEndTime: NOW + 30 * DAY })],                    // 长期
      q2: [pkg({ deductionEndTime: NOW + 1 * DAY })],                     // 临期
      q3: [pkg({ deductionEndTime: NOW + 30 * DAY })],                    // 长期（与 q1 同档）
      q4: [pkg({ deductionEndTime: NOW + 1 * DAY })],                     // 临期（与 q2 同档）
      q5: [pkg({ deductionEndTime: NOW + 30 * DAY })],                    // 长期（与 q1/q3 同档）
    }
    const hostAccounts = ids.map((id) => {
      const packages = packagesOf[id]!
      const split = splitCreditsByExpiry(packages, BASE.windowDays, NOW, BASE.imminentDays)
      return {
        id,
        balance: { total: 0, packages, expiredTotal: 0 },
        expiringBalance: split?.expiring ?? 0,
        imminentBalance: split?.imminent ?? 0,
        permanentBalance: split?.permanent ?? 0,
        longTermBalance: split?.longTerm ?? 0,
      }
    })
    const hostRanked = rankBuddyAccountsByBalance(hostAccounts, {
      windowDays: BASE.windowDays, imminentDays: BASE.imminentDays, now: NOW,
    })

    /** 面板：故意用**打乱**的输入顺序，验证它仍与宿主一致 */
    const scrambledRows = [ids[2]!, ids[0]!, ids[4]!, ids[1]!, ids[3]!]
      .map((id) => row(id, packagesOf[id]!))
    const panelRes = orderCreditRows(scrambledRows, { ...BASE, enabledAccountIds: ids })

    expect(
      panelRes.shown.map((r) => r.accountId),
      '★★★ 面板序必须等于宿主选号序（即使输入顺序被打乱）',
    ).toEqual(hostRanked.map((a) => a.id))
  })

  it('★★ 查不到池位次的账号排在查到的之后（不插进中间）', () => {
    const ids = ['k1', 'k2']
    const rows = [
      row('ghost', [pkg({ deductionEndTime: NOW + 30 * DAY })]),
      row('k1', [pkg({ deductionEndTime: NOW + 30 * DAY })]),
      row('k2', [pkg({ deductionEndTime: NOW + 30 * DAY })]),
    ]
    const res = orderCreditRows(rows, { ...BASE, enabledAccountIds: ids })
    expect(
      res.shown.map((r) => r.accountId),
      '★ 不在池里的号（已删）必须沉底',
    ).toEqual(['k1', 'k2', 'ghost'])
  })

  it('★ 没有池序时退回输入顺序（不崩、不重排）', () => {
    const ids = ['m1', 'm2', 'm3']
    const rows = ids.map(sameTier)
    const res = orderCreditRows(rows, BASE)
    expect(res.shown.map((r) => r.accountId)).toEqual(ids)
  })
})

describe('★★★ rotationOrderOptionsOf：池序必须始终传入', () => {
  const rotationState = (selected: string | null, ids: string[]) => ({
    selected,
    accounts: ids.map((id) => ({ id })),
  })

  /**
   * ★★★ **不设起点时也必须给池序**（2026-12-02 修的第二个缺陷）。
   *
   * 原实现：`selected` 为空就 `return {}` ⇒ 没有池序 ⇒ tiebreak 退回输入下标
   * ⇒ 29 个同档账号时分叉。这正是用户报障的另一半原因。
   */
  it('★★★ 不设起点时仍给 enabledAccountIds（但不给 rotationStartId）', () => {
    const opts = rotationOrderOptionsOf(rotationState(null, ['x1', 'x2', 'x3']))
    expect(opts.enabledAccountIds, '★ 池序必须给').toEqual(['x1', 'x2', 'x3'])
    expect(
      'rotationStartId' in opts,
      '★ 没设起点时不得出现 rotationStartId 键（rotateRows 只在它非空时调用）',
    ).toBe(false)
  })

  it('★★★ 设了起点时两个都给', () => {
    const opts = rotationOrderOptionsOf({
      ...rotationState('x2', ['x1', 'x2', 'x3']),
      tierAtSelection: 'imminent',
    })
    expect(opts.rotationStartId).toBe('x2')
    expect(opts.enabledAccountIds).toEqual(['x1', 'x2', 'x3'])
    expect(opts.tierAtSelection).toBe('imminent')
  })

  it('★ 池为空时不产 enabledAccountIds（不传空数组冒充池序）', () => {
    const opts = rotationOrderOptionsOf({ selected: null, accounts: [] })
    expect('enabledAccountIds' in opts).toBe(false)
  })
})

describe('★ 源码级：tiebreak 不得再用输入下标', () => {
  const src = readFileSync(resolve(process.cwd(), 'plugin-src/client/badge-model.js'), 'utf8')

  /**
   * ⚠️ 这条防的是「有人把 tiebreak 改回 `a.index - b.index`」。
   * 行为级用例已经能抓（打乱顺序那条），但源码级更快定位。
   */
  it('★ 主 tiebreak 用 position，index 只作最后兜底', () => {
    expect(src, '必须有池位次 tiebreak').toContain('(a.position - b.position)')
    expect(src, '必须有 hasPoolPos 分组').toContain('a.hasPoolPos === b.hasPoolPos')
  })
})
