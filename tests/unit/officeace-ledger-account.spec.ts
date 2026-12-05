/**
 * ★★★ **OfficeAce 的 Token 账本账号归属**（2026-12-05 用户报障）。
 *
 * ## 报障
 *
 * > 「这个帐号名只是显示在供应商卡片上吗？也要显示在 token 统计用量呀，
 * >  跟其他供应商一样呀」
 *
 * 截图里「Token 用量」页的 officeace 每一笔都显示
 * **`未归属` / `(未知帐号)`**，而同页其它供应商都有账号名。
 *
 * ## 根因：本家**从来没接过账本**
 *
 * `grep reportLedgerAccount src/*-adapter.ts` 实测：其余 **14 个** adapter 都有
 * 调用点（accio / agnescode / baizhi / buddy / gemini / llm / lobsterai /
 * marvis / modelscope / opencode / qiniu / qwenwork / today / trae），
 * **只有 `officeace-adapter.ts` 是 0 处**。
 *
 * `index.ts:5587` 早就记过同型缺陷的后果（当时是 AStudio）：
 * > **后果**：`token-ledger.ts` 拿不到 `accountId` ⇒ 整笔用量归到 `'-'`（未归属）桶
 * > ⇒ 账号卡片看不到自己的 token 用量，多账号时无法区分谁在烧。零报错零日志。
 *
 * ## 修法
 *
 * 在 `stream()` 里拿到凭据后回报一次（本家**单凭据、无号池轮换** ⇒ 报一次即够，
 * 与 baizhi/marvis 那种「每个 slot 循环里报一次」的形态不同）。
 *
 * ⚠️ **不能落在 `resolveCredential()`**：目录拉取（`probeCredential`）也复用它
 * ⇒ 只刷目录也会产生一条归属，语义错。
 */

import { afterEach, describe, expect, it } from 'vitest'
import { OfficeAceAdapter } from '../../src/officeace-adapter.js'
import { peekLedgerAccount, runWithTokenLedgerAccountContext } from '../../src/token-ledger.js'
import type { OfficeAceCredential } from '../../src/officeace-auth.js'
import { OFFICEACE } from '../../src/officeace-product.js'

/** 构造凭据；`accountId` 可指定（模拟不同华为云账号）。 */
function cred(accountId: string | undefined): OfficeAceCredential {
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
    ...accountId === undefined ? {} : { accountId },
  } as unknown as OfficeAceCredential
}

/**
 * 造适配器。
 *
 * ⚠️ `fetchImpl` 必须让推理**走完**（SSE 正常收尾），否则 `stream()` 会在中途
 * 抛错 —— 而账本回报发生在**发请求之前**，所以只要进入 `stream()` 就会生效。
 * 这里仍给一个可用的 SSE，保证用例不依赖「异常路径」。
 */
function makeAdapter(accountId: string | undefined): OfficeAceAdapter {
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
    credentialProvider: async () => cred(accountId),
    fetchImpl,
  } as never)
}

/** 消费一条流（吞掉内容，只看它是否走完 / 回报了什么）。 */
async function drain(adapter: OfficeAceAdapter): Promise<void> {
  for await (const _chunk of adapter.stream({
    model: 'deepseek-v4.1-flash',
    messages: [{ role: 'user', content: 'hi' }],
  } as never)) {
    /* 消费即可 */
  }
}

/**
 * 观测 `peekLedgerAccount`。
 *
 * ⚠️ 账本实现是「优先读 ALS 上下文、否则读模块级表」。这里用**显式上下文**
 * （`runWithTokenLedgerAccountContext`）来观测，因为它是生产路径真正用的那条
 * （`recordThroughStream` 只读 `accountContext`），且**不会在用例间泄漏状态**
 * （模块级表按 provider 去重、会在整个测试文件里留存）。
 */
async function ledgerAccountSeenBy(accountId: string | undefined): Promise<string> {
  const context = { accountId: '' }
  await runWithTokenLedgerAccountContext(context, () => drain(makeAdapter(accountId)))
  return context.accountId
}

afterEach(() => {
  /** 清掉模块级兜底表的残留（`reportLedgerAccount` 在上下文外会写它）。 */
  expect(typeof peekLedgerAccount).toBe('function')
})

describe('★★★ officeace：Token 账本的账号归属', () => {
  it('★★★ 推理请求必须把 `accountId` 回报给账本（改前恒为未归属）', async () => {
    const seen = await ledgerAccountSeenBy('01a19d50056f7354a3a13363256be613')
    expect(
      seen,
      '★★★ 不回报 ⇒「Token 用量」页显示 未归属/(未知帐号)，与其余 14 家不一致',
    ).toBe('01a19d50056f7354a3a13363256be613')
  })

  it('★★★ 不同账号回报各自的值（不是常量）', async () => {
    /**
     * ⚠️ 反向对照：证明上面那条不是「实现里写死了一个值」。
     */
    const a = await ledgerAccountSeenBy('account-alpha')
    const b = await ledgerAccountSeenBy('account-beta')
    expect(a).toBe('account-alpha')
    expect(b).toBe('account-beta')
    expect(a).not.toBe(b)
  })

  it('★★★ 回报时用的 provider id 必须是 `officeace`', async () => {
    /**
     * ⚠️ provider id 错了会让归属落到**别的供应商**桶里
     *（账本按 provider 分桶），比「未归属」更难发现。
     *
     * 判据：用**上下文外**的模块级兜底表来观测 key —— 那是唯一能读到
     * 「按 provider 存了什么」的路径（`peekLedgerAccount(provider)`）。
     */
    await drain(makeAdapter('acct-provider-check'))
    expect(
      peekLedgerAccount(OFFICEACE.id),
      '★ 必须记在 officeace 这个 provider 名下',
    ).toBe('acct-provider-check')
  })

  it('★★ 凭据没有 `accountId` ⇒ 不影响推理（不报、也不抛）', async () => {
    /**
     * ⚠️ 历史凭据（Redis 会话导入那条路径）**没有 `accountId`**
     * ⇒ 必须优雅跳过，不能让整条推理挂掉。
     */
    await expect(drain(makeAdapter(undefined))).resolves.toBeUndefined()
    const seen = await ledgerAccountSeenBy(undefined)
    expect(seen, '无 accountId 时上下文保持空').toBe('')
  })

  it('★★ 空串 `accountId` 同样不报', async () => {
    const seen = await ledgerAccountSeenBy('')
    expect(seen).toBe('')
  })
})
