import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fetchRaccoonCreditBalance } from '../../src/raccoon-credits.js'
import { RACCOON } from '../../src/raccoon-product.js'

/**
 * ★★★ **商汤账单接口的退避重试**（2026-12-03 用户要求）。
 *
 * ## 真机故障形态
 *
 * 上游 `/api/web/points/v2/bills` 的 ClickHouse 后端**间歇性**内存超限：
 *
 * ```json
 * HTTP 500 {"biz_code":"COMMON_INTERNAL_ERROR","code":999999,
 *   "details":"... Memory limit (for user) exceeded: would use 2.20 TiB,
 *              maximum: 9.10 GiB ... table sensecode.point_bills_local ...
 *              SQLSTATE: 53000"}
 * ```
 *
 * 也见过 `dial tcp 192.18.0.20:9000: connect: connection refused`。
 *
 * 不重试的后果：那一次查询降级成「每日积分（到期未知）」——
 * 而**积分总额是准的**（走 `/balance`），用户会以为「到期日丢了」。
 *
 * ## 判据边界（本文件逐条锁）
 *
 * | 情形 | 重试 |
 * |---|---|
 * | 5xx / 429 / 传输异常 | ✅ |
 * | 4xx（含「请求写错」的 404）| ❌ |
 */

const SRC = readFileSync(resolve(process.cwd(), 'src/raccoon-credits.ts'), 'utf8')

const CREDENTIAL = {
  access_token: 'fake-token',
  refresh_token: 'fake-refresh',
  expires_at: Date.now() + 86_400_000,
  user_id: '1',
  nickname: 'tester',
  phone: '',
}

/** 造一份「每日积分发放」账单响应。 */
function billsBody(count = 2, pointsEach = 300): string {
  const now = Date.now()
  const items = []
  for (let i = 0; i < count; i += 1) {
    const expire = new Date(now + (i + 1) * 86_400_000).toISOString()
    items.push({
      biz_type: 'daily_grant',
      event_name: '每日积分发放',
      points: pointsEach,
      created_at: new Date(now).toISOString(),
      grant_at: new Date(now).toISOString(),
      expire_at: expire,
      group_id: `g${i}`,
    })
  }
  return JSON.stringify({ code: 0, data: { items, has_more: false } })
}

function balanceBody(daily: number): string {
  return JSON.stringify({
    code: 0,
    data: { available_points: daily, daily_points: daily, monthly_points: 0, reward_points: 0, topup_points: 0 },
  })
}

/** HTTP 500（上游 ClickHouse 故障的真实形态）。 */
function serverErrorBody(): string {
  return JSON.stringify({
    biz_code: 'COMMON_INTERNAL_ERROR',
    code: 999999,
    message: 'internal_server_error',
    details: 'internal server error: Memory limit (for user) exceeded ... SQLSTATE: 53000',
  })
}

interface CallLog { url: string; status: number }

/**
 * 造一个按脚本应答的 fetcher。
 *
 * @param billsStatuses `/bills` 每次调用的状态码序列（耗尽后重复最后一个）
 */
