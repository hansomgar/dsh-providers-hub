/**
 * 在凭据过期前提前这么长时间触发刷新（1 小时；对齐真实插件的 36e5）。
 *
 * ⚠️ 这是**到期前**的提前量，不是保活周期 —— 真正决定「多久刷一次」的是
 * {@link KEEPALIVE_MAX_IDLE_MS}。
 */
export const REFRESH_LEAD_MS = 3_600_000

/**
 * ★ **保活最大闲置时长（12 小时）**（2026-12-05）。
 *
 * ## 为什么必须有这一条
 *
 * 改前 `computeFirstRefreshDelayMs` **只看 `expiresAt` 临近程度**
 * ⇒ 令牌寿命 28 天时，距到期还有 27 天就**永远不是候选** ⇒ 账号可以
 * 连续几十小时一次续期都没有。而上游 idsvc **约 2 天不活动就回收会话**
 *（`12153 session revoked`）⇒ 那个空档必然被回收。
 *
 * ## 与 `dsh-connect-workbuddy` / `workbuddy-shift` 的对照
 *
 * | 项目 | 保活策略 |
 * |---|---|
 * | `workbuddy-shift` 0.8.0 | ❌ 只看到期临近 ⇒ 27 天空档 ⇒ 7/12 账号被吊销 |
 * | `workbuddy-shift` 0.8.2 | ✅ 改成「闲置 12h 或到期临近」 |
 * | **本仓（改前）** | ❌ 只看到期临近（同 0.8.0 的缺陷）|
 * | **本仓（改后）** | ✅ 同 0.8.2 口径 |
 *
 * ⚠️ **12 小时是用户 2026-12-05 选定的值**：它必须显著小于上游的 48 小时
 *   回收窗口（留 4 倍余量），同时不能太频繁（过度轮换本身也会触发吊销 ——
 *   `workbuddy-shift` 实测「一天轮换 29 次最终整族令牌被吊销」）。
 *
 * ⚠️ **上线前 DSH 必须处于运行状态**：`arm()` 的定时器带 `unref()`，
 *   进程退出后不再保活。DSH 关闭超过 2 天，账号仍可能被上游回收 ——
 *   这是本策略**无法覆盖**的边界，如实登记。
 */
export const KEEPALIVE_MAX_IDLE_MS = 12 * 3_600_000

/** 普通刷新失败后的重试间隔（10 分钟；对齐 RENEW_TOKEN_INTERVAL_WHEN_LAST_TIME_FAILED）。 */
export const REFRESH_RETRY_MS = 600_000
/** 异常网络（fetch failed 等）后的重试间隔（1 分钟；对齐 …_BY_ABNORMAL_NETWORK）。 */
export const REFRESH_ABNORMAL_NETWORK_RETRY_MS = 60_000

/**
 * ★ **网关拒绝冷却期（6 小时）**（2026-12-05）。
 *
 * ## 为什么需要
 *
 * 改前：每个 401/403 都**无条件**触发一次 refresh（`buddy-adapter.ts` 的
 * 401 分支）。而 401 的来源**不只有凭据过期** —— APISIX 网关边缘拒绝
 *（`<title>401 Authorization Required</title>…openresty`）也会回 401，
 * 且这类拒绝**与凭据无关**（同一 token 对别的路由可能 200）。
 *
 * ⇒ 继续刷只会持续轮换。`workbuddy-shift` 实测：
 *   「旅行派发每 30 分钟一轮，每轮 401 都触发一次强制刷新……实测有
 *    **一个账号一天被轮换 29 次，最终整族令牌被吊销**」
 *
 * ## 判据（照抄其 0.8.2 / `dsh-connect-workbuddy` 5.38.0）
 *
 * **刷新换到新 token 后，重试仍然 401/403 ⇒ 拒因在网关，不是凭据过期**
 * ⇒ 对该账号上锁 6 小时，冷却期内 401 触发的刷新不再发生。
 *
 * ⚠️ **不误伤**：真正的吊销（`12153`）仍照常写「需重新登录」且**不上锁**
 *（见 `isRefreshTokenExpired` 的终态分支）。
 */
