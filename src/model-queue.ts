/**
 * **模型排队**错误的共享解析（Qoder 业务码 `10605`）。
 *
 * ## 为什么单独成模块
 *
 * 排队错误的**识别**发生在两个地方，而**解析逻辑必须只有一份**（否则必然漂移）：
 *
 * | 位置 | 场景 |
 * |---|---|
 * | `openai-compat.ts` 的 SSE 消费器 | HTTP **200** + 流内 `{code:"10605",…}` 帧 |
 * | `qoder-adapter.ts` 的 HTTP 分支 | HTTP **403** + 排队 JSON 体 |
 *
 * ⚠️ 放在这里而不是 `qoder-adapter.ts`：后者 import 前者，反向依赖会成环。
 *
 * ## 关键结构：`message` 是「一个 JSON 字符串」
 *
 * ```json
 * {"code":"10605","message":"{\"isQueued\":true,…,\"retryAfterSeconds\":30,…}"}
 * ```
 * 必须**二次解析** —— 客户端 `lFc()` 正是为此递归遍历
 * `data`/`result`/`message`/`body`，字符串再 `JSON.parse`。
 * **只读顶层 `code` 永远拿不到排队参数**（这是第一版修复漏掉 SSE 通道的根因）。
 *
 * ## 客户端权威实现（obf 产物取证）
 *
 * - 排队码 `mRA="10605"` → `model_queued`；认证码 `MF="105"` → `auth_error`
 *   —— **互相独立**（`rJc()`），绝不能合并；
 * - 延迟优先序（`kJa()`/`EV()`/`IRA()`）：`retry_after_ms` → `retryAfterMs`
 *   → `retryAfterSeconds × 1000` → 兜底 `Retry-After` 响应头；
 * - 决策（`W7c()`）：**有延迟就精确等它**，没有才退回指数退避。
 *
 * 取证脚本：`scripts/probe-qoder-queue-error.mjs`。
 */

/** Qoder 的排队业务码（客户端 obf 产物里的 `mRA`）。 */
export const QUEUE_BUSINESS_CODE = '10605'

/**
 * Qoder 的**额度用尽**业务码（`Billing daily count exceeded`）。
 *
 * ## 为什么必须与排队**分开**处理（真实缺陷，用户报障 2026-09-27）
 *
 * 排队修好后，会话继续自动执行目标时出现：
 * ```
 * 重试延迟：7220毫秒
 * 失败原因：qoder: Billing daily count exceeded (110/model_error)
 * ```
 * 它原先被归成 **`SERVER`**，而 `SERVER` **在** harness 的
 * `DEFAULT_RETRYABLE_CODES` 里 → **白重试 5 次**（≈15.5 秒），
 * 用户看到的 `7220毫秒` 就是其中一步。
 *
 * ## 客户端权威依据（obf 产物原文，已用探针取证）
 *
 * ```js
 * function vpt(e){
 *   let t = e === "authentication_failed" || e === "billing_error" ? "permission"
 *         : e === "rate_limit"      ? "rate_limited"
 *         : e === "invalid_request" ? "invalid_request"
 *         : "unavailable";
 *   return new Tt(t, `Qoder assistant failed: ${e}`)
 * }
 * ```
 * **`billing_error` → `permission`**（不可重试），与 **`rate_limit` → `rate_limited`**
 * （可重试）**明确分开**。
 *
 * ⚠️ 语义差异是本质的，不是风格问题：
 * - `10605` 排队：**暂时**受阻 —— 等待若干秒即可通过（故内部等待重试）；
 * - `110` 额度：**当天耗尽** —— 立刻重试、等 15 秒重试、等 30 分钟重试，
 *   结果都一样（故**必须立即失败**，并把真实原因如实告诉用户）。
 *
 * 取证脚本：`scripts/probe-qoder-code-110b.mjs`（只读，打印上述客户端映射原文）。
 *
 * ## ⚠️ 它是**单码值**形态，判据请用 {@link isBillingBusinessCode}（IKKJFH）
 *
 * 保留这个导出仅为兼容：本仓 `qoder-adapter.ts` 把它以 `QODER_BILLING_CODE`
 * 公开再导出（对外 API 面），删名会是破坏性变更。
 * ⚠️ 它**只等于 `110`** —— 直接拿它比 `112` 会漏判（就是 IKKJFH 那个缺陷的成因）。
 *
 * @deprecated 判据请用 {@link isBillingBusinessCode} / {@link BILLING_BUSINESS_CODES}。
 */
