/**
 * 服务端：`account.getRotation` 必须下发 **`rateLimitedUntil`**（2026-12-01，通用）。
 *
 * ## 为什么必须有这条
 *
 * 客户端「多久后可用」的文案完全依赖这个字段（`badge-model.js` 的
 * `rateLimitUntilOf` 读它）。若服务端不发，客户端会**静默**退回旧文案
 * 「（本模型限流）」—— 功能看起来「没生效」却没有任何报错，
 * 正是本仓最恨的「静默失效」形态。
 *
 * ## 判据（两条）
 *
 * 1. 限流中 ⇒ `rateLimited === true` **且** `rateLimitedUntil === 写入的 resetAt`；
 * 2. 未限流（resetAt 已过期 / 为 0 / 没写过）⇒ **不得**出现 `rateLimitedUntil` 键
 *    （响应形状对未限流账号保持不变 ⇒ 零回归）。
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { registerJetHubRpc } from '../../src/jet-hub-rpc.js'
import { AccountPool } from '../../src/account-pool.js'

const JET_HUB_API_PATH = '/api/jet-hub'
const PROVIDER = 'trae'   // 随便挑一家：本功能与 provider 无关
const MODEL = 'deepseek-v4.1-flash'

/** 最小 RPC 装配（与 `credits-runtime-parity.spec.ts` 同款）。 */
function makeRpc() {
  const ctx = new Context()
  ctx.provide('credentials', {
    resolve: async () => ({ access_token: 't' }),
    list: async () => [],
  } as never)
  ctx.provide('commands', { register: () => () => {}, definitions: [] } as never)
  ctx.provide('llm', {
    registerConfigurableProviders: () => ({ replace() {} }),
    registerAdapter: () => ({ replace() {} }),
    listModels: async () => [],
  } as never)
  const state: { value: unknown } = { value: undefined }
  ctx.provide('settings', {
    register() { return { get: () => state.value, replace: (v: unknown) => { state.value = v } } },
    describe() { return [] },
  } as never)

  let handler: ((req: Request) => Promise<Response>) | undefined
  ;(ctx as unknown as Record<string, unknown>).connection = {
    fetch: {
      register: (spec: { path: string; fetch: (req: Request) => Promise<Response> }) => {
        if (spec.path === JET_HUB_API_PATH) handler = spec.fetch
      },
    },
  }
  ;(ctx as unknown as Record<string, unknown>).inject = (_d: string[], cb: (c: unknown) => void) => cb(ctx)

  const pool = new AccountPool(ctx)
  registerJetHubRpc(ctx, pool, {} as never, undefined)

  const h = handler
  if (h === undefined) throw new Error('endpoint handler 未注册')
  const call = async (method: string, payload: unknown) => {
    const res = await h(new Request('http://localhost/api/jet-hub', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'r1', method: 'jet-hub', payload: { method, payload } }),
    }))
    const body = await res.json() as { result: { ok: boolean; value?: any } }
    return body.result
  }
  return { call, pool }
}

/** 取 `account.getRotation` 里某个账号的那一项。 */
async function rotationAccountOf(pool: AccountPool, call: any, accountId: string) {
  const r = await call('account.getRotation', {
    provider: PROVIDER, sessionId: 'session-x', modelId: MODEL,
  })
  expect(r.ok, 'account.getRotation 应成功').toBe(true)
  const accounts = r.value?.accounts ?? []
  return accounts.find((a: { id: string }) => a.id === accountId)
}

describe('account.getRotation：逐模型限流的解禁时刻（通用）', () => {
  it('★★★ 限流中 ⇒ rateLimited 与 rateLimitedUntil 都要有，且同源', async () => {
    const { call, pool } = makeRpc()
    await pool.addAccount({
      id: 'a1', provider: PROVIDER, nickname: 'A1', enabled: true,
      credentialRef: `${PROVIDER}:a1`, createdAt: 1, refreshable: true,
    } as never)
    const resetAt = Date.now() + 2 * 60 * 60 * 1000
    await pool.updateModelRateLimit('a1', MODEL, resetAt)

    const acct = await rotationAccountOf(pool, call, 'a1')
    expect(acct, '账号应出现在 rotation 里').toBeDefined()
    expect(acct.rateLimited, 'resetAt 在未来 ⇒ 限流中').toBe(true)
    expect(acct.rateLimitedUntil, '必须下发解禁时刻').toBe(resetAt)
    /** ★ 两者同源：差值必须为 0（若分开取 `Date.now()` 会有毫秒级漂移）。 */
    expect(acct.rateLimitedUntil).toBe(resetAt)
  })

  it('★★★ 未限流 ⇒ **不得**出现 rateLimitedUntil 键（零回归）', async () => {
    const { call, pool } = makeRpc()
    await pool.addAccount({
      id: 'a2', provider: PROVIDER, nickname: 'A2', enabled: true,
      credentialRef: `${PROVIDER}:a2`, createdAt: 1, refreshable: true,
    } as never)

    const acct = await rotationAccountOf(pool, call, 'a2')
    expect(acct.rateLimited).toBe(false)
    expect(
      Object.prototype.hasOwnProperty.call(acct, 'rateLimitedUntil'),
      '未限流时不得写这个键（保持响应形状稳定）',
    ).toBe(false)
  })

  it('★★ resetAt 已过期 ⇒ 不算限流，也不下发解禁时刻', async () => {
    const { call, pool } = makeRpc()
    await pool.addAccount({
      id: 'a3', provider: PROVIDER, nickname: 'A3', enabled: true,
      credentialRef: `${PROVIDER}:a3`, createdAt: 1, refreshable: true,
    } as never)
    await pool.updateModelRateLimit('a3', MODEL, Date.now() - 60_000)

    const acct = await rotationAccountOf(pool, call, 'a3')
    expect(acct.rateLimited).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(acct, 'rateLimitedUntil')).toBe(false)
  })

  it('★★ 别的模型的限流不影响当前模型', async () => {
    const { call, pool } = makeRpc()
    await pool.addAccount({
      id: 'a4', provider: PROVIDER, nickname: 'A4', enabled: true,
      credentialRef: `${PROVIDER}:a4`, createdAt: 1, refreshable: true,
    } as never)
    await pool.updateModelRateLimit('a4', 'some-other-model', Date.now() + 60 * 60 * 1000)

    const acct = await rotationAccountOf(pool, call, 'a4')
    expect(acct.rateLimited, '当前模型未被限流').toBe(false)
    expect(Object.prototype.hasOwnProperty.call(acct, 'rateLimitedUntil')).toBe(false)
  })
})
