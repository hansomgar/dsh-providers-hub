/**
 * CodeBuddy 月度套餐积分的过期时刻：**`CycleEndTime` 优先**（2026-11-30）。
 *
 * ## 报障（用户实测，网页后台与接口双向对账）
 *
 * CodeBuddy 有一笔「每月额度刷新」的积分（500 分的基础积分），网页后台明确写：
 *
 * ```
 * 套餐积分
 *   基础积分 使用中      已用 391.61 / 500     剩余 108.39
 *   下次刷新时间：2026/12/01 00:00:00
 * 加购积分（不随月度周期清零，仅受自身有效期约束）
 * ```
 *
 * 而插件把它算进了「长期」：
 *
 * ```
 * 长期 3990（最早 12月2日到期）· 短期 100 · 临期 48.76（20 小时 21 分钟）
 *                              ↑ 那 472 分不见了
 * ```
 *
 * ## 根因
 *
 * 上游对同一个包下发两个日期：
 *
 * | 字段 | 实测值 | 语义 |
 * |---|---|---|
 * | `DeductionEndTime` | 2035-01-14（**2971 天后**）| **账户订阅期** |
 * | `CycleEndTime` | 2026-11-30 23:59:59（**0.4 天后**）| **本周期结束 = 额度作废** |
 *
 * 旧实现只认 `DeductionEndTime` ⇒ 判成「长期」。
 *
 * ## 为什么 `CycleEndTime` 可信（456 个 active 包，零反例）
 *
 * | 检查 | 结果 |
 * |---|---|
 * | `cycleEndTime` 在未来 | **456** |
 * | `cycleEndTime` 已过去但包仍 active | **0** |
 * | `cycleEndTime` 缺失 | **0** |
 *
 * 且用户原话点破了语义：「**加购积分不随月度周期清零**」——反证基础积分**会清零**。
 *
 * ## ⚠️ 与旧结论的冲突（已推翻，别再改回去）
 *
 * `credit-expiry.js:81` 与 `Credits.ts` 的旧注释写着
 * 「不要读 `cycleEndTime`（套餐是月度值，会把长期积分误判成快到期）」。
 * 那个判断的前提是「`CycleEndTime` 只是计费周期、到期由 `DeductionEndTime` 说了算」，
 * **本渲染实测证明前提不成立**。
 */
import { describe, expect, it } from 'vitest'
import { fetchCreditBalance } from '../../src/credits.js'
import { splitBuddyCreditsByExpiry } from '../../src/buddy-balance-rank.js'

const DAY = 86_400_000
/** 固定时钟（避免随真实时间漂移） */
const NOW = Date.UTC(2026, 10, 30, 4, 0, 0) // 2026-11-30 12:00 +08:00

/** 造一个返回给定 Accounts[] 的假 fetch（`postJson` 用 `.text()`）。 */
function fakeFetch(accounts: readonly Record<string, unknown>[]): typeof fetch {
  const body = { code: 0, data: { Response: { Data: { Accounts: accounts } } } }
  return (async () => ({
    status: 200,
    ok: true,
    text: async () => JSON.stringify(body),
  })) as unknown as typeof fetch
}

const PRODUCT = { endpoint: 'https://copilot.tencent.com' } as never
const CRED = { access_token: 't' } as never

/** 上游真实形态：个人体验版（订阅期 2971 天，周期 0.4 天） */
/**
 * ★ 2026-12-01：周期日期改为**相对真实时间动态生成**（fixture 腐坏修复）。
 *
 * ## 为什么
 *
 * 原先写死 `CycleEndTime: '2026-11-30 23:59:59'`。而 `parseCreditPackage` 的
 * `active` 判据用的是 **`Date.now()`（真实时间）**，不是用例里的 `NOW` 常量 ——
 * 一旦真实时间越过 11-30 23:59:59，包就被判 `active: false`，
 * `splitBuddyCreditsByExpiry` 于是返回 `{expiring:0, permanent:0}`
 * ⇒ 断言 `split.imminent` 拿到 `undefined`（实测：本用例在 12-01 01:41 变红）。
 *
 * ⇒ 改成「距现在 0.4 天到期」，让用例在任何日期都表达同一语义。
 */
const CYCLE_END_IN_MS = 0.4 * 86_400_000
const BASE_PKG = {
  PackageName: 'CodeBuddy个人体验版',
  CapacityUnit: 'credits',
  CycleCapacityRemainPrecise: '472.47',
  CycleCapacitySizePrecise: '500',
  CycleCapacityUsedPrecise: '27.53',
  Status: 0,
  CycleStartTime: '2026-11-01 00:00:00',
  /** ★ 距**真实现在** 0.4 天到期（不是写死的 11-30）。 */
  CycleEndTime: new Date(Date.now() + CYCLE_END_IN_MS).toISOString().slice(0, 19).replace('T', ' '),
  ExpiredTime: '',
  DeductionEndTime: Date.UTC(2035, 0, 14, 10, 5, 30),
}

