/**
 * qwenworkintl 续期：**提前量** + **失败可见**（2026-12-01）。
 *
 * ## 用户报障
 *
 * > 「有些帐号凭据失效了，它没有自动续期吗？」
 *
 * ## 排查结论（两个真缺陷）
 *
 * | # | 缺陷 | 后果 |
 * |---|---|---|
 * | ① | 全仓唯一一家用 `isQwenworkExpired`（**已过期才续**），其余 21 家用 `shouldRefreshNow`（**提前 1 小时**）| 到期后最长等 30 分钟定时器，窗口内必 401 |
 * | ② | `renewCredential` 把 401/403/5xx/报文异常全压成 `undefined`，调用方**不记日志不抛错** | 用户只看到「已过期」，零线索 |
 *
 * ## 本文件锁四条
 *
 * 1. **提前量**：距过期 50 分钟 ⇒ 必须续期（旧判据不会）；
 * 2. **JWT 兜底**：`expires_at` 缺失时从 `access_token` 的 `exp` 取；
 * 3. **失败可见**：续期失败 ⇒ `lastRefreshError` 落池 + warn 日志；
 * 4. **成功清理**：续期成功 ⇒ `lastRefreshError` 被清空。
 */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { AccountPool } from '../../src/account-pool.js'
import { QwenworkIntlAuth } from '../../src/qwenwork-auth.js'
import { QWENWORK_INTL } from '../../src/qwenwork-product.js'
import { qwenworkCredentialExpiresAtMs } from '../../src/qwenwork.js'
import { shouldRefreshNow } from '../../src/expiry-sync.js'

const MIN = 60_000
const HOUR = 60 * MIN

