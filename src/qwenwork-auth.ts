/**
 * 千问办公国际站（QwenWork Intl）认证服务。
 *
 * ## 职责范围
 *
 * 1. **凭据保管与有效期对账**（与其余 provider 同构）；
 * 2. **⚠️ MaaS 票据的换取与缓存**（本家独有，见下）；
 * 3. 设备码续期（`POST /api/v1/deviceToken/refresh`）。
 *
 * ## ⚠️⚠️ MaaS 票据缓存：单飞 + 提前量
 *
 * 推理不能直接用登录 token，必须先换 MaaS 票据（实测 `ttl_ms = 7_200_000`）。
 * 这个缓存**必须**放在 auth 服务里而不是适配器里，理由：
 *
 * - 适配器每个账号可能有多个实例/多次实例化，缓存放在那里会**重复换票**；
 * - 换票是**有副作用的网络调用**（算一次上游请求），重复换票等于白烧额度；
 * - DSH 会并发发主回复 + 标题 + 压缩三条请求 ⇒ 必须**单飞**
 *   （同一 slot 的并发调用共享同一个 Promise），否则三条各换一次票。
 *
 * 这是本仓 `protocol-wire.md` 的「单飞表」教训的直接应用：
 * 调度轮询无 in-flight 闸门 ⇒ 两拍重叠 ⇒ 重复消费一次性资源。
 *
 * ⚠️ **提前量 60 秒**：`ttl_ms` 从签发那刻算，扣掉提前量可避免「正好在过期
 * 边界发请求」⇒ 上游 401 ⇒ 被误判成「登录失效」并清空凭据。
 *
 * ## ⚠️ 换票失败**不得**清空凭据
 *
 * 换票需要登录 token 有效。若 token 过期，换票会 401 —— 但那是**可续期**的
 * 状态（有 `refresh_token`）。把「换票失败」直接判成「账号失效并删号」是本仓
 * `login.poll` 三态契约那轮的**用户数据被销毁**事故形态，绝不复刻。
 * 这里只在**续期也失败**时抛可读错误，由用户决定是否重新登录。
 *
 * @module src/qwenwork-auth.ts
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { credentialRef, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import {
  decodeQwenworkJwt,
  isQwenworkExpired,
  isQwenworkRefreshable,
  qwenworkCredentialExpiresAtMs,
  qwenworkDeviceRefreshUrl,
  qwenworkHeaders,
  qwenworkIdentityOf,
  qwenworkMaasSessionUrl,
  qwenworkRefreshBody,
  qwenworkUserInfoUrl,
  qwenworkWalletsUrl,
  type QwenworkCredential,
} from './qwenwork.js'
import { QWENWORK_INTL, type QwenworkProduct } from './qwenwork-product.js'
import { rescueRenewResponse } from './renew-rescue.js'
import { AccountPool } from './account-pool.js'
import { syncAccountExpiry, shouldRefreshNow, type ExpiryAccessors } from './expiry-sync.js'
import { SerialQueue } from './serial-queue.js'

/** 票据提前失效的余量（毫秒）。见模块头。 */
const TICKET_EXPIRY_MARGIN_MS = 60_000

/**
 * ★★★ **续期提前量：2 天**（用户 2026-12-01 定案）。
 *
 * ## 为什么本家不能用默认的 1 小时（真机实测 21 个账号）
 *
 * | 量 | 值 | 取证 |
 * |---|---|---|
 * | `access_token` 寿命 | **恒 168 小时（7 天）** | 逐条解 JWT `exp - iat`，21/21 完全一致 |
 * | `refresh_token` 寿命 | **≈ 7.8 天**（签发后算，**与是否使用无关**）| 13 个失败账号签发后 7.79~9.38 天全回 401；8 个未续期账号 4.92~6.57 天仍活 |
 *
 * ⇒ 两者的**安全边际只有约 0.8 天**：
 *
 * ```
 * 签发 T+0 ──────── access 有效 7 天 ──────── T+7d 到期
 *                                                    ↓ 只有 0.8 天
 *                              refresh_token 在 T+7.8d 失效
 * ```
 *
 * 用 1 小时提前量 ⇒ 30 分钟一轮的调度器只剩约 38 次机会，**任一上游抖动
 * 就可能永久报废账号**（这正是用户那 13 个号失效的完整机制）。
 *
 * 提前 2 天 ⇒ 余量约 **2.8 天**（约 134 轮），即使连续失败几十轮也能自愈。
 *
 * ⚠️ **只在本家生效**：其余 21 家 access 寿命普遍数周~数月，提前 2 天会
 *   让每轮都无谓续期（一次性 refresh_token 白烧，本仓 2026-10-27 两次事故）。
 */
const QWENWORK_REFRESH_LEAD_MS = 2 * 24 * 60 * 60 * 1000

/** 换票响应的缺省 TTL（上游未下发 `ttl_ms` 时用；实测下发的是 7_200_000）。 */
const DEFAULT_TICKET_TTL_MS = 6 * 60 * 60_000

/** 一张已缓存的 MaaS 票据。 */
export interface QwenworkTicket {
  token: string
  baseUrl: string
  /** 绝对过期时刻（毫秒）；已扣掉提前量。 */
  expiresAtMs: number
}