export const GATEWAY_REJECT_COOLDOWN_MS = 6 * 3_600_000

/**
 * ★ **网关拒绝冷却表**（进程内，key = `<provider>:<accountId>`）。
 *
 * ⚠️ **刻意只放进程内**（不落盘）：它是「这次运行期间别再刷了」的短期
 * 抑制器，不是持久事实。进程重启后重新评估是安全的 —— 若上游确实已恢复，
 * 重启后第一次刷新就能成功；若没恢复，最多再刷一次就又上锁。
 *
 * ⚠️ `workbuddy-shift` 把它落盘（`gateway-rejections.json`）是为了**跨进程**
 * 共享（桌面端 + 服务端同时跑）。本仓只有一个宿主进程 ⇒ 进程内足够，
 * 少一个磁盘写入面。
 */
const gatewayRejectUntil = new Map<string, number>()

/** 冷却表的 key。 */
function gatewayRejectKey(providerId: string, accountId: string): string {
  return `${providerId}:${accountId}`
}

/**
 * 该账号是否正处于「网关拒绝」冷却期。
 *
 * @param nowMs 测试注入
 */
export function isGatewayRejectCooling(
  providerId: string,
  accountId: string,
  nowMs = Date.now(),
): boolean {
  if (accountId.length === 0) return false
  const until = gatewayRejectUntil.get(gatewayRejectKey(providerId, accountId))
  if (until === undefined) return false
  if (nowMs >= until) {
    /** 已过期 ⇒ 顺手清理（避免表无限增长）。 */
    gatewayRejectUntil.delete(gatewayRejectKey(providerId, accountId))
    return false
  }
  return true
}

/**
 * 标记某账号进入「网关拒绝」冷却期。
 *
 * ⚠️ **只在「刷新成功但重试仍 401/403」时调用**（判据见
 * `buddy-adapter.ts` 的 401 分支）。绝不能因为「刷新本身失败」就上锁 ——
 * 那是网络问题，与网关拒绝无关。
 */
export function markGatewayReject(
  providerId: string,
  accountId: string,
  nowMs = Date.now(),
): void {
  if (accountId.length === 0) return
  gatewayRejectUntil.set(gatewayRejectKey(providerId, accountId), nowMs + GATEWAY_REJECT_COOLDOWN_MS)
}

/** 清掉某账号的冷却（供「用户手动重登/重测」后立即恢复）。 */
export function clearGatewayReject(providerId: string, accountId: string): void {
  gatewayRejectUntil.delete(gatewayRejectKey(providerId, accountId))
}

/** 仅供测试：清空整个冷却表。 */
export function resetGatewayRejectStateForTest(): void {
  gatewayRejectUntil.clear()
}

/**
 * 仅供测试：当前冷却表里的键数。
 *
 * ⚠️ **不能只用 `isGatewayRejectCooling` 验证「空 id 不写入」**：
 *   那个函数在**读取侧**也有 `accountId.length === 0` 早退
 *   ⇒ 写入侧即使漏了早退，读取侧也会掩盖它（变异 M7 第一版实测无牙）。
 *   故单独暴露一个「表里有几个键」的探针，让「有没有写进去」可观测。
 */
export function gatewayRejectEntryCountForTest(): number {
  return gatewayRejectUntil.size
}

/** 判定是否为「异常网络」类错误（对齐真实插件的 isAbnormalNetwork）。 */
function isAbnormalNetworkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /fetch failed|ENOTFOUND|ECONNREFUSED|proxy|unresolved host|getaddrinfo/i.test(message)
}

