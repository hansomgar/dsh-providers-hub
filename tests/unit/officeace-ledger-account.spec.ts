/**
 * ★★★ **OfficeAce 的 Token 账本账号归属**（2026-12-05 用户报障）。
 *
 * ## 报障
 *
 * > 「这个帐号名只是显示在供应商卡片上吗？也要显示在 token 统计用量呀，
 * >  跟其他供应商一样呀」
 *
 * 截图里「Token 用量」页的 officeace 每一笔都显示
 * **`未归属` / `(未知帐号)`**。
 *
 * ## 缺陷一：本家**从来没接过账本**
 *
 * `grep reportLedgerAccount src/*-adapter.ts` 实测：其余 **14 个** adapter 都有
 * 调用点，**只有 `officeace-adapter.ts` 是 0 处**。
 *
 * ## ⚠️⚠️ 缺陷二（我第一版就踩了）：必须报**账号池条目 id**
 *
 * `token-ledger.ts:171` 逐字写明该字段是「**账号池条目 id**」：
 * > **账号池条目 id。** ⚠️⚠️ 两条聚合路径的空值形态不一样…
 *
 * 我第一版报 `credential.accountId`（华为云 domainId，`01a19d50…`），而池条目
 * id 是 `officeace-b259ddba` —— **两者对不上** ⇒ 界面照旧显示不出账号名，
 * **只是换了个桶**。这个文件的核心守卫就是「不得再犯」。
 *
 * ## 为什么用 `activeAccountOf` 而不是 `findAccountIdByCredential`
 *
 * `findAccountIdByCredential(provider, identity)` 内部**硬编码**比对字段：
 * ```ts
 * const identifierKey = provider === 'codearts' ? 'access_key_id' : 'access_token'
 * ```
 * ⇒ 对 officeace 会去比 `access_token`，而本家凭据里没有这个字段
 *（是 STS 的 `access`/`secret`/`securityToken`）⇒ **恒匹配失败**。
 *
 * ⇒ 用装配层已写好的 `pool.activeAccountOf(provider, sessionId)`：那是
 * `resolveOfficeAceCredential` 每次选号后 `setActiveAccount` 落下的**池账号 id**。
 */

import { describe, expect, it } from 'vitest'
import { OfficeAceAdapter } from '../../src/officeace-adapter.js'
import { peekLedgerAccount, runWithTokenLedgerAccountContext } from '../../src/token-ledger.js'
import type { OfficeAceCredential } from '../../src/officeace-auth.js'
import { OFFICEACE } from '../../src/officeace-product.js'

/** 华为云 domainId（凭据内部 id）——**不是**账本该收的东西。 */
const DOMAIN_ID = '01a19d50056f7354a3a13363256be613'
/** 池条目 id —— **这才是**账本该收的。 */
const POOL_ID = 'officeace-b259ddba'

function cred(): OfficeAceCredential {
  return {
    modelAppKey: 'k',
    modelAppSecret: 's',
    maasBaseUrl: 'https://officeace.example',
    access: 'ak',
    secret: 'sk',
    securityToken: 'tok',
    projectId: 'p',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    refreshToken: 'r',
    dpopPrivateJwk: {},
    /** ⚠️ 凭据里有 domainId —— 故意让它与池 id 不同，用来区分「报的是哪一个」。 */
    accountId: DOMAIN_ID,
  } as unknown as OfficeAceCredential
}

/** 造一个只实现 `activeAccountOf` 的池替身。 */
function makePool(bySession: Record<string, string | undefined>): {
  activeAccountOf: (provider: string, sessionId: string | undefined) => string | undefined
  calls: Array<{ provider: string; sessionId: string | undefined }>
} {
  const calls: Array<{ provider: string; sessionId: string | undefined }> = []
  return {
    calls,
    activeAccountOf: (provider, sessionId) => {
      calls.push({ provider, sessionId })
      if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
      return bySession[sessionId]
    },
  }
}