export const BILLING_BUSINESS_CODE = '110'

/**
 * **额度类**业务码集合（与排队码 `10605` 分属两类，语义不同）。
 *
 * ## 现场（2026-10-10 用户报障实测，Gitee issue IKKJFH）
 *
 * GUI 失败行原文：
 * ```
 * 本轮运行失败  qoder: {"pricingUrl":"https://qoder.com.cn/pricing?client=qoder"} (112/model_error)
 * 模型请求重试已取消 (2/5)
 * ```
 * 后缀 `(112/model_error)` 由 `openai-compat` 的 `[code, type].join('/')` 拼出
 * ⇒ 真实帧是 `{ code: 112, message: '{"pricingUrl":"…"}', type: 'model_error' }`。
 *
 * ## 为什么 `112` 与 `110` 同类（而不是 `SERVER`）
 *
 * payload 是**定价页链接** ⇒ 语义是「要付费/升级才能用」，与
 * `110`（`Billing daily count exceeded`，当日额度耗尽）一样是**确定性**失败：
 * 立刻重试、等 15 秒重试、等 30 分钟重试，结果都一样。
 * 客户端把 `110` 归为 `billing_error` 一类（映射到不可重试的 `permission`）。
 *
 * ## ⚠️ 证据强度（如实标注，别当成客户端产物实证）
 *
 * `110` 当年的取证是**读客户端 obf 产物原文**（见上）。
 * `112` **没有**那份证据：
 *  · 本机未装 Qoder 客户端 ⇒ 无产物可读；
 *  · 上游全历史搜 `pricingUrl` **零命中** ⇒ 也没有前人留下过取证。
 * 现有依据是**报文语义**（定价页链接 = 付费才能用）＋**兄弟码同类**
 * （`110` 已确证属额度类）。故判据写成「码值 + 文案」两条腿，
 * 任一命中即归额度 —— 即便 `112` 的真身是别的「要付费」语义，
 * 归 `QUOTA_EXCEEDED`（不可重试 + 提示去充值）也仍然是对的处置。
 * 若维护者有客户端产物可核，欢迎修正码值语义。
 *
 * ## 它当初为什么落成 `SERVER`（本仓反复点名的形状）
 *
 * 三个判据全 false ⇒ 落 `SERVER` ⇒ 而 `SERVER` **在** harness 的
 * `DEFAULT_RETRYABLE_CODES` 里 ⇒ **白退避 5 次**；且
 * `qoder-adapter.isQuotaExceededError(SERVER) = false` ⇒ `switchAccountOnQuota`
 * **永不被调用** ⇒ **既不换号、也不换 provider**。用户侧看到的就是
 * 「重试 N/5」＋「等一段必然失败的退避，只好手动取消」。
 *
 * ⚠️⚠️ 这与 `110` 那次缺陷**完全同型**，只是换了码值 —— 由此得出判据：
 * **只认固定码值这条路本身不够**，必须同时让文案兜底独立成立
 * （见 {@link looksLikeBillingError} 对 `pricingUrl` 的识别）。
 */
export const BILLING_BUSINESS_CODES = ['110', '112'] as const

/** 业务码是否命中**额度用尽**（兼容字符串与数字两种编码）。 */
export function isBillingBusinessCode(code: unknown): boolean {
  return BILLING_BUSINESS_CODES.some((c) => code === c || code === Number(c))
}