/**
 * 「连不上」与「连上了但失败」必须分开（Gitee issue IKLTZ2）。
 *
 * ⚠️ `fetch failed` 是 undici 把**所有**传输层失败压成的同一句话，真因只在
 * `cause` 上。`isAbnormalNetworkError` 把它（连同 `ENOTFOUND` /
 * `ECONNREFUSED`）一律归成「1 分钟后重试的瞬时抖动」—— 对真正的抖动是对的，
 * 但对**「墙外服务根本出不去」**是错的：那不是抖动，60 秒后再试还是同样的
 * 超时，于是调度器**永远静默重试**，面板上零线索（issue 原话：「面板上完全
 * 看不出是网络/代理原因，用户只能看到授权失败」）。
 *
 * ⚠️ 为什么是「拉长间隔」而不是「停止调度」：连接超时**可能**是临时的
 * （用户正在切代理 / 代理刚启动）⇒ 保留重试但从 1 分钟拉到 30 分钟。
 * **刻意不归终态**（`RefreshTokenExpiredError` 那种停调度）：凭据没坏，
 * 代理一恢复就该自动复活。
 *
 * ⚠️ 判据读 `cause` 链上的**错误码**（`UND_ERR_*` / `EHOSTUNREACH` …）而不是
 * message：`message` 恒为 `fetch failed`，用它判会把**所有**传输失败
 * （含 5xx 之后的读体失败）都拉长间隔。
 */
export function isUnreachableNetworkError(error: unknown): boolean {
  // 遍历上限防病态自引用链（与 `opencode-rpc.ts` 的 `describeFetchError` 同款）。
  let current: unknown = error
  for (let i = 0; i < 8 && current !== null && current !== undefined; i += 1) {
    const code = (current as { code?: unknown }).code
    if (typeof code === 'string'
      && /UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|UND_ERR_HEADERS_TIMEOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND/i.test(code)) {
      return true
    }
    current = (current as { cause?: unknown }).cause
  }
  return false
}

/**
 * 判定 refresh_token 是否已失效（终态：停止调度并提示重新登录）。
 *
 * 结构化判定而非 instanceof：CodeArts（oauth.ts）与 Buddy（buddy-oauth.ts）
 * 各自导出同名 `RefreshTokenExpiredError`，跨模块 identity 不同，
 * 用 instanceof 会让其中一个 provider 的失效信号穿透为「可重试」而无限重试。
 */
function isRefreshTokenExpired(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === 'RefreshTokenExpiredError') return true
  return /refresh[_ ]?token/i.test(error.message)
}

/**
 * 计算首次刷新触发前的毫秒数（对齐真实插件 getFirstRefreshTime）。
 *
 * ## 两个**互不遮蔽**的维度（2026-12-05 新增第二维）
 *
 * 1. **到期临近**：距过期 ≤ {@link REFRESH_LEAD_MS}（1 小时）⇒ 立即刷新；
 *    否则在「现在 + 1 小时」触发（叠加 0-59 秒随机偏移，避免整池同时打）。
 * 2. ★ **闲置上限**：距上次续期达到 {@link KEEPALIVE_MAX_IDLE_MS}（12 小时）
 *    ⇒ 立即刷新。
 *
 * ## ⚠️⚠️ 为什么必须补第二条（真实故障）
 *
 * 改前只有第 1 条 ⇒ 令牌寿命 28 天时，**距到期还有 27 天就永远不会**被
 * 「到期临近」这条捞起来。而**上游 idsvc 约 2 天不活动就回收会话**
 *（`12153 session revoked`）⇒ 账号在两次「正常续期」之间被上游回收。
 *
 * `workbuddy-shift` 0.8.0 就是死在这一格上（7/12 账号被吊销），0.8.2 才补上
 * 「闲置续期」。**本函数现在与 0.8.2 同口径。**
 *
 * ## ⚠️ **第三参缺席 = 保持旧行为**（向后兼容，别删这条）
 *
 * `options` 省略时**只跑维度 1**，行为与改前**逐字节相同**。
 * 这不是「保守」而是**接口契约**：`refresh.spec.ts` 里那批
 * 「now + 1h + 随机偏移」的既有用例正是以这个形态调用的，
 * 若把缺省解释成「已闲置 ⇒ 立即刷新」，它们全部会红
 *（我第一版就这么写，4 条既有用例当场变红）。
 *
 * ⇒ 语义分派：
 * | 调用形态 | 含义 |
 * |---|---|
 * | `computeFirstRefreshDelayMs(exp)` | 旧行为：只判到期临近 |
 * | `computeFirstRefreshDelayMs(exp, now, { lastRefreshedAtMs: undefined })` | **明确说了「不知道上次何时续期」** ⇒ 按已闲置处理（立即刷新）|
 * | `computeFirstRefreshDelayMs(exp, now, { lastRefreshedAtMs: 123 })` | 两个维度都判 |
 *
 * ⚠️ 第二行是**冷启动**的形态：宁可多刷一次也不能漏保活 ——
 *   漏一次就可能让闲置超 2 天的账号被上游回收。
 *
 * @param expiresAtMs 凭据到期时刻（毫秒）
 * @param nowMs 当前时刻（测试注入）
 * @param options 省略 ⇒ 只判到期临近（旧行为）；
 *   传入对象时，`lastRefreshedAtMs` 缺省 = 按「已闲置」处理。
 */
