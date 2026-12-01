/**
 * 商汤（Raccoon）积分「真实到期 + 分笔到期」—— 2026-12-01 真机取证后的守卫。
 *
 * ## 取证结论（4 个真实账号，`GET /points/v2/bills?type=income` 逐条）
 *
 * | 事实 | 证据 |
 * |---|---|
 * | `daily_grant` **带** `grant_at` + `expire_at` | 8 笔逐条：`expire_at` = `grant_at` 当日 **+6 天** `23:59:59` |
 * | `reward_grant` **不带**这两个字段 | 注册礼包/邀请奖励/7 日活跃奖励全部无 ← 上游明确不过期 |
 * | `daily_points` = 未过期批次发放额 − 已消耗 | 账号1 1800=1800；账号2 2036 vs 2100（差 64 已消耗）|
 * | 日常消耗对不到批次 | income `group_id` = `bill_*`，expense = `task_*`，交集 **0** |
 *
 * ⇒ 逐笔**到期时刻**是上游真实值；逐笔**剩余**只能 FEFO 夹取（上游只给总额）。
 *
 * ## 四条必须守的不变量
 *
 * 1. 守恒：Σ逐笔 remaining === 上游 `daily_points`；
 * 2. 到期时刻**照抄** `expire_at`，不推算；
 * 3. 无 `expire_at` 的**不产生** `deductionEndTime`（不编造）；
 * 4. FEFO 方向：缺口落在**最早到期**那批（不是最晚）。
 */
import { describe, expect, it } from 'vitest'
import { fetchRaccoonCreditBalance } from '../../src/raccoon-credits.js'
import { RACCOON } from '../../src/raccoon-product.js'

const DAY = 86_400_000

/** 造一条账单（照实测 camelCase 形态）。 */
const bill = (opts: {
  bizType?: string
  points?: number
  grantAt?: string
  expireAt?: string
  createdAt?: string
}) => ({
  biz_type: opts.bizType ?? 'daily_grant',
  event_name: '每日积分发放',
  points: opts.points ?? 300,
  created_at: opts.createdAt ?? new Date().toISOString(),
  ...opts.grantAt === undefined ? {} : { grant_at: opts.grantAt },
  ...opts.expireAt === undefined ? {} : { expire_at: opts.expireAt },
})

/** ISO（+08:00）��� N 天后 `23:59:59`。 */
const expireIn = (days: number): string => {
  const d = new Date(Date.now() + days * DAY + 8 * 3600_000)
  const iso = d.toISOString().slice(0, 10)
  return `${iso}T23:59:59+08:00`
}

/** 造余额信封。 */
const balanceOf = (o: Record<string, number>) => ({
  available_points: o.available ?? 0,
  daily_points: o.daily ?? 0,
  reward_points: o.reward ?? 0,
  topup_points: o.topup ?? 0,
  monthly_points: o.monthly ?? 0,
})

/** 假 fetch：按路径分发。 */
function routedFetch(handlers: {
  balance?: () => unknown
  bills?: () => unknown
}): typeof fetch {
  return (async (url: string) => {
    const text = String(url)
    const body = text.includes('/bills')
      ? (handlers.bills?.() ?? { code: 0, data: { items: [] } })
      : (handlers.balance?.() ?? { code: 0, data: {} })
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    }
  }) as unknown as typeof fetch
}

const CRED = { access_token: 't' } as never