/** 额度快照（`/user/wallets` 的解析结果）。 */
export interface QwenworkBalance {
  /** 每日池（**推理只扣这个**）。`undefined` = 读不到。 */
  daily?: number
  /** 月度池。 */
  monthly?: number
  /** 注册赠送的长期池（**推理不扣它**）。 */
  longterm?: number
  /** 各钱包明细（含到期时间）。 */
  wallets: readonly { balance: number; validTo?: string }[]
  /** 套餐名（实测免费账号是 `Free`）。 */
  planName?: string
  /** 三池合计（= `quota.remaining`，⚠️ **不能**当「每日可用」用）。 */
  total?: number
}

/** 用于 Jet Hub 面板的只读登录状态。 */
export interface QwenworkLoginStatus {
  configured: boolean
  /** 恒为 `'device-code'`：凭据由设备码授权换来。 */
  source?: string
  expiresAt?: number
  /** 有 `refresh_token` 即为 `true`。 */
  refreshable: boolean
  /** 最近一次对账失败的原因（如有）。 */
  refreshError?: string
  /** 展示名（如 `ahansogar`）。 */
  nickname?: string
  /** 邮箱（区分同名账号用）。 */
  email?: string
}

/**
 * 凭据 → 账号池有效期的提取器。
 *
 * ⚠️ 这里**提供** `refreshableOf`（与 qiniu 刻意相反）：本家**真的有**
 * refresh 端点，`refreshable` 是凭据材料的真实镜像。
 */
const QWENWORK_EXPIRY_ACCESSORS: ExpiryAccessors<QwenworkCredential> = {
  expiresAtOf: qwenworkCredentialExpiresAtMs,
  identityOf: qwenworkIdentityOf,
  refreshableOf: isQwenworkRefreshable,
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** QwenWork Intl 的认证服务实例。 */
    qwenworkintlAuth: QwenworkIntlAuth
  }
}

/** 从存储值解析凭据 JSON；解析失败返回 undefined。 */
export function parseQwenworkCredential(value: string): QwenworkCredential | undefined {
  try {
    const parsed = JSON.parse(value) as QwenworkCredential
    return typeof parsed === 'object'
      && parsed !== null
      && typeof parsed.access_token === 'string'
      && parsed.access_token.length > 0
      ? parsed
      : undefined
  } catch {
    return undefined
  }
}

/**
 * ★★★ **续期结果**（2026-12-01）—— 把「成功/失败」与**失败原因**一起返回。
 *
 * ## 为什么不再是「`undefined` = 失败」
 *
 * 旧签名 `Promise<QwenworkCredential | undefined>` 把 **4 类完全不同的失败**
 * 压成同一个 `undefined`，而调用方**连一条日志都不记**：
 *
 * | 真实原因 | 用户该怎么办 |
 * |---|---|
 * | 凭据里没有 `refresh_token` | 重新登录 |
 * | HTTP 401/403（refresh_token 被判失效）| 重新登录 |
 * | HTTP 5xx（上游故障）| 等一会儿再试 |
 * | 响应不是 JSON / 缺 `access` | 上报（协议漂移）|
 *
 * ⇒ 用户只看到「凭据失效」，无法判断该做什么
 *（报障原文：「有些帐号凭据失效了，它没有自动续期吗？」）。
 *
 * ⚠️ `reason` **绝不包含 token 片段**（响应体原文一律不截取）。
 */
export type QwenworkRenewResult =
  | { ok: true; credential: QwenworkCredential }
  | {
      ok: false
      reason: string
      /**
       * ★★★ **HTTP 200 但解析失败时的响应体原文**（2026-12-01，真实事故驱动）。
       *
       * ## 为什么必须有这个字段
       *
       * 本家的 `refresh_token` 是**一次性**的：上游只要返回 200，
       * 旧 token 就已被消耗、新 token 在响应体里。若代码因为
       * 「字段名不对 / 报文不是 JSON」而丢掉响应体 ⇒
       * **新令牌永久丢失、账号报废**。
       *
       * 这不是理论推演 —— 2026-12-01 我修 `device_token` 之前，
       * 这个形态一次杀死了 **5 个健康账号**（上游回 200，代码读不到
       * `device_token`，响应体被丢弃，旧 token 已作废）。
       *
       * ⇒ 现在 200 但解析失败时，原文会经 {@link preserveRenewResponse}
       *   落到 `~/.dsh/jet-hub/renew-response-<account>.json`，可人工捞回。
       *   ⚠️ 该文件含 token，权限与凭据同级，**不得随日志/备份外传**。
       */
      rawText?: string
    }

/** `QwenworkIntlAuth` 的构造选项。 */
export interface QwenworkIntlAuthOptions {
  /** 产品配置；默认 {@link QWENWORK_INTL}。 */
  product?: QwenworkProduct
  /** 服务名覆盖（默认由产品 id 派生为 `qwenworkintlAuth`）。 */
  serviceName?: string
  /** 注入的 fetch（单测用；缺省用全局 fetch）。 */
  fetchImpl?: typeof fetch
}