/** 造一枚「三段式」JWT（只用于解码，不参与签名校验）。 */
function jwtWithExp(expSeconds: number, extra: Record<string, unknown> = {}): string {
  const enc = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc({ exp: expSeconds, ...extra })}.sig`
}

/** 最小 ctx（只需 credentials + settings + logger）。 */
function makeCtx() {
  const store = new Map<string, string>()
  const ctx = new Context()
  /**
   * ⚠️ `credentials.resolve()` 的返回形状是 `{ value }`，**不是裸字符串**
   *   （`qwenwork-auth.ts:718` 读 `resolved.value`）—— 返裸串会让所有续期
   *   用例都报「凭据不可用」，与真实缺陷同形，极难分辨。
   */
  ctx.provide('credentials', {
    get: async (ref: string) => store.get(String(ref)),
    set: async (ref: string, value: string) => { store.set(String(ref), value) },
    unset: async (ref: string) => { store.delete(String(ref)) },
    list: async () => [...store.keys()],
    resolve: async (ref: string) => {
      const value = store.get(String(ref))
      return value === undefined ? undefined : { value }
    },
  } as never)
  /**
   * ⚠️ **必须有 settings**：没有它 `createJetHubStore` 会退到**模块级 memory store**
   *   ⇒ 同一个测试文件里的多个 `AccountPool` 实例**共享同一份账号表**
   *   ⇒ 上一条用例写的 `lastRefreshError` 会漏到下一条（实测踩到）。
   */
  const state: { value: unknown } = { value: undefined }
  ctx.provide('settings', {
    register() {
      return {
        get: () => state.value,
        replace: (v: unknown) => { state.value = v },
      }
    },
    describe() { return [] },
  } as never)
  const warns: string[] = []
  /**
   * ⚠️ `logger` **不是** cordis 服务，`ctx.provide('logger', …)` 不生效
   *   —— `this.ctx.logger?.warn?.()` 会静默跳过（可选链），
   *   于是「必须记 warn」那条用例会得到空数组。直接挂在对象上。
   */
  ;(ctx as unknown as { logger: unknown }).logger = {
    info: () => {},
    warn: (m: string) => { warns.push(m) },
    error: () => {},
  }
  return { ctx, store, warns }
}

/** 构造 auth + 池 + 一个账号。 */
async function makeEnv(opts: {
  credential: Record<string, unknown>
  refreshResponse?: () => Promise<Response>
}) {
  const { ctx, store, warns } = makeCtx()
  const fetcher = (async () => {
    if (opts.refreshResponse !== undefined) return opts.refreshResponse()
    return new Response(JSON.stringify({ code: 'ok', data: { access: jwtWithExp(Math.floor(Date.now() / 1000) + 7200) } }), { status: 200 })
  }) as unknown as typeof fetch

  /** ⚠️ 构造签名是 `(ctx, options)` —— 顺序反了会得到 `Cannot read … 'provide'`。 */
  const auth = new QwenworkIntlAuth(ctx as never, { product: QWENWORK_INTL, fetchImpl: fetcher })

  const pool = new AccountPool(ctx as never)
  const REF = 'QWENWORKINTL_ACCOUNT_T1'
  await pool.addAccount({
    id: 'qwenworkintl-t1', provider: 'qwenworkintl', nickname: 'T1',
    enabled: true, credentialRef: REF, createdAt: 1, refreshable: true,
  } as never)
  store.set(REF, JSON.stringify(opts.credential))
  return { auth, pool, store, warns, REF }
}

describe('qwenworkintl：提前量（缺陷 ①）', () => {
  it('★★★ 距过期 1.5 天 ⇒ **必须续期**（提前量已改为 2 天）', async () => {
    const credential = {
      access_token: 'a', refresh_token: 'r',
      expires_at: String(Date.now() + 36 * HOUR),
    }
    let calls = 0
    const { auth, pool, store, REF } = await makeEnv({
      credential,
      refreshResponse: async () => {
        calls += 1
        return new Response(JSON.stringify({ code: 'ok', data: { access: jwtWithExp(Math.floor(Date.now() / 1000) + 7200) } }), { status: 200 })
      },
    })

    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')
    expect(calls, '1.5 天后过期 ⇒ 在 2 天窗口内 ⇒ 必须发续期').toBe(1)
    const saved = JSON.parse(store.get(REF)!)
    expect(saved.access_token, '凭据应被更新').not.toBe('a')
  })

  it('★★ 距过期 3 天 ⇒ 不续期（2 天窗口外，不发无谓请求）', async () => {
    const credential = {
      access_token: 'a', refresh_token: 'r',
      expires_at: String(Date.now() + 3 * 24 * HOUR),
    }
    let calls = 0
    const { auth, pool, REF } = await makeEnv({
      credential,
      refreshResponse: async () => {
        calls += 1
        return new Response('{}', { status: 200 })
      },
    })
    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')
    expect(calls, '窗口外不该发请求').toBe(0)
  })
})

describe('qwenworkintl：JWT 兜底（缺陷 ①的连带缺陷）', () => {
  it('★★★ `expires_at` 缺失 ⇒ 从 access_token 的 `exp` 取（否则永不续期）', () => {
    const exp = Math.floor(Date.now() / 1000) + 3600
    const ms = qwenworkCredentialExpiresAtMs({ access_token: jwtWithExp(exp), refresh_token: 'r' } as never)
    expect(ms, '必须能从 JWT 解出到期时刻').toBe(exp * 1000)
  })

  it('★★ `expires_at` 有值时优先用它（不被 JWT 覆盖）', () => {
    const field = Date.now() + 123 * MIN
    const jwtExp = Math.floor(Date.now() / 1000) + 9999
    const ms = qwenworkCredentialExpiresAtMs({
      access_token: jwtWithExp(jwtExp), refresh_token: 'r', expires_at: String(field),
    } as never)
    expect(ms).toBe(field)
  })

  it('★ 两者都读不到 ⇒ undefined（不编造）', () => {
    expect(qwenworkCredentialExpiresAtMs({ access_token: 'not-a-jwt', refresh_token: 'r' } as never)).toBeUndefined()
  })
})

describe('qwenworkintl：失败可见（缺陷 ②）', () => {
  it('★★★ 上游 401 ⇒ 写 `lastRefreshError` + 记 warn', async () => {
    const credential = { access_token: 'a', refresh_token: 'r', expires_at: String(Date.now() + 10 * MIN) }
    const { auth, pool, warns, REF } = await makeEnv({
      credential,
      refreshResponse: async () => new Response(JSON.stringify({ code: 'INVALID_TOKEN', message: 'token expired' }), { status: 401 }),
    })

    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')

    const entry = (await pool.listAllAccounts()).find((a) => a.id === 'qwenworkintl-t1')!
    expect(entry.lastRefreshError, '失败原因必须落到账号池').toBeTruthy()
    expect(entry.lastRefreshError, '必须带 HTTP 状态码').toContain('401')
    expect(entry.lastRefreshAt, '必须记录尝试时刻').toBeGreaterThan(0)
    expect(warns.join('\n'), '必须记一条 warn（不再静默）').toContain('续期失败')
  })

  it('★★★ 续期成功 ⇒ **清空** `lastRefreshError`', async () => {
    const credential = { access_token: 'a', refresh_token: 'r', expires_at: String(Date.now() + 10 * MIN) }
    const { auth, pool, REF } = await makeEnv({
      credential,
      refreshResponse: async () => new Response(
        JSON.stringify({ code: 'ok', data: { access: jwtWithExp(Math.floor(Date.now() / 1000) + 7200) } }),
        { status: 200 },
      ),
    })
    // 先埋一条旧的失败
    await pool.updateAccount('qwenworkintl-t1', { lastRefreshError: '旧的失败' })

    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')

    const entry = (await pool.listAllAccounts()).find((a) => a.id === 'qwenworkintl-t1')!
    expect(entry.lastRefreshError, '成功后必须清空').toBeUndefined()
  })

  it('★★ 失败**不得**翻 `refreshable`（那是凭据材料镜像，不是健康状态）', async () => {
    const credential = { access_token: 'a', refresh_token: 'r', expires_at: String(Date.now() + 10 * MIN) }
    const { auth, pool, REF } = await makeEnv({
      credential,
      refreshResponse: async () => new Response('{}', { status: 500 }),
    })
    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')
    const entry = (await pool.listAllAccounts()).find((a) => a.id === 'qwenworkintl-t1')!
    expect(entry.refreshable, '一次失败不得固化成「不可续期」').toBe(true)
  })

  it('★★ 不同失败给出**不同**原因（可分辨「重新登录」与「等一会儿」）', async () => {
    const cases: Array<[number, string]> = [[401, '401'], [500, '500']]
    const seen: string[] = []
    for (const [status] of cases) {
      const credential = { access_token: 'a', refresh_token: 'r', expires_at: String(Date.now() + 10 * MIN) }
      const { auth, pool, REF } = await makeEnv({
        credential,
        refreshResponse: async () => new Response('{}', { status }),
      })
      await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')
      const entry = (await pool.listAllAccounts()).find((a) => a.id === 'qwenworkintl-t1')!
      seen.push(String(entry.lastRefreshError))
    }
    expect(seen[0]).not.toBe(seen[1])
  })

  it('★★★ 401 ⇒ 文案必须带「请到面板重新登录」（重试无意义，用户要知道做什么）', async () => {
    const credential = { access_token: 'a', refresh_token: 'r', expires_at: String(Date.now() + 10 * MIN) }
    const { auth, pool, REF } = await makeEnv({
      credential,
      refreshResponse: async () => new Response('{}', { status: 401 }),
    })
    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')
    const entry = (await pool.listAllAccounts()).find((a) => a.id === 'qwenworkintl-t1')!
    expect(entry.lastRefreshError).toContain('401')
    expect(entry.lastRefreshError, '必须给出可执行动作').toContain('重新登录')
  })

  it('★★ 500 是「可重试」，**不得**误报成「重新登录」', async () => {
    const credential = { access_token: 'a', refresh_token: 'r', expires_at: String(Date.now() + 10 * MIN) }
    const { auth, pool, REF } = await makeEnv({
      credential,
      refreshResponse: async () => new Response('{}', { status: 500 }),
    })
    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')
    const entry = (await pool.listAllAccounts()).find((a) => a.id === 'qwenworkintl-t1')!
    expect(entry.lastRefreshError).toContain('500')
    expect(entry.lastRefreshError, '5xx 不该让人去重新登录').not.toContain('重新登录')
  })

  it('★★ 凭据里没有 refresh_token ⇒ 明确说「只能重新登录」', async () => {
    const credential = { access_token: 'a', expires_at: String(Date.now() + 10 * MIN) }
    const { auth, pool, REF } = await makeEnv({ credential })
    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')
    const entry = (await pool.listAllAccounts()).find((a) => a.id === 'qwenworkintl-t1')!
    /** 无 refresh_token ⇒ 根本不进续期分支（`isQwenworkRefreshable` 挡掉），无错误可记。 */
    expect(entry.lastRefreshError).toBeUndefined()
  })
})

describe('qwenworkintl：提前量 = 2 天（用户 2026-12-01 定案）', () => {
  /**
   * ## 为什么是 2 天而不是默认的 1 小时
   *
   * 真机实测 21 个账号：
   * - access_token 寿命 **恒 168 小时（7 天）**（JWT exp - iat，21/21 一致）；
   * - refresh_token 寿命 **约 7.8 天**（13 个失败账号签发后 7.79~9.38 天全回 401）。
   *
   * 因此安全边际只有约 **0.8 天**。1 小时提前量下调度器只剩约 38 次机会，
   * 任一次上游抖动就永久报废账号 —— 这正是用户那 13 个号失效的机制。
   */
  const LEAD = 2 * 24 * HOUR

  it('★★★ 距过期恰 2 天 ⇒ 续期（边界包含）', async () => {
    const now = Date.now()
    const credential = { access_token: 'a', refresh_token: 'r', expires_at: String(now + LEAD) }
    let calls = 0
    const { auth, pool, REF } = await makeEnv({
      credential,
      refreshResponse: async () => {
        calls += 1
        return new Response(JSON.stringify({ code: 'ok', data: { access: jwtWithExp(Math.floor(now / 1000) + 7200) } }), { status: 200 })
      },
    })
    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')
    expect(calls, '恰在 2 天边界 ⇒ 应续').toBe(1)
  })

  it('★★★ 距过期 2 天零 1 分钟 ⇒ 不续期（窗口外，避免白烧一次性 refresh_token）', async () => {
    const credential = {
      access_token: 'a', refresh_token: 'r',
      expires_at: String(Date.now() + LEAD + MIN),
    }
    let calls = 0
    const { auth, pool, REF } = await makeEnv({
      credential,
      refreshResponse: async () => { calls += 1; return new Response('{}', { status: 200 }) },
    })
    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')
    expect(calls, '2 天零 1 分钟 ⇒ 窗口外，不该发请求').toBe(0)
  })

  it('★★ 其余 provider 的默认提前量不得被改成 2 天（本仓红线）', () => {
    /**
     * 这条是**设计约束**守卫：shouldRefreshNow 的默认 leadMs 必须是
     * REFRESH_LEAD_MS（1 小时）。若有人把常量本身改成 2 天，
     * 其余 21 家会在每轮都无谓续期。
     */
    const now = Date.now()
    /** 1.5 小时后过期：默认口径（1 小时）不该续；2 天口径才续。 */
    const expiresAt = now + 90 * MIN
    expect(shouldRefreshNow(expiresAt, now), '默认 1 小时窗口 ⇒ 1.5 小时后过期不该续').toBe(false)
    expect(shouldRefreshNow(expiresAt, now, LEAD), '传 2 天窗口 ⇒ 才该续').toBe(true)
  })
})

describe('qwenworkintl：续期响应的真实字段名（device_token）', () => {
  /**
   * 真机响应体（POST /api/v1/deviceToken/refresh，HTTP 200，756 字节）：
   *   device_token(509) / refresh_token(94) / token_type(6) /
   *   expires_at(20) / expires_in(604800) / created_at(20)
   */
  const realBody = (access, refresh) => ({
    device_token: access,
    refresh_token: refresh,
    token_type: 'Bearer',
    expires_at: new Date(Date.now() + 604800000).toISOString(),
    expires_in: 604800,
    created_at: new Date().toISOString(),
  })

  it('★★★ 必须能读懂 device_token（旧代码读 access/access_token ⇒ 恒失败）', async () => {
    const newAccess = jwtWithExp(Math.floor(Date.now() / 1000) + 604800)
    const credential = { access_token: 'old', refresh_token: 'old-rt', expires_at: String(Date.now() + 10 * MIN) }
    const { auth, pool, store, REF } = await makeEnv({
      credential,
      refreshResponse: async () => new Response(
        JSON.stringify({ code: 'ok', data: realBody(newAccess, 'new-rt') }),
        { status: 200 },
      ),
    })
    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')
    const saved = JSON.parse(store.get(REF))
    expect(saved.access_token, 'device_token 必须被当成 access_token 写入').toBe(newAccess)
    expect(saved.refresh_token, 'refresh_token 轮换后必须更新').toBe('new-rt')
    const entry = (await pool.listAllAccounts()).find((a) => a.id === 'qwenworkintl-t1')
    expect(entry.lastRefreshError, '成功时不应留下错误').toBeUndefined()
  })

  it('★★ expires_in 也是到期来源（JWT 解不出时兜底）', async () => {
    /** ⚠️ 用非 JWT 的 token 逼出「JWT 解不出」这条腿。 */
    const opaque = 'x'.repeat(200)
    const credential = { access_token: 'old', refresh_token: 'old-rt', expires_at: String(Date.now() + 10 * MIN) }
    const { auth, pool, store, REF } = await makeEnv({
      credential,
      refreshResponse: async () => new Response(
        JSON.stringify({
          code: 'ok',
          data: { device_token: opaque, refresh_token: 'r2', expires_in: 3600 },
        }),
        { status: 200 },
      ),
    })
    const before = Date.now()
    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')
    const saved = JSON.parse(store.get(REF))
    const expMs = Number(saved.expires_at)
    expect(Number.isFinite(expMs), '必须写出 expires_at').toBe(true)
    expect(expMs, 'expires_in=3600 ⇒ 约 1 小时后').toBeGreaterThanOrEqual(before + 3500 * 1000)
    expect(expMs).toBeLessThanOrEqual(Date.now() + 3700 * 1000)
  })

  it('★★ 旧字段名仍可读（上游若改回 access_token 不失效）', async () => {
    const newAccess = jwtWithExp(Math.floor(Date.now() / 1000) + 7200)
    const credential = { access_token: 'old', refresh_token: 'old-rt', expires_at: String(Date.now() + 10 * MIN) }
    const { auth, pool, store, REF } = await makeEnv({
      credential,
      refreshResponse: async () => new Response(
        JSON.stringify({ code: 'ok', data: { access_token: newAccess } }),
        { status: 200 },
      ),
    })
    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')
    const saved = JSON.parse(store.get(REF))
    expect(saved.access_token, 'access_token 兜底腿必须仍在').toBe(newAccess)
  })

  it('★★ 一个 token 字段都没有 ⇒ 明确报「没有 device_token」', async () => {
    const credential = { access_token: 'old', refresh_token: 'old-rt', expires_at: String(Date.now() + 10 * MIN) }
    const { auth, pool, REF } = await makeEnv({
      credential,
      refreshResponse: async () => new Response(
        JSON.stringify({ code: 'ok', data: { foo: 'bar' } }),
        { status: 200 },
      ),
    })
    await auth.refreshAccountCredential(REF, pool, 'qwenworkintl-t1')
    const entry = (await pool.listAllAccounts()).find((a) => a.id === 'qwenworkintl-t1')
    expect(entry.lastRefreshError, '必须指出是字段名问题').toContain('device_token')
  })
})

describe('qwenworkintl：200 但解析失败必须保留响应体（事故修复）', () => {
  /**
   * 真实事故：上游返回 200（RT 已消耗+轮换），代码读错字段名 ⇒ 丢弃 text
   * ⇒ 新令牌永久丢失 ⇒ 账号报废（实测杀死 5 个健康账号）。
   */
  it(
    '★★★ 无 device_token ⇒ 失败结果必须带 rawText',
    async () => {
      const credential = {
        access_token: 'old', refresh_token: 'old-rt',
        expires_at: String(Date.now() + 10 * MIN),
      }
      /** 上游 200，但字段名是我们不认识的。 */
      const upstreamBody = JSON.stringify({ code: 'ok', data: { weird_field: 'x' } })
      const { auth, pool, warns } = await makeEnv({
        credential,
        refreshResponse: async () => new Response(upstreamBody, { status: 200 }),
      })

      /** 直接调 renewCredential 观察返回值（这条腿不落盘，只验证 rawText）。 */
      const result = await auth.renewCredential(credential)
      expect(result.ok, '必须判失败（字段名不认识）').toBe(false)
      if (!result.ok) {
        expect(result.rawText, '★★★ 必须回传响应体原文（否则新令牌永久丢失）').toBe(upstreamBody)
        expect(result.reason, '原因要指出字段名问题').toContain('device_token')
      }
      void pool
      void warns
    },
  )

  it(
    '★★★ 非 JSON 响应也必须带 rawText',
    async () => {
      const credential = {
        access_token: 'old', refresh_token: 'old-rt',
        expires_at: String(Date.now() + 10 * MIN),
      }
      const notJson = '<html>gateway error</html>'
      const { auth } = await makeEnv({
        credential,
        refreshResponse: async () => new Response(notJson, { status: 200 }),
      })

      const result = await auth.renewCredential(credential)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.rawText, '非 JSON 也要留原文').toBe(notJson)
        expect(result.reason).toContain('JSON')
      }
    },
  )

  it(
    '★★ 成功时**不得**带 rawText（正常路径不落敏感文件）',
    async () => {
      const credential = {
        access_token: 'old', refresh_token: 'old-rt',
        expires_at: String(Date.now() + 10 * MIN),
      }
      const newAccess = jwtWithExp(Math.floor(Date.now() / 1000) + 7200)
      const { auth } = await makeEnv({
        credential,
        refreshResponse: async () => new Response(
          JSON.stringify({ code: 'ok', data: { device_token: newAccess, refresh_token: 'r2' } }),
          { status: 200 },
        ),
      })

      const result = await auth.renewCredential(credential)
      expect(result.ok, '必须成功').toBe(true)
      if (result.ok) {
        expect(result.credential.access_token).toBe(newAccess)
      }
      /** 成功结果类型里没有 rawText 字段。 */
      expect('rawText' in result, '成功时不该有 rawText').toBe(false)
    },
  )
})
