/**
 * 守卫：**不可用账号（账号受限 / 本模型限流）必须排末尾**。
 *
 * ## 用户报障（2026-12-01）
 *
 * > 「积分窗口列表排序还是有问题呀，像图中帐号受限就是帐号不可用状态，
 * >   肯定是排在末尾呀，怎么还会先根据积分档次排在前面」
 *
 * 截图证据：`位次 23 · cupergar（账号受限）` 等 5 个账号夹在**位次 22 与 27 之间**，
 * 因为它们积分档位高（`总 1000 · 长 910 · 短 30 · 临 60`）。
 *
 * ## 根因：弹窗与后端选号口径分叉
 *
 * | 侧 | 对「账号受限 / 本模型限流」|
 * |---|---|
 * | 后端 `AccountPool.candidateAccounts` | **直接过滤掉**（`isPolicyBlockedAccount` + `modelRateLimits` 两道闸）⇒ 不参与档位排序 |
 * | 弹窗 `orderCreditRows`（改前）| 只按 `backendOrderTier` 排 ⇒ 受限账号按积分**插队到前面** |
 *
 * ⇒ 用户看到第 N 个 ≠ 后端实际会选的第 N 个，且「不可用」被渲染成「低档」。
 */
import { describe, expect, it } from 'vitest'
import { CREDIT_ORDER_TIER, orderCreditRows } from '../../plugin-src/client/badge-model.js'

const NOW = Date.UTC(2026, 11, 1, 6, 0, 0)
const DAY = 86_400_000

/** 造一行（带一个即将到期的包 = 高档位）。 */
function row(id: string, position: number, opts: { expiringInDays?: number } = {}) {
  const days = opts.expiringInDays ?? 3
  return {
    accountId: id,
    nickname: id,
    balance: {
      packages: [{
        name: 'pkg',
        unit: '积分',
        remaining: 1000,
        total: 1000,
        used: 0,
        active: true,
        cycleStartTime: '',
        cycleEndTime: '',
        expiredTime: '',
        deductionEndTime: NOW + days * DAY,
      }],
    },
  }
}

/** 基础选项（2 天窗口 + 1 天临期，与用户截图口径接近）。 */
const base = {
  windowDays: 2,
  imminentDays: 1,
  now: NOW,
  expanded: true,
}

describe('★ 不可用账号必须排末尾（2026-12-01 用户报障）', () => {
  it('★★★ 受限账号即使积分档位最高，也必须沉到末尾', () => {
    /**
     * 复刻截图形态：3 个高位次账号被标记受限，它们的积分档位
     * （临期 3 天）**高于**其它可用账号（临期 30 天）。
     */
    const rows = [
      row('blocked-23', 23, { expiringInDays: 1 }),   // 档位最高
      row('ok-22', 22, { expiringInDays: 30 }),       // 档位较低
      row('blocked-24', 24, { expiringInDays: 1 }),
      row('ok-27', 27, { expiringInDays: 30 }),
      row('blocked-25', 25, { expiringInDays: 1 }),
    ]

    const { shown } = orderCreditRows(rows, {
      ...base,
      unavailableIds: new Set(['blocked-23', 'blocked-24', 'blocked-25']),
    })

    const ids = shown.map((r: { accountId: string }) => r.accountId)
    /** 前两个必须是可用账号（按档位/位次），后三个是受限账号。 */
    expect(ids.slice(0, 2), '★★★ 可用账号必须排在受限账号之前').toEqual(['ok-22', 'ok-27'])
    expect(ids.slice(2).sort(), '受限账号沉底').toEqual(['blocked-23', 'blocked-24', 'blocked-25'])
  })

  it('★★★ 严格手动顺序模式下同样沉底（两种模式行为一致）', () => {
    const rows = [
      row('blocked-1', 1, { expiringInDays: 1 }),
      row('ok-2', 2, { expiringInDays: 30 }),
    ]
    const { shown } = orderCreditRows(rows, {
      ...base,
      strictManualOrder: true,
      unavailableIds: new Set(['blocked-1']),
    })
    const ids = shown.map((r: { accountId: string }) => r.accountId)
    expect(ids, '★★ 手动序下也不得让受限账号排首位').toEqual(['ok-2', 'blocked-1'])
  })

  it('★★ 不传 unavailableIds ⇒ 行为与改前**逐字节相同**（零回归）', () => {
    const rows = [
      row('a', 1, { expiringInDays: 30 }),
      row('b', 2, { expiringInDays: 1 }),
    ]
    const { shown } = orderCreditRows(rows, { ...base })
    const ids = shown.map((r: { accountId: string }) => r.accountId)
    /** 档位序：临期更近的 b 在前。 */
    expect(ids, '无标记时仍按档位序').toEqual(['b', 'a'])
  })

  it('★★ 空集合等价于不传', () => {
    const rows = [row('a', 1, { expiringInDays: 30 }), row('b', 2, { expiringInDays: 1 })]
    const withEmpty = orderCreditRows(rows, { ...base, unavailableIds: new Set() })
    const without = orderCreditRows(rows, { ...base })
    expect(withEmpty.shown.map((r: { accountId: string }) => r.accountId))
      .toEqual(without.shown.map((r: { accountId: string }) => r.accountId))
  })

  it('★ 数组形态也能接受（便于从 RPC 直接传）', () => {
    const rows = [row('blocked', 1, { expiringInDays: 1 }), row('ok', 2, { expiringInDays: 30 })]
    const { shown } = orderCreditRows(rows, { ...base, unavailableIds: ['blocked'] })
    expect(shown.map((r: { accountId: string }) => r.accountId)).toEqual(['ok', 'blocked'])
  })

  it('★★ 全部不可用 ⇒ 保持内部相对顺序（不崩、不乱）', () => {
    const rows = [
      row('b1', 1, { expiringInDays: 1 }),
      row('b2', 2, { expiringInDays: 1 }),
      row('b3', 3, { expiringInDays: 1 }),
    ]
    const { shown } = orderCreditRows(rows, {
      ...base,
      unavailableIds: new Set(['b1', 'b2', 'b3']),
    })
    /** 档位相同 ⇒ 按位次（index）稳定排序。 */
    expect(shown.map((r: { accountId: string }) => r.accountId)).toEqual(['b1', 'b2', 'b3'])
  })
})

describe('★ 判据同源：CREDIT_ORDER_TIER 未被本改动污染', () => {
  it('★★ 档位枚举值不变（沉底靠独立维度，不是把受限账号塞进 none 档）', () => {
    /**
     * ⚠️ 这条是**设计约束**守卫：正确做法是加一个**独立**的 `unusable` 维度，
     *   而不是把受限账号的档位改成 `none` —— 后者会与「积分真的用完」
     *   （也是 `none`）混淆，且 `strict` 模式下 `backendOrderTierIsUsable`
     *   会二次误判。
     */
    expect(CREDIT_ORDER_TIER).toEqual({ imminent: 0, expiring: 1, permanent: 2, none: 3 })
  })
})