/**
 * Qoder 的计费日界时区（**固定 UTC+8**）。
 *
 * ## 为什么写死 UTC+8 而不取本机时区
 *
 * ⚠️ Qoder 是**服务端**按自己的账期结算「每日次数」，不是按用户机器时区。
 * 服务端的其他每日语义已实测为 UTC+8（每日领取活动的说明原文就是
 * 「每日 10:00（UTC+8）刷新」）。故受限时间必须按 **UTC+8 的当日 24:00** 算 ——
 * 取本机时区会在用户出差/改系统时区时算出**错的解禁时刻**：
 * 时区偏东会让标记过早失效（马上再撞一次额度墙），偏西则白等几小时。
 *
 * 这里刻意**不**用 `Intl` 做通用时区换算：需求就是「固定的 UTC+8 日界」，
 * 写死偏移量（`8 * 3600_000`）比引入时区数据库更可预测、也便于单测。
 */
export const QODER_BILLING_UTC_OFFSET_MS = 8 * 3_600_000

/**
 * 算出「**UTC+8 的当日 24:00**」对应的 UTC 毫秒时间戳。
 *
 * 语义：额度按**自然日**重置，故受限时间取「今天（UTC+8）结束的那一刻」——
 * 即次日 00:00:00.000（UTC+8）。
 *
 * ⚠️ 用**算术**而非 `setHours`：`Date` 的 `setHours` 按**本机时区**运算，
 * 在非 UTC+8 的机器上会得到错的时间。这里先把时间戳平移到 UTC+8 的「墙上时间」，
 * 取到该日末尾，再平移回来。
 *
 * @param nowMs - 当前 UTC 毫秒时间戳（注入以便单测；默认 `Date.now()`）。
 * @returns UTC+8 次日 00:00 的 UTC 毫秒时间戳（**严格大于** `nowMs`）。
 */
export function nextUtc8DayStartMs(nowMs: number = Date.now()): number {
  const shifted = nowMs + QODER_BILLING_UTC_OFFSET_MS
  // 当天已过的毫秒数（对一天的整数倍取余）
  const msIntoDay = ((shifted % 86_400_000) + 86_400_000) % 86_400_000
  // 补足到当日结束 = 次日 00:00（UTC+8）
  return nowMs + (86_400_000 - msIntoDay)
}

/**
 * 从错误体里提取**额度类**文案（客户端映射之外的兜底判据）。
 *
 * ⚠️ **为什么要文案兜底**：`110` 这个码值在客户端产物里**没有硬编码**
 * （探针搜 `X="110"` 与 `daily count exceeded` 均未命中），说明它由服务端下发。
 * 若上游哪天改用别的码值表达同一语义，只认码就会漏判 —— 故两者都认：
 * **码值命中 110，或文案含 billing/额度语义**。
 *
 * ⚠️ 关键词必须**窄**：`balance` / `quota` 之类泛词会误伤正常内容（如模型正文
 * 里恰好讨论「余额」）。故只认明确的英文错误短语。
 *
 * ⚠️ **2026-10-10 补 `pricingUrl`（Gitee issue IKKJFH）**：`112` 那次漏判证明
 * 「只认码值」不够（见 {@link BILLING_BUSINESS_CODES}）。该码的 payload **没有**
 * 任何 `billing daily count exceeded` 字样，只有
 * `{"pricingUrl":"https://qoder.com.cn/pricing?client=qoder"}`
 * —— 若只按码值修，下次服务端再换码值就又漏一次，所以这里必须同时认它。
 *
 * 为什么 `pricingUrl` 是**窄**词而不是泛词：它是 Qoder 额度类错误报文的**结构字段**，
 * 不是自然语言。实测（IKKJFH 排查）`balance` / `quota` / 讨论 pricing 的正常正文
 * 都不含这个键名 —— 故按**字段名**而非「定价」这个语义去认，不会误伤。
 * 判据：**认结构字段，不认主题词**。
 */
export function looksLikeBillingError(text: string): boolean {
  return /billing\s+daily\s+count\s+exceeded|daily\s+count\s+exceeded|billing_error|"pricingUrl"\s*:/i.test(text)
}