async function parseOne(overrides: Record<string, unknown> = {}) {
  const r = await fetchCreditBalance(CRED, PRODUCT, fakeFetch([{ ...BASE_PKG, ...overrides }]))
  expect(r, '解析不应失败').not.toBeNull()
  return r!.packages[0]!
}

describe('CodeBuddy 月度套餐：CycleEndTime 优先作为到期时刻', () => {
  it('★★★ `deductionEndTime` 必须折算成 CycleEndTime（不是订阅期）', async () => {
    const p = await parseOne()
    const cycleEnd = Date.parse(BASE_PKG.CycleEndTime.replace(' ', 'T'))
    expect(p.deductionEndTime, '必须等于 CycleEndTime').toBe(cycleEnd)
    /** 反向对照：绝不能是订阅期（2035 年） */
    expect(p.deductionEndTime).not.toBe(BASE_PKG.DeductionEndTime)
  })

  it('★★ 原始订阅期保留在 `subscriptionEndsAt`（供展示用）', async () => {
    const p = await parseOne()
    expect(p.subscriptionEndsAt, '订阅期必须保留').toBe(BASE_PKG.DeductionEndTime)
  })

  it('★★★ 分档必须进「临期」，不能进「长期」（这正是报障）', async () => {
    const r = await fetchCreditBalance(CRED, PRODUCT, fakeFetch([BASE_PKG]))
    // ⚠️ 用 **Date.now()** 而不是固定 NOW：包的 active/到期都按真实时间算。
    const split = splitBuddyCreditsByExpiry(r!, Date.now(), 15 * DAY, 5 * DAY)
    expect(split.imminent, '0.4 天后到期 ⇒ 临期桶').toBeCloseTo(472.47, 2)
    expect(split.permanent, '绝不能判成永久/长期').toBe(0)
    expect(split.longTerm ?? 0, '绝不能判成长期').toBe(0)
  })

  it('★★ 两者相同的包（裂变包）⇒ 不产出 subscriptionEndsAt，值不变', async () => {
    const same = Date.UTC(2026, 11, 1, 2, 40, 45)
    const p = await parseOne({
      PackageName: 'CodeBuddy个人版国内运营裂变包',
      CycleEndTime: '2026-12-01 10:40:45',
      DeductionEndTime: same,
    })
    expect(p.deductionEndTime).toBe(same)
    expect(p.subscriptionEndsAt, '相同则不产出').toBeUndefined()
  })

  it('★★ CycleEndTime 缺失 ⇒ 回落 DeductionEndTime（老行为不回归）', async () => {
    const p = await parseOne({ CycleEndTime: '' })
    expect(p.deductionEndTime).toBe(BASE_PKG.DeductionEndTime)
    expect(p.subscriptionEndsAt).toBeUndefined()
  })

  it('★★ CycleEndTime 非法字符串 ⇒ 回落 DeductionEndTime', async () => {
    for (const bad of ['not-a-date', '   ', '9999']) {
      const p = await parseOne({ CycleEndTime: bad })
      expect(p.deductionEndTime, 'CycleEndTime=' + JSON.stringify(bad)).toBe(BASE_PKG.DeductionEndTime)
    }
  })

  it('★★★ 哨兵值（9999 年）不得被当成到期时刻', async () => {
    /**
     * ⚠️ 实测：`Date.parse('9999')` = 9999-01-01（**合法值**），
     * `Date.parse('9999-12-31')` 同样合法。若上游写进哨兵串，
     * 会得到「9999 年到期」⇒ 该额度被判成永久/长期。
     * ⇒ 判据必须排除「超过 2100 年」的荒谬值。
     */
    for (const sentinel of ['9999', '9999-12-31', '9999-12-31 00:00:00']) {
      const p = await parseOne({ CycleEndTime: sentinel })
      expect(p.deductionEndTime, 'CycleEndTime=' + JSON.stringify(sentinel) + ' 应回落').toBe(
        BASE_PKG.DeductionEndTime,
      )
    }
  })

  it('★★ 合理范围内的日期正常采用（不误伤真值）', async () => {
    for (const ok of ['2026-12-15 08:00:00', '2027-06-01 00:00:00', '2099-12-31 23:59:59']) {
      const p = await parseOne({ CycleEndTime: ok })
      expect(p.deductionEndTime, 'CycleEndTime=' + ok).toBe(Date.parse(ok.replace(' ', 'T')))
    }
  })

  it('★★★ CycleEndTime 已过去 ⇒ 判为失效（active=false）', async () => {
    /** 把周期结束设到过去 */
    const p = await parseOne({ CycleEndTime: '2020-01-01 00:00:00' })
    expect(p.active, '周期已结束 ⇒ 失效').toBe(false)
  })

  it('★★ 两者都没有 ⇒ 不产出 deductionEndTime（显示「永久」）', async () => {
    const p = await parseOne({ CycleEndTime: '', DeductionEndTime: 0 })
    expect(p.deductionEndTime).toBeUndefined()
  })

  it('★ Status=3（显式过期）⇒ active=false，与日期无关', async () => {
    const p = await parseOne({ Status: 3 })
    expect(p.active).toBe(false)
  })
})