describe('Raccoon 每日积分：逐笔真实到期', () => {
  it('★★★ 每笔的 deductionEndTime === 上游 expire_at（照抄，不推算）', async () => {
    const e1 = expireIn(6)
    const e2 = expireIn(5)
    const fetcher = routedFetch({
      balance: () => ({ code: 0, data: balanceOf({ available: 600, daily: 600 }) }),
      bills: () => ({
        code: 0,
        data: {
          items: [
            bill({ points: 300, grantAt: '2026-12-01T00:00:00+08:00', expireAt: e1 }),
            bill({ points: 300, grantAt: '2026-11-30T00:00:00+08:00', expireAt: e2 }),
          ],
        },
      }),
    })

    const r = await fetchRaccoonCreditBalance(RACCOON, CRED, fetcher, { includeExpiry: true })
    expect(r).not.toBeNull()
    const withExpiry = r!.packages.filter((p) => p.deductionEndTime !== undefined)
    expect(withExpiry.length, '两笔都要有到期时刻').toBe(2)

    const stamps = withExpiry.map((p) => p.deductionEndTime).sort()
    expect(stamps).toEqual([Date.parse(e2), Date.parse(e1)].sort())
  })

  it('★★★ 守恒：Σ逐笔 remaining === daily_points', async () => {
    const fetcher = routedFetch({
      balance: () => ({ code: 0, data: balanceOf({ available: 900, daily: 900 }) }),
      bills: () => ({
        code: 0,
        data: {
          items: [
            bill({ points: 300, expireAt: expireIn(6) }),
            bill({ points: 300, expireAt: expireIn(5) }),
            bill({ points: 300, expireAt: expireIn(4) }),
          ],
        },
      }),
    })
    const r = await fetchRaccoonCreditBalance(RACCOON, CRED, fetcher, { includeExpiry: true })
    const sum = r!.packages.reduce((s, p) => s + p.remaining, 0)
    expect(sum, 'Σ包剩余必须等于上游 daily_points').toBe(900)
  })

  it('★★★ FEFO：缺口落在**最早到期**那批（不是最晚）', async () => {
    /** 3 批 × 300 = 900，但上游只剩 700 ⇒ 缺口 200 由最早那批承担。 */
    const fetcher = routedFetch({
      balance: () => ({ code: 0, data: balanceOf({ available: 700, daily: 700 }) }),
      bills: () => ({
        code: 0,
        data: {
          items: [
            bill({ points: 300, expireAt: expireIn(6) }),
            bill({ points: 300, expireAt: expireIn(5) }),
            bill({ points: 300, expireAt: expireIn(4) }),
          ],
        },
      }),
    })
    const r = await fetchRaccoonCreditBalance(RACCOON, CRED, fetcher, { includeExpiry: true })
    const byExpiry = r!.packages
      .filter((p) => p.deductionEndTime !== undefined)
      .sort((a, b) => a.deductionEndTime! - b.deductionEndTime!)
    expect(byExpiry.map((p) => p.remaining), '最早那批只剩 100').toEqual([100, 300, 300])
  })

  it('★★ 已过期的批次被剔除（上游 daily_points 也已剔除）', async () => {
    const fetcher = routedFetch({
      balance: () => ({ code: 0, data: balanceOf({ available: 300, daily: 300 }) }),
      bills: () => ({
        code: 0,
        data: {
          items: [
            bill({ points: 300, expireAt: expireIn(3) }),
            /** 已过期：expire_at 在过去。 */
            bill({ points: 300, expireAt: expireIn(-2) }),
          ],
        },
      }),
    })
    const r = await fetchRaccoonCreditBalance(RACCOON, CRED, fetcher, { includeExpiry: true })
    const withExpiry = r!.packages.filter((p) => p.deductionEndTime !== undefined)
    expect(withExpiry.length, '只剩未过期那一笔').toBe(1)
    expect(withExpiry[0]!.remaining).toBe(300)
  })

  it('★★★ 无 expire_at 的发放**不产生**到期时刻（reward 永不过期）', async () => {
    const fetcher = routedFetch({
      balance: () => ({ code: 0, data: balanceOf({ available: 1300, daily: 300, reward: 1000 }) }),
      bills: () => ({
        code: 0,
        data: {
          items: [
            bill({ points: 300, expireAt: expireIn(3) }),
            /** reward_grant：上游**没有** grant_at / expire_at。 */
            bill({ bizType: 'reward_grant', points: 1000 }),
          ],
        },
      }),
    })
    const r = await fetchRaccoonCreditBalance(RACCOON, CRED, fetcher, { includeExpiry: true })
    const reward = r!.packages.find((p) => p.name === '奖励积分')
    expect(reward, '奖励积分包必须存在').toBeDefined()
    expect(reward!.remaining).toBe(1000)
    expect(reward!.deductionEndTime, '奖励积分不得有到期时刻').toBeUndefined()
  })

  it('★★ 账单拉取失败 ⇒ 每日积分标「到期未知」，**不是**永久', async () => {
    const fetcher = routedFetch({
      balance: () => ({ code: 0, data: balanceOf({ available: 300, daily: 300 }) }),
      /** 形状不对 ⇒ 解析回 null（查不到）。 */
      bills: () => ({ code: 0, data: { items: 'not-an-array' } }),
    })
    const r = await fetchRaccoonCreditBalance(RACCOON, CRED, fetcher, { includeExpiry: true })
    const daily = r!.packages.find((p) => p.name.includes('每日积分'))
    expect(daily, '必须仍有一个每日积分包（金额不能丢）').toBeDefined()
    expect(daily!.remaining).toBe(300)
    expect(daily!.expiryUnknown, '必须标「到期未知」而不是当成永久').toBe(true)
    expect(daily!.deductionEndTime, '拿不到日期就不得编造').toBeUndefined()
  })

  it('★★★ 默认 includeExpiry=false ⇒ 不拉账单（签到对账的请求数不变）', async () => {
    let billsCalled = 0
    const fetcher = routedFetch({
      balance: () => ({ code: 0, data: balanceOf({ available: 300, daily: 300 }) }),
      bills: () => { billsCalled += 1; return { code: 0, data: { items: [] } } },
    })
    const r = await fetchRaccoonCreditBalance(RACCOON, CRED, fetcher)
    expect(billsCalled, '默认不得多打一次账单').toBe(0)
    const daily = r!.packages.find((p) => p.name === '每日积分')
    expect(daily, '缺省仍是聚合包').toBeDefined()
    expect(daily!.deductionEndTime).toBeUndefined()
    expect(daily!.expiryUnknown, '不声称任何到期语义').toBeUndefined()
  })

  it('★★ 游标翻页：has_more + next_cursor 会继续拉（否则老批次静默丢失）', async () => {
    let page = 0
    const fetcher = (async (url: string) => {
      const text = String(url)
      if (!text.includes('/bills')) {
        return { ok: true, status: 200, json: async () => ({ code: 0, data: balanceOf({ available: 600, daily: 600 }) }) }
      }
      page += 1
      const body = page === 1
        ? { code: 0, data: { items: [bill({ points: 300, expireAt: expireIn(5) })], has_more: true, next_cursor: 'C1' } }
        : { code: 0, data: { items: [bill({ points: 300, expireAt: expireIn(6) })], has_more: false } }
      return { ok: true, status: 200, json: async () => body }
    }) as unknown as typeof fetch

    const r = await fetchRaccoonCreditBalance(RACCOON, CRED, fetcher, { includeExpiry: true })
    expect(page, '必须翻到第二页').toBe(2)
    const withExpiry = r!.packages.filter((p) => p.deductionEndTime !== undefined)
    expect(withExpiry.length, '两页的批次都要在').toBe(2)
  })
})