/**
 * 单次排队等待的**封顶**（毫秒）。
 *
 * 用户要求：服务端给的排队时间 **< 10 秒按它的值**，**≥ 10 秒按 10 秒** ——
 * 避免一次阻塞 30 秒让 UI 长期停在「运行中」且无法区分「排队」与「卡死」。
 */
export const QUEUE_MAX_DELAY_MS = 10_000

/** 排队重试的**次数上限**（与 CodeArts 适配器的既有惯例一致）。 */
export const QUEUE_MAX_ATTEMPTS = 180

/** 排队错误里我们关心的字段（客户端 `PJa()` 的裁剪版）。 */
export interface QueueInfo {
  isQueued?: boolean
  modelKey?: string
  queueCount?: number
  queueType?: string
  serviceAvailable?: boolean
  retryAfterSeconds?: number
  waitTime?: number
  /** 毫秒口径的延迟（客户端 `kJa()` 优先取这个）。 */
  retry_after_ms?: number
  retryAfterMs?: number
}

/** 只接受有限数字（与客户端的 `RE()` 同口径）。 */
function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 业务码是否命中排队（兼容字符串与数字两种编码）。 */
export function isQueueBusinessCode(code: unknown): boolean {
  return code === QUEUE_BUSINESS_CODE || code === Number(QUEUE_BUSINESS_CODE)
}

/**
 * 从一段响应体（或错误帧的 `message`）里解析**排队信息**；不是排队则 undefined。
 *
 * ## ⚠️ 两种入参形态都必须支持（踩过的坑）
 *
 * 1. **外层整体**：`{"code":"10605","message":"{…}"}`
 *    —— HTTP 403 形态（`qoder-adapter` 传这个）。
 * 2. **内层消息**：`{"isQueued":true,…,"retryAfterSeconds":30}`
 *    —— SSE 错误帧的 `data.message`（`openai-compat` 传这个）。
 *
 * ⚠️ **内层没有 `code` 字段**！若函数要求「必须命中 code 才算排队」，形态 2 会
 * 被判成 undefined —— 第一版就这么写的，实测导致 SSE 通道修复**静默失效**
 * （探针显示 `sleep 次数 = 0`，错误照旧抛 `SERVER`）。
 *
 * 故判据改为：**命中 `code=10605`，或直接出现排队字段（`isQueued` /
 * `serviceAvailable`）** 即视为排队。调用方（SSE 消费器）已在外层确认过
 * 业务码，这里只需正确取出字段。
 *
 * @param body - 响应体原文、已解析对象，或错误帧的 `message` 字符串。
 * @returns 排队信息；既没命中 `10605` 也没有排队字段时 undefined。
 */
export function parseQueueError(body: unknown): QueueInfo | undefined {
  let root: unknown = body
  if (typeof body === 'string') {
    try { root = JSON.parse(body) } catch { return undefined }
  }
  if (root === null || typeof root !== 'object') return undefined

  // 广度优先展开 data / result / message / body（客户端 lFc() 的键集）。
  const seen = new Set<unknown>()
  const nodes: Array<Record<string, unknown>> = []
  const queue: unknown[] = [root]
  while (queue.length > 0) {
    const node = queue.shift()
    if (node === null || typeof node !== 'object' || seen.has(node)) continue
    seen.add(node)
    const record = node as Record<string, unknown>
    nodes.push(record)
    for (const key of ['data', 'result', 'message', 'body']) {
      const value = record[key]
      if (value !== null && typeof value === 'object') queue.push(value)
      else if (typeof value === 'string' && value.length > 0) {
        try { queue.push(JSON.parse(value)) } catch { /* 非 JSON，忽略 */ }
      }
    }
  }

  // 取第一个含排队标志的节点（客户端 dFc()/PJa() 同口径）。
  const info = nodes.find((node) => node.isQueued !== undefined || node.serviceAvailable !== undefined)
  if (info === undefined) return undefined

  // 业务码命中 **或** 含排队标志即视为排队（见函数注释）。
  //
  // ⚠️ **不能要求 `isQueued === true`**：瞬时排队（服务端可立即处理）实测为
  // `isQueued:false, serviceAvailable:true, waitTime:0, retryAfterSeconds:2` ——
  // 用户报告「一次重试就能成功」，正是这一形态。若要求 `true`，它会落到
  // 兜底 1 秒退避（写单测时实测到了：期望 2000ms 实际 1000ms）。
  const codeHit = nodes.some((node) => isQueueBusinessCode(node.code))
  if (!codeHit && info.isQueued === undefined) return undefined

  const out: QueueInfo = {}
  if (typeof info.isQueued === 'boolean') out.isQueued = info.isQueued
  if (typeof info.modelKey === 'string' && info.modelKey.length > 0) out.modelKey = info.modelKey
  if (typeof info.queueType === 'string' && info.queueType.length > 0) out.queueType = info.queueType
  if (typeof info.serviceAvailable === 'boolean') out.serviceAvailable = info.serviceAvailable
  for (const key of ['queueCount', 'retryAfterSeconds', 'waitTime', 'retry_after_ms', 'retryAfterMs'] as const) {
    const value = readFiniteNumber(info[key])
    if (value !== undefined) out[key] = Math.trunc(value)
  }
  return out
}