function makeFetcher(billsStatuses: readonly number[], daily = 600): {
  fetcher: typeof fetch
  calls: CallLog[]
} {
  const calls: CallLog[] = []
  let billsIdx = 0
  const fetcher = (async (url: string) => {
    const u = String(url)
    if (u.includes('/balance')) {
      calls.push({ url: 'balance', status: 200 })
      return new Response(balanceBody(daily), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (u.includes('/bills')) {
      const status = billsStatuses[Math.min(billsIdx, billsStatuses.length - 1)] ?? 200
      billsIdx += 1
      calls.push({ url: 'bills', status })
      if (status >= 400) {
        return new Response(serverErrorBody(), { status, headers: { 'content-type': 'application/json' } })
      }
      return new Response(billsBody(), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    /** 其余端点（session confirm 等）：给个空成功。 */
    calls.push({ url: 'other', status: 200 })
    return new Response(JSON.stringify({ code: 0, data: {} }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch
  return { fetcher, calls }
}

/** 统计某类调用次数。 */
function countOf(calls: readonly CallLog[], kind: string): number {
  return calls.filter((c) => c.url === kind).length
}

describe('★★★ 商汤账单退避重试', () => {
  it('★★★ 首次 500 重试后成功 ⇒ 必须拿到逐笔到期（不降级成「未知」）', async () => {
    /** 第 1 次 500，第 2 次 200。 */
    const { fetcher, calls } = makeFetcher([500, 200])
    const bal = await fetchRaccoonCreditBalance(RACCOON, CREDENTIAL as never, fetcher, { includeExpiry: true })
    expect(bal, '不该返回 null').not.toBeNull()
    const daily = bal!.packages.filter((p) => /每日积分/.test(p.name))
    expect(
      daily.some((p) => p.expiryUnknown),
      '★★★ 重试成功后不该再有「到期未知」包 —— 这正是用户报障的形态',
    ).toBe(false)
    expect(
      countOf(calls, 'bills'),
      '★★★ 必须真的打了两次账单（一次失败 + 一次成功）',
    ).toBe(2)
  })

  it('★★★ 连续 3 次 500 ⇒ 放弃并降级为「到期未知」（不无限重试）', async () => {
    const { fetcher, calls } = makeFetcher([500, 500, 500, 500, 500])
    const bal = await fetchRaccoonCreditBalance(RACCOON, CREDENTIAL as never, fetcher, { includeExpiry: true })
    expect(bal, '余额仍要能返回（总额走 /balance）').not.toBeNull()
    const daily = bal!.packages.filter((p) => /每日积分/.test(p.name))
    expect(
      daily.some((p) => p.expiryUnknown),
      '★ 拿不到账单 ⇒ 诚实降级成「到期未知」',
    ).toBe(true)
    expect(
      countOf(calls, 'bills'),
      '★★★ 必须**恰好**尝试 3 次（RACCOON_BILLS_ATTEMPTS）—— 多一次就是无限重试',
    ).toBe(3)
  })

  it('★★★ 4xx（请求写错）**不得**重试，只打一次', async () => {
    /** 404 = 「不带 type=income」的真实形态，是我们写错了，不是上游故障。 */
    const { fetcher, calls } = makeFetcher([404, 200])
    await fetchRaccoonCreditBalance(RACCOON, CREDENTIAL as never, fetcher, { includeExpiry: true })
    expect(
      countOf(calls, 'bills'),
      '★★★ 4xx 是确定性拒绝，重试只会白打 —— 必须只尝试 1 次',
    ).toBe(1)
  })

  it('★★ 429（限流）要重试', async () => {
    const { fetcher, calls } = makeFetcher([429, 200])
    await fetchRaccoonCreditBalance(RACCOON, CREDENTIAL as never, fetcher, { includeExpiry: true })
    expect(countOf(calls, 'bills'), '★★ 429 属于瞬时故障，应重试').toBe(2)
  })

  it('★★ 传输异常（fetcher 抛错）也要重试', async () => {
    let billsTry = 0
    const fetcher = (async (url: string) => {
      const u = String(url)
      if (u.includes('/balance')) {
        return new Response(balanceBody(600), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (u.includes('/bills')) {
        billsTry += 1
        if (billsTry === 1) throw new Error('ECONNRESET')
        return new Response(billsBody(), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response('{"code":0,"data":{}}', { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const bal = await fetchRaccoonCreditBalance(RACCOON, CREDENTIAL as never, fetcher, { includeExpiry: true })
    expect(billsTry, '★★ 传输异常应重试').toBe(2)
    const daily = bal!.packages.filter((p) => /每日积分/.test(p.name))
    expect(daily.some((p) => p.expiryUnknown), '★ 重试成功后应有到期日').toBe(false)
  })

  it('★★★ 判定「值得重试」只看状态码，不匹配报文文案', () => {
    /**
     * ⚠️ 按报文文本匹配（如 `/Memory limit/`）会把判据**绑死在上游措辞**上：
     *   上游换个报错文案就静默失效。必须只认结构性信号。
     */
    const fn = SRC.match(/function isRaccoonBillsTransient[\s\S]{0,400}?\n\}/)?.[0] ?? ''
    expect(fn, '必须找到判据函数').not.toBe('')
    expect(fn, '★★★ 不得按报文文案判断').not.toMatch(/Memory limit|COMMON_INTERNAL_ERROR|details/)
    expect(fn, '★ 必须认 5xx').toMatch(/>= 500|<= 599|status >= 5/)
    expect(fn, '★ 必须认 429').toMatch(/429/)
  })

  it('★★★ 退避必须是指数增长（不是恒定间隔）', () => {
    expect(
      SRC,
      '★★★ 退避要 `基数 * 2 ** attempt`，恒定间隔会让上游恢复慢时白试',
    ).toMatch(/RACCOON_BILLS_RETRY_BASE_MS \* 2 \*\* attempt/)
  })

  it('★★ 重试只用在账单端点，不污染其它端点', () => {
    /** 除账单外，`requestJson(` 的直接调用必须仍是无重试版本。 */
    const retryCalls = (SRC.match(/await requestJsonWithRetry\(/g) ?? []).length
    expect(retryCalls, '★★ 目前只有账单一处该用重试版').toBe(1)
    expect(
      SRC,
      '★ 重试包装函数必须存在',
    ).toContain('async function requestJsonWithRetry')
  })
})