export function computeFirstRefreshDelayMs(
  expiresAtMs: number,
  nowMs = Date.now(),
  options?: { lastRefreshedAtMs?: number },
): number {
  if (!Number.isFinite(expiresAtMs)) return 0

  /**
   * ★ 维度 2（先判）：闲置达到上限 ⇒ 立即刷新。
   *
   * ⚠️ **`options === undefined` 时整支跳过**（保持旧行为，见上）。
   */
  let idle: number | undefined
  if (options !== undefined) {
    const lastRefreshed = options.lastRefreshedAtMs
    /** 「不知道上次何时续期」⇒ 按已闲置处理。 */
    if (lastRefreshed === undefined || !Number.isFinite(lastRefreshed)) return 0
    idle = nowMs - lastRefreshed
    /** ⚠️ 时钟回拨（`idle < 0`）也按「已闲置」处理：宁可多刷一次，不可漏保活。 */
    if (idle >= KEEPALIVE_MAX_IDLE_MS || idle < 0) return 0
  }

  /** 维度 1：到期临近。 */
  const leadTrigger = nowMs + REFRESH_LEAD_MS
  if (leadTrigger >= expiresAtMs) return 0
  const trigger = new Date(leadTrigger)
  trigger.setSeconds(Math.floor(60 * Math.random()))
  const delay = trigger.getTime() - nowMs
  /**
   * ⚠️ **延迟不得超过「剩余闲置额度」**（只在维度 2 生效时才有意义）：
   * 一个闲置 11.5 小时的账号只剩 30 分钟额度，不能被排到 1 小时后
   *（那会突破 12 小时上限）。把两者取 min，让闲置上限成为**硬上界**，
   * 将来 `REFRESH_LEAD_MS` 若被调大也不会突破它。
   */
  if (idle === undefined) return delay > 0 ? delay : 0
  const idleRemaining = KEEPALIVE_MAX_IDLE_MS - idle
  const bounded = Math.min(delay > 0 ? delay : 0, idleRemaining)
  return bounded > 0 ? bounded : 0
}