/**
 * 算出本次排队该等多久（毫秒）；无法判定时返回 undefined（交调用方退避）。
 *
 * 取值优先序：`retry_after_ms` → `retryAfterMs` → `retryAfterSeconds × 1000`，
 * 命中即用并**封顶** {@link QUEUE_MAX_DELAY_MS}。
 *
 * ⚠️ **非法值一律忽略而不是当 0**：客户端 `W7c()` 对非有限/负值直接判 fail。
 * 当 0 会变成「立即重试」的忙循环，把机会瞬间烧掉。
 */
export function queueDelayMs(info: QueueInfo | undefined): number | undefined {
  if (info === undefined) return undefined
  const ms = readFiniteNumber(info.retry_after_ms) ?? readFiniteNumber(info.retryAfterMs)
  const fromSeconds = readFiniteNumber(info.retryAfterSeconds)
  const raw = ms ?? (fromSeconds === undefined ? undefined : fromSeconds * 1000)
  if (raw === undefined || raw < 0) return undefined
  return Math.min(Math.trunc(raw), QUEUE_MAX_DELAY_MS)
}

// ── ★ 队列「卡死」判据（magpie-community/plugins#1220）──────────────────
//
// ## 为什么需要
//
// issue #1220 实测（qoder-cn，真实账号 `176****8808`）：上游对一个
// `RESOURCE_LIMIT` 队列回 10605，此后 `queueCount: 1` / `retryAfterSeconds: 60`
// **逐字节不变**，60 秒内轮询 5 次全同。而插件只会「等到超过总时长」——
// 期间 agent 只收到 `: keepalive`，**看不到任何错误或队列状态**，最长等满
// `QUEUE.held`（我们这边是 30 分钟）。对 agent 而言这是一条**黑洞**。
//
// ⚠️ 与「队列在推进（queueCount 在降）」**必须区分**：那种情况要照旧等完
//   （issue #807 已按「与 Qoder 官方客户端一致」结案）。判据只能是
//   **「状态有没有变」**，不能是「等了多久」。
//
// ## 判据（上游维护者在 #1220 里定的）
//
// > A queued wait whose state hasn't changed for 5 minutes (same `queueCount`,
// > `queueType` and `retryAfterSeconds` on every status ask) will end with the
// > queue's 503 + Retry-After, sent as the stream's error.
//
// ⇒ 只观测这**三个**字段；任一变化即「还在动」，重新计时。

/**
 * 「队列状态多久没变化就判定卡死」的默认阈值（毫秒）。
 *
 * ⚠️ 取 **5 分钟**（与上游维护者在 issue #1220 里定的口径一致），
 * 而不是复用 `QUEUE_MAX_ATTEMPTS` 那种次数口径 —— 卡死是**时间**现象。
 */
