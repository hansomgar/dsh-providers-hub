/**
 * 守卫：**不可用账号按原因分组**（2026-12-01 用户新需求）。
 *
 * ## 用户要求
 *
 * > 「我觉得帐号不可用也要区分原因的」
 *
 * 并确认：
 * - 顺序：**限流 → 无短临积分 → 账号受限**
 * - 限流组内：**按解禁时刻升序**
 * - UI：**不加标题**，只靠后缀文案区分
 *
 * ## 为什么是这个顺序
 *
 * | 组 | 原因 | 用户要做什么 |
 * |---|---|---|
 * | 1 | `rate-limited` | 什么都不用做，等到点自动恢复 |
 * | 2 | `no-expiring` | 解除锁定 / 充值 |
 * | 3 | `policy-blocked` | 重新登录 / 人工申诉（成本最高）|
 *
 * ⇒ 按「用户要付出多少」升序。
 */
import { describe, expect, it } from 'vitest'
import { orderCreditRows } from '../../plugin-src/client/badge-model.js'

const NOW = Date.UTC(2026, 11, 1, 7, 0, 0)
const DAY = 86_400_000
const HOUR = 3_600_000

/** 造一行（`days` 天后到期）。 */
function row(id: string, days = 30) {
  return {
    accountId: id,
    nickname: id,
    balance: {
      packages: [{
        name: 'pkg', unit: '积分', remaining: 1000, total: 1000, used: 0, active: true,
        cycleStartTime: '', cycleEndTime: '', expiredTime: '',
        deductionEndTime: NOW + days * DAY,
      }],
    },
  }
}

const base = { windowDays: 2, imminentDays: 1, now: NOW, expanded: true }

/** 便捷：跑一次并返回 id 顺序。 */
function order(rows: unknown[], opts: Record<string, unknown>) {
  const { shown } = orderCreditRows(rows as never, { ...base, ...opts })
  return (shown as Array<{ accountId: string }>).map((r) => r.accountId)
}

describe('★ 不可用账号按原因分组（用户定案顺序）', () => {
  it('★★★ 三组顺序必须是：限流 → 无短临 → 账号受限', () => {
    const rows = [
      row('usable'),
      row('blocked', 1),   // 档位最高，但属于第 3 组
      row('noexp', 1),     // 第 2 组
      row('limited', 1),   // 第 1 组
    ]
    const unavailableReasons = new Map([
      ['blocked', 'policy-blocked'],
      ['noexp', 'no-expiring'],
      ['limited', 'rate-limited'],
    ])
    const ids = order(rows, {
      unavailableIds: new Set(unavailableReasons.keys()),
      unavailableReasons,
    })
    expect(ids, '★★★ 可用 → 限流 → 无短临 → 受限').toEqual(['usable', 'limited', 'noexp', 'blocked'])
  })

  it('★★★ 限流组内按解禁时刻升序（快解禁的在前）', () => {
    const rows = [row('usable'), row('r3'), row('r1'), row('r2')]
    const unavailableReasons = new Map([
      ['r1', 'rate-limited'], ['r2', 'rate-limited'], ['r3', 'rate-limited'],
    ])
    const untils: Record<string, number> = {
      r1: NOW + 5 * HOUR,    // 最快
      r2: NOW + 10 * HOUR,
      r3: NOW + 20 * HOUR,   // 最慢
    }
    const ids = order(rows, {
      unavailableIds: new Set(unavailableReasons.keys()),
      unavailableReasons,
      rateLimitUntilOf: (id: string) => untils[id],
    })
    expect(ids, '★★★ 解禁时刻升序').toEqual(['usable', 'r1', 'r2', 'r3'])
  })

  it('★★ 限流组内读不到解禁时刻 ⇒ 垫底（不抢到前面）', () => {
    const rows = [row('usable'), row('noTime'), row('hasTime')]
    const unavailableReasons = new Map([
      ['noTime', 'rate-limited'], ['hasTime', 'rate-limited'],
    ])
    const ids = order(rows, {
      unavailableIds: new Set(unavailableReasons.keys()),
      unavailableReasons,
      rateLimitUntilOf: (id: string) => (id === 'hasTime' ? NOW + HOUR : undefined),
    })
    expect(ids, '★★ 有时刻的在前，无时刻的垫底').toEqual(['usable', 'hasTime', 'noTime'])
  })

  it('★★ 组内仍按积分档位排（不破坏既有档位序）', () => {
    const rows = [
      row('usable'),
      row('b2', 30),   // 档位低
      row('b1', 1),    // 档位高（临期 1 天）
    ]
    const unavailableReasons = new Map([['b1', 'policy-blocked'], ['b2', 'policy-blocked']])
    const ids = order(rows, {
      unavailableIds: new Set(unavailableReasons.keys()),
      unavailableReasons,
    })
    expect(ids, '★★ 同组内档位高的在前').toEqual(['usable', 'b1', 'b2'])
  })

  it('★★★ 只给 unavailableIds、不给 reasons ⇒ 全部归入第 3 组（等价旧行为）', () => {
    const rows = [row('usable'), row('x', 1), row('y', 30)]
    const ids = order(rows, { unavailableIds: new Set(['x', 'y']) })
    /** 都在同一组 ⇒ 按档位（x 临期 1 天在前）。 */
    expect(ids, '★★ 无原因信息时退化成一个不可用段').toEqual(['usable', 'x', 'y'])
  })

  it('★★★ 有轮换起点时，分组仍然生效', () => {
    const rows = [
      row('p2', 1),
      row('p4', 1),
      row('blocked', 1),
      row('limited', 1),
      row('noexp', 1),
      row('p1', 30),
    ]
    const unavailableReasons = new Map([
      ['blocked', 'policy-blocked'],
      ['limited', 'rate-limited'],
      ['noexp', 'no-expiring'],
    ])
    const ids = order(rows, {
      rotationStartId: 'p2',
      unavailableIds: new Set(unavailableReasons.keys()),
      unavailableReasons,
      rateLimitUntilOf: () => NOW + HOUR,
    })
    /** 起点仍是可用段首位；不可用段严格按 限流 → 无短临 → 受限。 */
    expect(ids[0], '★★ 起点在可用段首位').toBe('p2')
    expect(ids.slice(-3), '★★★ 三组顺序').toEqual(['limited', 'noexp', 'blocked'])
  })

  it('★★ 全部不可用 ⇒ 仍按三组顺序，不崩', () => {
    const rows = [row('a', 1), row('b', 1), row('c', 1)]
    const unavailableReasons = new Map([
      ['a', 'policy-blocked'], ['b', 'rate-limited'], ['c', 'no-expiring'],
    ])
    const ids = order(rows, {
      unavailableIds: new Set(unavailableReasons.keys()),
      unavailableReasons,
      rateLimitUntilOf: () => NOW + HOUR,
    })
    expect(ids).toEqual(['b', 'c', 'a'])
  })
})