/** 静默刷新调度器：一次触发 + 失败重试（失效则停止）。 */
export class RefreshScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined
  private pending = false
  /** 调度代号：stop()/arm() 都会推进它，用于让在途 run() 放弃失败后的重试武装。 */
  private generation = 0

  constructor(
    private readonly refresh: () => Promise<void>,
    private readonly onError: (error: unknown) => void = () => {},
  ) {}

  /**
   * 为在 `expiresAtMs` 过期的凭据安排下次刷新；`nowMs` 仅供测试注入。
   *
   * ⚠️ `options` **省略 = 只判到期临近**（旧行为，见
   * {@link computeFirstRefreshDelayMs} 的「第三参缺席」一节）。
   * 生产路径（`buddy-auth.ts` 的 `scheduleRefresh`）**总是传**
   * `{ lastRefreshedAtMs }` 以启用闲置续期。
   */
  arm(
    expiresAtMs: number,
    nowMs = Date.now(),
    options?: { lastRefreshedAtMs?: number },
  ): void {
    // 先推进代号：使任何在途 run() 的失败路径放弃重试，并隔离旧定时器。
    this.generation++
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    const delay = computeFirstRefreshDelayMs(expiresAtMs, nowMs, options)
    this.timer = setTimeout(() => {
      void this.run()
    }, delay)
    this.timer.unref?.()
  }

  /** 取消任何待处理的刷新（并让在途 run() 失败后不再重试）。 */
  stop(): void {
    // 先推进代号：登出场景下取消在途刷新失败后的重试武装。
    this.generation++
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  /** 立即执行一次刷新（供启动时已处于到期窗口内的凭据使用）。 */
  async refreshOnce(): Promise<void> {
    this.stop()
    await this.run()
  }

  private async run(): Promise<void> {
    if (this.pending) return
    this.pending = true
    const generation = this.generation
    try {
      await this.refresh()
    } catch (error) {
      this.onError(error)
      if (generation !== this.generation) {
        // 在途期间被 stop()/arm() 打断：放弃本次失败后的重试，避免登出后调度器复活。
        return
      }
      if (isRefreshTokenExpired(error)) {
        // refresh_token 已失效（终态）：停止调度，提示重新登录。
        return
      }
      // 在途期间可能已新 arm()（this.timer 已指向新定时器 T2）：先清除，避免覆盖后 T2 沦为孤儿定时器。
      if (this.timer !== undefined) {
        clearTimeout(this.timer)
      }
      // ⚠️⚠️ **刻意只有两格**：原提交在这里加了第三格
      //（`isUnreachableNetworkError ? REFRESH_UNREACHABLE_RETRY_MS`），
      // 而它是**净损害**，独立审计实测确认了两个原因：
      //
      // 1. **对 gemini 自身零作用** —— gemini **不使用** `RefreshScheduler`
      //    （全仓 7 处 `new RefreshScheduler` 在 buddy / workbuddy / cline /
      //    qoder / trae / lobsterai / autoclaw，**gemini-auth.ts 没有**）。
      //    gemini 走账号池 `refreshAll`，由 `MultiAccountRefreshScheduler`
      //    驱动，那里的间隔是**固定 30 分钟**、**没有任何错误分类** ⇒
      //    「1 分钟 → 30 分钟」这层改动对 gemini 一行都不生效（它本来就是
      //    30 分钟），commit message 的说法与实现不符。
      // 2. **误伤了另外七个 provider** —— 它们与墙无关，把一次 DNS 抖动
      //    （`ENOTFOUND`，典型的临时故障）从 60 秒拉长到 30 分钟，
      //    代价是「代理抽风一次，用户 30 分钟不能用」。
      //
      // ⇒ 「连不上」这个判据**仍然有用**（它被 `geminiNetworkHint` 用于给出
      //   指路文案，见 `src/gemini-proxy.ts`），但**重试间隔**不该动：
      //   静默重试 60 秒一次不伤任何人，而拉长间隔才是净损失。
      //   若将来 gemini 真要独立的退避策略，该加在
      //   `MultiAccountRefreshScheduler` 上（它目前无错误分类能力），而不是
      //   在这条**七家共享**的链上动。
      const retry = isAbnormalNetworkError(error) ? REFRESH_ABNORMAL_NETWORK_RETRY_MS : REFRESH_RETRY_MS
      this.timer = setTimeout(() => {
        void this.run()
      }, retry)
      this.timer.unref?.()
    } finally {
      this.pending = false
    }
  }
}