export const QUEUE_STALL_TIMEOUT_MS = 5 * 60_000

/**
 * 队列停滞观察器的状态（**调用方持有**，跨 attempt 复用）。
 *
 * ⚠️ 必须放在 attempt 循环**外面**：每次 attempt 新建一个就等于「永远刚重置」，
 *   判据永远不成立（这正是「假绿」的经典形态 —— 代码看着在，实际从不触发）。
 */
export interface QueueStallTracker {
  /** 上一次观察到的签名；空串 = 还没观察到任何有效状态。 */
  signature: string
  /** 该签名**首次**被观察到的时刻（ms）；`0` = 未开始计时。 */
  sinceMs: number
}

/** 新建一个观察器（尚未观察到任何状态）。 */
export function createQueueStallTracker(): QueueStallTracker {
  return { signature: '', sinceMs: 0 }
}

/**
 * 队列状态的**签名**：只取「会不会推进」的那三个字段。
 *
 * ⚠️ **不含 `modelKey` / `serviceAvailable` / `waitTime`**：前两个在卡死场景里
 *   也不变（把它们算进来只会稀释判据），`waitTime` 是**派生的倒计时**、
 *   每次轮询都可能不同 —— 一旦算进签名，卡死永远判不出来。
 *
 * ⚠️ `undefined` 与 `0` **必须区分**（用 `'~'` 占位）：`queueCount` 从
 *   `1` 变成缺失是**变化**，不能当成「还是 1」。
 */
export function queueStallSignature(info: QueueInfo | undefined): string {
  if (info === undefined) return ''
  const cell = (value: unknown): string => value === undefined ? '~' : String(value)
  return [
    cell(info.queueCount),
    cell(info.queueType),
    cell(info.retryAfterSeconds),
  ].join('|')
}

/**
 * 观察一次队列状态，返回「是否已判定卡死」。
 *
 * @param tracker 跨 attempt 持有的观察器（**本函数会就地更新它**）
 * @param info 本次响应解析出的队列信息
 * @param nowMs 当前时刻
 * @param stallTimeoutMs 阈值；**`<= 0` 表示关闭本判据**（永不判卡死）
 *
 * ## ⚠️ 三处刻意的选择
 *
 * 1. **没有队列信息 ⇒ 不累计**（并清空计时）。解析不到状态时无从判断，
 *    把它算成「和上次一样」会让一次解析失败永久污染计时。
 * 2. **`<= 0` = 关闭**，不是「立即判死」。与 `DSH_QODER_QUEUE_TIMEOUT_MS`
 *    的 `0 = 立即超时` 语义**不同**，因为本判据的用途是「兜底防黑洞」，
 *    显式关掉它应是**回到旧行为**，不该变成「每次排队立刻失败」。
 * 3. **签名变化即重新计时**（`sinceMs = nowMs`），不做「累计变化次数」——
 *    偶发一次抖动不代表队列活了，但那是理论情形；按上游口径，
 *    「只要变过就还活着」已足够，且更不会误杀正在推进的队列。
 */
export function observeQueueStall(
  tracker: QueueStallTracker,
  info: QueueInfo | undefined,
  nowMs: number,
  stallTimeoutMs: number = QUEUE_STALL_TIMEOUT_MS,
): { stalled: boolean; stalledForMs: number; signature: string } {
  const signature = queueStallSignature(info)
  if (signature.length === 0) {
    tracker.signature = ''
    tracker.sinceMs = 0
    return { stalled: false, stalledForMs: 0, signature }
  }
  if (tracker.sinceMs === 0 || signature !== tracker.signature) {
    tracker.signature = signature
    tracker.sinceMs = nowMs
    return { stalled: false, stalledForMs: 0, signature }
  }
  const stalledForMs = nowMs - tracker.sinceMs
  return {
    stalled: stallTimeoutMs > 0 && stalledForMs >= stallTimeoutMs,
    stalledForMs,
    signature,
  }
}