/**
 * ★★★ **换一次 MaaS 推理票据**（2026-11-29 从 `QwenworkIntlAuth.requestTicket` 抽出）。
 *
 * ## 为什么抽成模块级纯函数
 *
 * `probeById`（`index.ts` 的**模块级常量**）需要发一次换票来验证「测试 / 重测」，
 * 但它在 `apply()` 之前就求值 ⇒ **拿不到 `ctx`** ⇒ 建不出 `QwenworkIntlAuth` 实例。
 *
 * | 方案 | 结论 |
 * |---|---|
 * | 在 `probeById` 里另写一份换票 | ❌ 违反本仓红线「同一语义不得两套」 |
 * | 给 `probeById` 塞 auth 实例 | ❌ 模块级常量求值时 `ctx` 不存在 |
 * | **抽成本函数，两处共用** | ✅ 本实现 |
 *
 * ⚠️ 行为与抽出前**逐字节相同**（错误对象的 `status` / `body` 字段一个不少 ——
 *   那是 `stream()` 的 `classifyQwenworkError` 分类的依据，见下方注释）。
 *
 * @param product - 产品配置（决定换票端点与 `fallbackInferBase`）
 * @param accessToken - 登录 access token（**不是** MaaS token）
 * @param fetchImpl - 注入的 fetch（单测替身）
 * @param signal - 取消信号
 */