function makeAdapter(pool: ReturnType<typeof makePool> | undefined): OfficeAceAdapter {
  const fetchImpl = (async () => {
    const encoder = new TextEncoder()
    const body = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(body))
        controller.close()
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as typeof fetch
  return new OfficeAceAdapter({
    credentialProvider: async () => cred(),
    fetchImpl,
    ...pool === undefined ? {} : { accountPool: pool },
  } as never)
}

/** 消费一条流并返回「账本上下文最终看到的 accountId」。 */
async function drainAndCapture(
  adapter: OfficeAceAdapter,
  sessionId?: string,
): Promise<string> {
  const context = { accountId: '' }
  await runWithTokenLedgerAccountContext(context, async () => {
    for await (const _chunk of adapter.stream({
      model: 'deepseek-v4.1-flash',
      messages: [{ role: 'user', content: 'hi' }],
      ...sessionId === undefined ? {} : { sessionId },
    } as never)) {
      /* 消费即可 */
    }
  })
  return context.accountId
}

describe('★★★ officeace：Token 账本的账号归属', () => {
  it('★★★ 推理请求必须回报 **池条目 id**（不是凭据里的 domainId）', async () => {
    const pool = makePool({ 'sess-1': POOL_ID })
    const seen = await drainAndCapture(makeAdapter(pool), 'sess-1')
    expect(seen, '★★★ 必须是池条目 id').toBe(POOL_ID)
    /**
     * ⚠️⚠️ **反向断言：绝不能是凭据里的 domainId**（我第一版就是这个错）。
     * 少了这条，把实现写回 `credential.accountId` 也可能「看起来有值」。
     */
    expect(seen, '⚠️⚠️ 不得回报凭据内部的华为云 domainId').not.toBe(DOMAIN_ID)
    expect(seen, '★ 池 id 的形态是 officeace-<hex8>').toMatch(/^officeace-[0-9a-f]{8}$/)
  })

  it('★★★ 用 `activeAccountOf(OFFICEACE.id, sessionId)` 取（provider / session 都要对）', async () => {
    const pool = makePool({ 'sess-abc': 'officeace-11111111' })
    await drainAndCapture(makeAdapter(pool), 'sess-abc')
    expect(pool.calls.length, '★ 必须查过池').toBeGreaterThan(0)
    const call = pool.calls[0]!
    expect(call.provider, '★ provider 必须是 officeace').toBe(OFFICEACE.id)
    expect(call.sessionId, '★ 必须传本请求的 sessionId').toBe('sess-abc')
  })

  it('★★★ 不同会话回报各自的池账号（不是常量）', async () => {
    /** ⚠️ 反向对照：证明不是写死值。 */
    const pool = makePool({
      'sess-a': 'officeace-aaaaaaaa',
      'sess-b': 'officeace-bbbbbbbb',
    })
    const a = await drainAndCapture(makeAdapter(pool), 'sess-a')
    const b = await drainAndCapture(makeAdapter(pool), 'sess-b')
    expect(a).toBe('officeace-aaaaaaaa')
    expect(b).toBe('officeace-bbbbbbbb')
    expect(a).not.toBe(b)
  })

  it('★★★ provider id 必须是 `officeace`（错了会落到别的供应商桶）', async () => {
    /**
     * ⚠️ 用**上下文外**的模块级兜底表观测 key —— 那是唯一能读到
     * 「按 provider 存了什么」的路径。
     */
    const pool = makePool({ 'sess-x': 'officeace-cccccccc' })
    for await (const _chunk of makeAdapter(pool).stream({
      model: 'deepseek-v4.1-flash',
      messages: [{ role: 'user', content: 'hi' }],
      sessionId: 'sess-x',
    } as never)) { /* 消费 */ }
    expect(peekLedgerAccount(OFFICEACE.id)).toBe('officeace-cccccccc')
  })

  it('★★ `sessionId` 缺席 ⇒ 拿不到池 id，跳过回报（不抛、不报错值）', async () => {
    /**
     * ⚠️ **已知边界**：`activeAccountOf` 按会话记，空会话返回 `undefined`
     * ⇒ 这笔落 `'-'` 桶，与改动前一致。**不是缺陷**（网关流量/单测没有会话概念）。
     */
    const pool = makePool({})
    const seen = await drainAndCapture(makeAdapter(pool), undefined)
    expect(seen, '无 sessionId 时上下文保持空').toBe('')
  })

  it('★★ 池里没有该会话的记录 ⇒ 同样跳过（不报 domainId 兜底）', async () => {
    /**
     * ⚠️⚠️ **这条锁的是「不许拿 domainId 当兜底」**：取不到池 id 时
     * 很容易「顺手」回落成 `credential.accountId`（我第一版就是那样），
     * 而那是错的 ID 类型。宁可落 `'-'` 桶，也不能报一个对不上的 id。
     */
    const pool = makePool({})
    const seen = await drainAndCapture(makeAdapter(pool), 'sess-unknown')
    expect(seen, '★★ 取不到池 id ⇒ 留空，不得回落 domainId').toBe('')
    expect(seen).not.toBe(DOMAIN_ID)
  })

  it('★★ 没有 `accountPool`（单测/网关装配）⇒ 不影响推理', async () => {
    await expect(drainAndCapture(makeAdapter(undefined), 'sess-1')).resolves.toBe('')
  })

  it('★★ 池替身没有 `activeAccountOf`（老形态）⇒ 用可选链跳过，不抛', async () => {
    /**
     * ⚠️ 用可选链（`?.`）而不是直接调用：`accountPool` 在单测里常被塞成
     * 半成品替身，直接调用会抛 `TypeError` 把整条推理带走。
     */
    const adapter = makeAdapter({} as never)
    await expect(drainAndCapture(adapter, 'sess-1')).resolves.toBe('')
  })
})