export async function requestQwenworkTicket(
  product: QwenworkProduct,
  accessToken: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<QwenworkTicket> {
  const response = await fetchImpl(qwenworkMaasSessionUrl(product), {
    method: 'POST',
    headers: qwenworkHeaders(accessToken, 'application/json'),
    // ⚠️ `session_id` 必须是 uuid；上游用它做会话标识。
    body: JSON.stringify({ session_id: crypto.randomUUID() }),
    ...signal === undefined ? {} : { signal },
  })
  const text = await response.text().catch(() => '')
  if (!response.ok) {
    /**
     * ⚠️⚠️ **必须带上 `status` 与 `body`**（2026-11-23 二轮审计修，🔴B-3）。
     *
     * 裸 `Error` 没有 `status` ⇒ `stream()` 的 `catch` 无法用
     * `classifyQwenworkError(status, body)` 分类，只能落到最后一个 `else`
     * ⇒ 判成 `transport`：
     *
     * ```
     * 换票 401 归类     → transport   （应为 auth）
     * refresh 调用次数  → 0           （应为 1）
     * 抛出的 code      → undefined   （应为 AUTH）
     * ```
     *
     * ⇒ ① 续期腿一次都不触发；② 客户端不会渲染「重新登录」那句指路文案。
     *
     * ⚠️ 这条是「第一现场」：登录 token 只有 **15 天**，而 MaaS 票据要
     *   **每个请求**先换 ⇒ 令牌过期时第一个撞墙的几乎总是换票。
     */
    const error = new Error(
      `qwenworkintl: 换取推理票据失败（HTTP ${response.status}）——`
      + `${text.slice(0, 200) || '（上游未返回详情）'}`,
    ) as Error & { status?: number; body?: string }
    error.status = response.status
    error.body = text
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('qwenworkintl: 换取推理票据的响应不是 JSON')
  }
  const data = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as {
    access_token?: unknown
    base_url?: unknown
    ttl_ms?: unknown
    expires_at_ms?: unknown
  }
  const token = typeof data.access_token === 'string' ? data.access_token : ''
  if (token.length === 0) {
    throw new Error('qwenworkintl: 换取推理票据的响应里没有 access_token')
  }
  // ⚠️ `base_url` 由上游下发，**绝不硬编码**（见 qwenwork-product.ts 模块头）。
  const baseUrl = typeof data.base_url === 'string' && data.base_url.length > 0
    ? data.base_url
    : product.fallbackInferBase
  const now = Date.now()
  // ⚠️ 优先用绝对时刻 `expires_at_ms`；否则用 `ttl_ms`；都没有则用缺省值。
  const expiresAtMs = typeof data.expires_at_ms === 'number' && Number.isFinite(data.expires_at_ms)
    ? data.expires_at_ms - TICKET_EXPIRY_MARGIN_MS
    : now + (typeof data.ttl_ms === 'number' && Number.isFinite(data.ttl_ms)
      ? data.ttl_ms
      : DEFAULT_TICKET_TTL_MS) - TICKET_EXPIRY_MARGIN_MS
  return { token, baseUrl, expiresAtMs }
}

/**
 * QwenWork Intl 认证服务：凭据保管 + MaaS 票据缓存 + 续期。
 */
export class QwenworkIntlAuth extends Service {
  readonly product: QwenworkProduct
  readonly credentialRefName: string

  /** 票据缓存（key = slot id）。 */
  private readonly tickets = new Map<string, QwenworkTicket>()
  /**
   * 单飞表（key = slot id）。
   *
   * ⚠️ **必须**：DSH 会并发发主回复 + 标题 + 压缩三条请求，没有这张表
   * 就会换三次票（每次都是真实上游调用）。
   */
  private readonly inflight = new Map<string, Promise<QwenworkTicket>>()
  /** per-credentialRef 的续期串行队列（三条续期入口会并发消费同一份 refresh_token）。 */
  private readonly refreshQueues = new SerialQueue()

  constructor(ctx: Context, options: QwenworkIntlAuthOptions = {}) {
    const product = options.product ?? QWENWORK_INTL
    super(ctx, options.serviceName ?? `${product.id}Auth`)
    this.product = product
    this.credentialRefName = product.defaultCredentialRef
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
  }

  private readonly fetchImpl: typeof fetch

  /** 面板状态：只看**池里有没有该 provider 的凭据**。 */
  async status(pool?: AccountPool): Promise<QwenworkLoginStatus> {
    if (pool === undefined) {
      const credential = await this.readCredential(this.credentialRefName)
      if (credential === undefined) return { configured: false, refreshable: false }
      return this.statusOf(credential)
    }
    for (const entry of pool.listAccountsByProvider(this.product.id)) {
      const credential = await this.readCredential(entry.credentialRef)
      if (credential === undefined) continue
      return this.statusOf(credential)
    }
    return { configured: false, refreshable: false }
  }

  private statusOf(credential: QwenworkCredential): QwenworkLoginStatus {
    const expiresAt = qwenworkCredentialExpiresAtMs(credential)
    const jwt = decodeQwenworkJwt(credential.access_token)
    return {
      configured: true,
      source: 'device-code',
      refreshable: isQwenworkRefreshable(credential),
      ...expiresAt === undefined ? {} : { expiresAt },
      ...(credential.nickname ?? jwt?.username) === undefined
        ? {}
        : { nickname: credential.nickname ?? jwt?.username },
      ...(credential.email ?? jwt?.email) === undefined
        ? {}
        : { email: credential.email ?? jwt?.email },
    }
  }

  /**
   * 取一张可用的 MaaS 票据（**带缓存 + 单飞**）。
   *
   * ⚠️ 缓存命中判据是 `expiresAtMs > now` —— 提前量已在写入时扣掉，
   * 故这里不再重复扣。
   *
   * @param slotId      账号 id（缓存的键）。
   * @param accessToken 登录 token（缓存未命中时用它换票）。
   * @param signal      中止信号。
   */
  async mintTicket(
    slotId: string,
    accessToken: string,
    signal?: AbortSignal,
  ): Promise<QwenworkTicket> {
    const cached = this.tickets.get(slotId)
    if (cached !== undefined && cached.expiresAtMs > Date.now()) return cached

    // ── 单飞：同一 slot 的并发调用共享同一个 Promise ──
    const existing = this.inflight.get(slotId)
    if (existing !== undefined) return await existing

    const task = (async (): Promise<QwenworkTicket> => {
      try {
        const ticket = await this.requestTicket(accessToken, signal)
        this.tickets.set(slotId, ticket)
        return ticket
      } finally {
        // ⚠️ 无论成败都清表单飞表：失败时留着会让下一次调用拿到**已拒绝的
        //    Promise**，从此该账号永久换不到票（单向门）。
        this.inflight.delete(slotId)
      }
    })()
    this.inflight.set(slotId, task)
    return await task
  }

  /** 真正发一次换票请求（实现见模块级 {@link requestQwenworkTicket}）。 */
  private async requestTicket(accessToken: string, signal?: AbortSignal): Promise<QwenworkTicket> {
    return await requestQwenworkTicket(this.product, accessToken, this.fetchImpl, signal)
  }

  /** 手动作废某账号的票据缓存（续期成功 / 401 后调用）。 */
  invalidateTicket(slotId: string): void {
    this.tickets.delete(slotId)
    this.inflight.delete(slotId)
  }

  /** 清空全部票据缓存。 */
  clearTickets(): void {
    this.tickets.clear()
    this.inflight.clear()
  }

  /**
   * 用 `refresh_token` 换新凭据。
   *
   * ⚠️ 请求体必须带 `target: 'c'`（见 `qwenworkRefreshBody` 的注释）：
   * 漏掉会得到 401 `INVALID_TOKEN`，症状与「refresh token 真的失效」同形。
   *
   * ★ 2026-12-01：**返回值从「凭据 | undefined」改为判别式结果**。
   *
   * 旧签名把 4 类完全不同的失败压成同一个 `undefined`，而调用方连日志都不记
   * ⇒ 用户只看到「凭据失效」，无法判断「该重新登录」还是「等一会儿再试」。
   *
   * @returns `{ ok: true, credential }` 或 `{ ok: false, reason }`（reason 不含 token）。
   */
  async renewCredential(
    credential: QwenworkCredential,
    signal?: AbortSignal,
  ): Promise<QwenworkRenewResult> {
    const refreshToken = credential.refresh_token
    if (typeof refreshToken !== 'string' || refreshToken.length === 0) {
      return { ok: false, reason: '凭据里没有 refresh_token（该账号只能重新登录）' }
    }
    const response = await this.fetchImpl(qwenworkDeviceRefreshUrl(this.product), {
      method: 'POST',
      headers: qwenworkHeaders(credential.access_token, 'application/json'),
      body: JSON.stringify(qwenworkRefreshBody(refreshToken, this.product)),
      ...signal === undefined ? {} : { signal },
    })
    const text = await response.text().catch(() => '')
    if (!response.ok) {
      /**
       * ⚠️ **只带状态码 + 上游 `code`/`message`，绝不带响应体原文**：
       *   续期响应可能回显 token，原样截取会把它写进日志与账号池（落盘）。
       */
      const detail = (() => {
        try {
          const parsed = JSON.parse(text) as Record<string, unknown>
          const msg = typeof parsed.message === 'string' ? parsed.message : ''
          const code = parsed.code === undefined ? '' : String(parsed.code)
          const parts = [code, msg].filter((x) => x.length > 0)
          return parts.length > 0 ? `（${parts.join(' / ').slice(0, 120)}）` : ''
        } catch {
          return ''
        }
      })()
      /**
       * ★ 401/403 = **refresh_token 被上游判失效**（真机实测：13 个账号全回 401）。
       * 这类失败**重试无意义**，必须告诉用户「去重新登录」——
       * 只说「HTTP 401」用户不知道该做什么（而其它 4xx/5xx 才是「等一会儿」）。
       */
      const action = response.status === 401 || response.status === 403
        ? '—— refresh_token 已失效，请到面板重新登录'
        : ''
      return { ok: false, reason: `上游拒绝续期（HTTP ${response.status}）${detail}${action}` }    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return {
        ok: false,
        reason: '续期响应不是合法 JSON（上游协议可能已变化）',
        /**
         * ⚠️ **必须回传原文** —— 200 意味着上游**已经消耗并轮换了 refresh_token**，
         *   若把 `text` 丢掉，那个新令牌就**永久丢失**、账号作废。
         *   调用方会把它落进隔离文件（见 `preserveRenewResponse`）。
         */
        rawText: text,
      }
    }
    const data = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<string, unknown>
    // ⚠️ 信封形状:`{ code:'ok', data:{ … } }` 或裸对象。
    const body = (typeof data.data === 'object' && data.data !== null ? data.data : data) as Record<string, unknown>
    /**
     * ★★★ **续期响应的 access 字段叫 `device_token`**（2026-12-01 真机取证）。
     *
     * ## 真实响应体（`POST /api/v1/deviceToken/refresh`，HTTP 200，756 字节）
     *
     * ```
     * device_token: string(509)     ← ★ 这才是新的访问令牌
     * refresh_token: string(94)     ← 会轮换
     * token_type:   string(6)       （"Bearer"）
     * expires_at:   string(20)
     * expires_in:   number = 604800 （★ 7 天，与 access token 的 JWT 寿命一致）
     * created_at:   string(20)
     * ```
     *
     * ## ⚠️⚠️ 这里曾读 `body.access ?? body.access_token` —— **两个字段都不存在**
     *
     * 后果：**每次续期都报「缺少 access_token」并判定失败**（真实缺陷，
     * 2026-12-01 由「提前 2 天」上线后 6 个健康账号全部触发才暴露）。
     *
     * ⚠️⚠️ **而且这个「解析失败」比普通失败严重得多**：上游已返回 200
     *   ⇒ refresh_token 已被消耗并轮换 ⇒ 拿不到新值就等于**账号报废**
     *   （实测杀死了 5 个健康账号）。⇒ 本函数现在**必须回传 `rawText`**，
     *   让调用方把原文落盘，至少能人工捞回。
     *
     * ⚠️ 同时 `refresh_token` 字段名在本家是 **snake_case 全名**（不是 `refresh`）。
     *
     * ⚠️ **候选顺序刻意保留旧字段名兜底**：上游若哪天改回 `access_token`，
     *   本实现不会失效（与登录路径 `body.token ?? body.access_token` 同款思路）。
     */
    const access = body.device_token ?? body.access ?? body.access_token
    if (typeof access !== 'string' || access.length === 0) {
      return {
        ok: false,
        reason: '续期响应里没有 device_token（上游可能改了字段名）',
        /** 同上：200 已消耗 refresh_token，原文必须留。 */
        rawText: text,
      }
    }
    const refresh = body.refresh_token ?? body.refresh
    const jwt = decodeQwenworkJwt(access)
    /**
     * ⚠️ **`expires_at` / `expires_in` 的兜底**（真机取证里上游**两样都给**）：
     *
     * | 来源 | 优先级 | 说明 |
     * |---|---|---|
     * | JWT 的 `exp` | 最高 | 最权威（解不出才往下走）|
     * | `expires_at` 字符串 | 次 | 上游显式下发 |
     * | `expires_in`（604800 = 7 天）| 末 | 相对秒数，需 `now + n*1000` |
     *
     * ⇒ 三层任何一层能算出来就不该让账号「没有到期时刻」（那会导致
     *   `isQwenworkExpired` 恒 false ⇒ 永不续期，是另一条已知死路）。
     */
    const expiresAtFromBody = ((): number | undefined => {
      if (jwt?.exp !== undefined) return jwt.exp * 1000
      const rawAt = body.expires_at
      if (typeof rawAt === 'string' && rawAt.length > 0) {
        const ms = Date.parse(rawAt)
        if (Number.isFinite(ms)) return ms
      }
      if (typeof rawAt === 'number' && Number.isFinite(rawAt) && rawAt > 0) {
        return rawAt < 1e12 ? rawAt * 1000 : rawAt
      }
      const inSec = body.expires_in
      if (typeof inSec === 'number' && Number.isFinite(inSec) && inSec > 0) {
        return Date.now() + inSec * 1000
      }
      return undefined
    })()
    return {
      ok: true,
      credential: {
        access_token: access,
        // ⚠️ 上游可能不轮换 refresh_token；此时**保留旧的**（丢掉会让账号失去续期能力）。
        ...(typeof refresh === 'string' && refresh.length > 0
          ? { refresh_token: refresh }
          : refreshToken === undefined ? {} : { refresh_token: refreshToken }),
        // ⚠️ 统一写**毫秒**；归一化只在这里做一次。
        ...expiresAtFromBody === undefined ? {} : { expires_at: String(expiresAtFromBody) },
        ...credential.user_id ?? jwt?.user_id === undefined
          ? {} : { user_id: credential.user_id ?? jwt?.user_id },
        ...credential.nickname ?? jwt?.username === undefined
          ? {} : { nickname: credential.nickname ?? jwt?.username },
        ...credential.email ?? jwt?.email === undefined
          ? {} : { email: credential.email ?? jwt?.email },
        /**
         * ⚠️ **`machine_id` 必须原样带过**（2026-11-23 二轮审计修，🟡B-8）。
         *
         * ## 为什么
         *
         * `qwenwork-login.ts` 的注释写着「`machine_id` 必须持久化：
         * 聊天请求的 COSY 签名与它绑定」。续期是**重写整个凭据对象**，
         * 漏带这个字段 ⇒ 续期后签名所需的机器标识就消失了。
         *
         * ⚠️ 当前**零功能影响**（推理链路目前零处读 `machine_id`），
         * 但那是「还没接 COSY 签名」的偶然结果 —— 一旦按注释去接，
         * 续期过的账号会**静默**拿不到它。
         *
         * ⚠️ 与其它字段同款「没有就不写」（`?? {}`），不编造值。
         */
        ...credential.machine_id === undefined
          ? {} : { machine_id: credential.machine_id },
      },
    }
  }

  /**
   * 单凭据路径的「续期」（读默认 ref 并尝试续期）。
   *
   * ★ 2026-12-01：判据从「**已过期**才续」改为「**距过期 ≤1 小时就续**」，
   *   与其余 21 家（`shouldRefreshNowWithRefreshExpiry`）对齐。
   *   旧判据让凭据过期后最长要等 30 分钟定时器，那段窗口里请求必然 401。
   */
  async refresh(): Promise<void> {
    const credential = await this.readCredential(this.credentialRefName)
    if (credential === undefined) {
      throw new Error(
        `qwenworkintl: 凭据 ${this.credentialRefName} 不可用。`
        + '请在 Jet Hub 的千问办公国际版面板重新登录。',
      )
    }
    if (!shouldRefreshNow(
      qwenworkCredentialExpiresAtMs(credential),
      Date.now(),
      QWENWORK_REFRESH_LEAD_MS,
    )) return
    if (!isQwenworkRefreshable(credential)) return
    const renewed = await this.renewCredential(credential)
    if (!renewed.ok) {
      throw new Error(`qwenworkintl: 续期失败：${renewed.reason}`)
    }
    await this.ctx.credentials
      .set(credentialRef(this.credentialRefName), JSON.stringify(renewed.credential))
      .catch(() => undefined)
  }

  /**
   * 按**凭据 ref** 对账 / 续期指定账号（RPC `account.refresh` 的分派目标）。
   *
   * ⚠️ 签名里的 `pool` / `accountId` **必须接受并透传**给 `syncAccountExpiry`：
   * 它们是「续期后把新的 `expiresAt` 回写账号池」这条链路的唯一入口。
   * 缺参数能编译、类型全绿，但会**静默丢回写**
   * （`tests/unit/refresh-bootstrap-wiring.spec.ts` 会逐个 provider 扫这条不变式）。
   */
  async refreshAccountCredential(
    refName: string,
    pool?: AccountPool,
    accountId?: string,
  ): Promise<void> {
    // ⚠️ 上串行队列：三条续期入口（定时器 / 推理按需 / 面板按钮）会并发消费
    //    同一份一次性 refresh_token。⚠️ `SerialQueue.run` 的签名是
    //    `(task, options)`，**不是** `(key, task)` —— 全队列串行即可
    //    （本家续期次数很少，串行化的代价可忽略；按 key 分组的收益不值得多一层结构）。
    await this.refreshQueues.run(async () => {
      // ⚠️ **锁内重读**凭据：若在排队期间已被别的入口续好，直接对账返回，
      //    少烧一次 refresh_token（它可能是一次性的）。
      const credential = await this.readCredential(refName)
      if (credential === undefined) {
        throw new Error(
          `qwenworkintl: 凭据 ${refName} 不可用或不是合法的登录凭据。`
          + '请在 Jet Hub 的千问办公国际版面板重新登录。',
        )
      }
      let current = credential
      /**
       * ★★★ **判据改为「距过期 ≤1 小时」**（2026-12-01，与其余 21 家对齐）。
       *
       * 旧判据 `isQwenworkExpired()` 要求**已经过期**才续 ⇒ 到期后最长要等
       * 30 分钟定时器，那段窗口里请求必然 401/被面板标「凭据失效」。
       */
      if (shouldRefreshNow(
        qwenworkCredentialExpiresAtMs(credential),
        Date.now(),
        QWENWORK_REFRESH_LEAD_MS,
      ) && isQwenworkRefreshable(credential)) {
        const renewed = await this.renewCredential(credential)
        if (renewed.ok) {
          current = renewed.credential
          await this.ctx.credentials.set(credentialRef(refName), JSON.stringify(renewed.credential)).catch(() => undefined)
          // 票据是用旧 token 换的，续期后必须作废，否则会用旧票打新会话。
          if (accountId !== undefined) this.invalidateTicket(accountId)
          /** 成功 ⇒ **清空**上次的失败诊断（写 `undefined` ⇒ 落盘时该键被丢弃）。 */
          await this.recordRefreshOutcome(pool, accountId, undefined)
        } else {
          /**
           * ★★★ **失败不再静默**（2026-12-01）。
           *
           * 记一条 warn 并把原因写进账号池，面板据此显示
           * 「续期失败：<原因>，请重新登录」—— 而不是只显示「已过期」。
           * ⚠️ **不翻 `refreshable`**：那个字段是凭据材料的镜像，
           *   一次网络失败不该把账号固化成「不可续期」。
           */
          this.ctx.logger?.warn?.(
            `[qwenworkintl] 账号 ${accountId ?? refName} 续期失败：${renewed.reason}`,
          )
          /**
           * ★★★ **200 但解析失败 ⇒ 先抢救响应体原文**（2026-12-01 事故的直接修法）。
           *
           * 上游返回 200 就已消耗并轮换了 `refresh_token`；此刻丢掉原文
           * 等于**永久丢失新令牌、账号报废**（实测一次杀死 5 个健康账号）。
           * ⇒ 必须先把原文落盘，再记账。
           */
          if (renewed.rawText !== undefined) {
            await this.preserveRenewResponse(accountId, renewed.rawText)
          }
          await this.recordRefreshOutcome(pool, accountId, renewed.reason)
        }
      }
      await syncAccountExpiry({
        pool,
        provider: this.product.id,
        credential: current,
        accessors: QWENWORK_EXPIRY_ACCESSORS,
        ...accountId === undefined ? {} : { accountId },
        tag: '[qwenworkintl]',
      })
    })
  }

  /**
   * ★★★ **把续期结果落成账号池上的诊断字段**（2026-12-01）。
   *
   * | 字段 | 写入时机 |
   * |---|---|
   * | `lastRefreshAt` | **每次真正尝试续期**（成功或失败）|
   * | `lastRefreshError` | 仅失败时；成功时写 `undefined`（落盘时键被丢弃）|
   *
   * ⚠️ **不改 `refreshable`**：那是「凭据材料是否非空」的镜像（本仓铁律），
   *   一次网络失败不该把账号固化成「不可续期」。
   * ⚠️ 写盘失败静默：诊断字段不该成为续期本身的单点故障。
   * ⚠️ `accountId` 缺失（按 ref 路径的老调用方）⇒ 无处记账，直接跳过。
   */
  /**
   * ★★★ **HTTP 200 但解析失败时，把响应体原文落盘**（2026-12-01，真实事故驱动）。
   *
   * ## 为什么这是必须的最后防线
   *
   * 本家 `refresh_token` **一次性**：上游返回 200 就已消耗旧 token、
   * 把新 token 放在响应体里。代码解析失败而丢掉原文 ⇒ **账号报废**。
   *
   * 真实事故：2026-12-01 我在修 `device_token` 字段名之前，这个形态
   * **一次杀死 5 个健康账号**（上游 200、代码读不到字段、旧 token 已作废、
   * 新的丢了）。当时若能落盘，人工改回凭据就能救活。
   *
   * ## 落盘位置与约束
   *
   * - `~/.dsh/jet-hub/renew-response-<accountId>.json`
   * - **含 token**，与凭据同级敏感 ⇒ 不写日志、不进备份、不进会话历史
   * - 覆盖写（同一账号只留最后一次，避免堆积敏感文件）
   * - 任何 IO 失败都静默（诊断设施不该成为续期的单点故障）
   *
   * @param accountId 账号 id（用于文件名）；缺失时不落盘（无处分账）。
   */
  /**
   * ★ 2026-12-01：**改用共享实现** `renew-rescue.ts`（方案 A 的统一化）。
   *
   * 本方法原先是私有实现（`~/.dsh/jet-hub/renew-response-<id>.json`）。
   * 抽到共享模块后：
   *
   * | 项 | 私有实现 | 共享实现 |
   * |---|---|---|
   * | 路径 | `renew-response-<id>.json` | `renew-rescue/<provider>-<id>-<ts>.json` |
   * | 保留份数 | 覆盖写（只留最后一份）| 每账号最多 3 份 |
   * | 失败原因 | 只写日志 | 额外落 `.meta.json`（可排查）|
   * | 其它 provider | ❌ 各自为政 | ✅ 同一份实现 |
   *
   * ⚠️ 保留本方法名是为了**不动调用点**（`refreshAccountCredential` 里两处），
   *   内部直接委托给共享模块。
   */
  private async preserveRenewResponse(accountId: string | undefined, rawText: string): Promise<void> {
    const result = await rescueRenewResponse({
      provider: this.product.id,
      ...accountId === undefined ? {} : { accountId },
      rawText,
      reason: '续期响应无法解析出可用凭据',
    })
    if (result.saved && result.path !== undefined) {
      this.ctx.logger?.warn?.(
        `[qwenworkintl] 账号 ${accountId ?? 'unknown'} 续期响应无法解析，原文已存到 `
        + `${result.path}（**含令牌**，请勿外传；该 refresh_token 已被上游消耗，需人工核对）`,
      )
    }
  }

  private async recordRefreshOutcome(
    pool: AccountPool | undefined,
    accountId: string | undefined,
    error: string | undefined,
  ): Promise<void> {
    if (pool === undefined || accountId === undefined) return
    try {
      await pool.updateAccount(accountId, {
        lastRefreshAt: Date.now(),
        ...error === undefined ? { lastRefreshError: undefined } : { lastRefreshError: error },
      })
    } catch {
      /* 诊断字段写不进去不影响续期结论 */
    }
  }

  /**
   * 批量对账（启动首轮 + 每 30 分钟的定时器）。
   *
   * ## ⚠️ 三条必须同时满足（AGENTS.md「续期三件事缺一不可」）
   *
   * 1. **不看 `enabled`**：停用账号的凭据同样要保持新鲜 —— 否则用户重新启用
   *    后拿到死凭据；
   * 2. **不过滤 `refreshable`**：那个布尔只是**凭据材料的镜像**，拿它当门禁会把
   *    一次瞬时失败固化成永久状态；
   * 3. **判据用凭据自己的值，不用池里的 `expiresAt`**：池值正是可能陈旧的那份数据。
   */
  async refreshAll(pool?: AccountPool): Promise<void> {
    if (pool === undefined) return
    for (const entry of pool.listAccountsByProvider(this.product.id)) {
      // ⚠️ 刻意**不判** entry.enabled、**不判** entry.refreshable（见上）。
      try {
        await this.refreshAccountCredential(entry.credentialRef, pool, entry.id)
      } catch (error) {
        // 一个坏条目不该让整池停止对账。
        this.ctx.logger?.warn?.(
          `[qwenworkintl] 账号 ${entry.id} 对账失败：${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  }

  /**
   * 读额度（`/user/wallets` + `/user/info`）。
   *
   * ## ⚠️ 三个池**分开读**，绝不合并成「每日可用」
   *
   * 实测：`quota.remaining = 700`（= 200 daily + 500 longterm），但推理**只扣
   * daily**。把 700 显示成「每天有 700」是错的；把合计当耗尽判据会漏判
   * （daily 已空但合计还有 500 ⇒ 账号实际已不可用）。
   *
   * @param accessToken 登录 token。
   * @returns 解析结果；网络/解析失败返回 `undefined`（调用方当作「读不到」）。
   */
  async fetchBalance(accessToken: string, signal?: AbortSignal): Promise<QwenworkBalance | undefined> {
    const headers = qwenworkHeaders(accessToken, 'application/json')
    try {
      const response = await this.fetchImpl(qwenworkWalletsUrl(this.product), {
        headers,
        ...signal === undefined ? {} : { signal },
      })
      if (!response.ok) return undefined
      const parsed = JSON.parse(await response.text()) as Record<string, unknown>
      const data = (typeof parsed.data === 'object' && parsed.data !== null ? parsed.data : parsed) as Record<string, unknown>
      const numOf = (block: unknown): number | undefined => {
        if (typeof block !== 'object' || block === null) return undefined
        const value = (block as Record<string, unknown>).total_balance
        return typeof value === 'number' && Number.isFinite(value) ? value : undefined
      }
      const active = data.active_wallets
      const rawWallets = typeof active === 'object' && active !== null
        ? (active as Record<string, unknown>).wallets
        : undefined
      const wallets = Array.isArray(rawWallets)
        ? rawWallets.flatMap((w) => {
          if (typeof w !== 'object' || w === null) return []
          const item = w as Record<string, unknown>
          const balance = typeof item.balance === 'number' && Number.isFinite(item.balance) ? item.balance : undefined
          if (balance === undefined) return []
          return [{
            balance,
            ...typeof item.valid_to === 'string' ? { validTo: item.valid_to } : {},
          }]
        })
        : []
      const daily = numOf(data.daily_credits)
      const monthly = numOf(data.monthly_credits)
      const longterm = numOf(data.longterm_credits)
      const total = [daily, monthly, longterm]
        .filter((v): v is number => v !== undefined)
        .reduce((sum, v) => sum + v, 0)
      return {
        ...daily === undefined ? {} : { daily },
        ...monthly === undefined ? {} : { monthly },
        ...longterm === undefined ? {} : { longterm },
        wallets,
        ...total > 0 ? { total } : {},
      }
    } catch {
      return undefined
    }
  }

  /** 读套餐名（`/user/info` 的 `plan.name`；实测免费账号是 `Free`）。 */
  async fetchPlanName(accessToken: string, signal?: AbortSignal): Promise<string | undefined> {
    try {
      const response = await this.fetchImpl(qwenworkUserInfoUrl(this.product), {
        headers: qwenworkHeaders(accessToken, 'application/json'),
        ...signal === undefined ? {} : { signal },
      })
      if (!response.ok) return undefined
      const parsed = JSON.parse(await response.text()) as Record<string, unknown>
      const data = (typeof parsed.data === 'object' && parsed.data !== null ? parsed.data : parsed) as Record<string, unknown>
      const plan = data.plan
      if (typeof plan !== 'object' || plan === null) return undefined
      const name = (plan as Record<string, unknown>).name
      return typeof name === 'string' && name.length > 0 ? name : undefined
    } catch {
      return undefined
    }
  }

  /** 凭据是否被判定为已失效（供门控与面板用）。 */
  async checkExpired(pool?: AccountPool): Promise<boolean> {
    const status = await this.status(pool)
    if (!status.configured) return true
    if (status.expiresAt === undefined) return false
    return isQwenworkExpired({ access_token: '', expires_at: String(status.expiresAt) })
  }

  /** 读一个 ref 下的凭据（不可用或非 JSON 时返回 undefined）。 */
  private async readCredential(refName: string): Promise<QwenworkCredential | undefined> {
    const resolved = await this.ctx.credentials
      .resolve(credentialRef(refName))
      .catch(() => undefined)
    if (resolved === undefined) return undefined
    return parseQwenworkCredential(resolved.value)
  }

  /**
   * 公开的按 ref 读凭据（**选号链路用**）。
   *
   * ⚠️ 与 `private readCredential` **共用同一实现**（不是复制一份）：
   * 两处各写一套「什么算有效凭据」会让判据漂移（本仓红线）。
   *
   * ⚠️ 存在的理由：`BuddyBalanceSelector` 的 `resolveCredential` 与
   * `createCredentialResolver` 的 `readCredential` 都需要它，
   * 而 `private` 方法外部取不到。
   */
  async currentCredential(refName: string): Promise<QwenworkCredential | undefined> {
    return await this.readCredential(refName)
  }
}

/** 默认凭据 ref（等价于 `QWENWORK_INTL.defaultCredentialRef`）。 */
export const QWENWORK_INTL_CREDENTIAL_REF: CredentialRef = credentialRef(QWENWORK_INTL.defaultCredentialRef)
