/**
 * AStudio（讯飞 AstronStudio）**额度面**：`GET /xingchen-studio/points/balance`。
 *
 * ## 为什么单独一个文件
 *
 * 额度端点在**账号后端**（`agent.xfyun.cn/xingchen-studio`），与推理网关
 *（`maas-api.cn-huabei-1.xf-yun.com/v1`）**不同域、不同鉴权**：
 * 推理用 `Authorization: Bearer <modelBearerToken>`，额度只认 **Cookie 的
 * `ssoSessionId`**。⇒ 凭据里那一份 `access_token` 在这里**用不上**，
 * 本文件读的是 `sso_session_id`（缺失时如实报「未登录」，不发必然 80000 的请求）。
 *
 * ## ⚠️ 三条失败路径的用户动作**完全不同**（故必须用 `fetchBalanceDetailed`）
 *
 * 1. **会话失效**：HTTP 恒 **200** + `code=80000`「登录异常，请重新登录」⇒
 *    用户要做的是**去客户端人工重登**（唯一终态，实测无程序化续期接口，
 *    服务端 Set-Cookie 的 Max-Age=31536000 意味着一年内不会自然到期）。
 * 2. **服务不可用**：HTTP 4xx/5xx、非 JSON、其它 `flag=false` 业务码 ⇒
 *    可重试，**不得**报成「需重登」（那会让用户白重登一次）。
 * 3. **形状不认识**：`code=0` 但响应里没有 `totalBalance`（上游改了 Schema）⇒
 *    明说「未包含余额字段」。
 *
 * ⚠️ **绝不允许把「查不到」写成 0**（0 是「已用光」的语义，本仓库反复记录的
 * 缺陷形态；provider-credits.ts 文件头同样写着这条红线）。
 *
 * ## ⚠️ 为什么**不**按 HTTP 码判失效
 *
 * 实测该端点无论成功还是「未登录」都回 **200**（22 例消融），故判据只能是
 * `flag`/`code` 本体。这与上游 MAAS 的 `HTTP 502 + error.code` 是两套形态，
 * 不要复用 `classifyAstudioError` 那条推理侧的映射。
 */

import { ASTUDIO } from './astudio-product.js'
import type { AstudioProduct } from './astudio-product.js'
import {
  astudioCookieHeader,
  isAstudioSessionDeadError,
  parseAstudioEnvelope,
} from './astudio.js'
import type { AstudioCredential } from './astudio.js'
import type { ProviderBalanceDetail } from './provider-runtime.js'
import type { ClaimOutcome, CreditBalance, CreditPackage } from './credits.js'

/** 额度端点的相对路径（账号后端，接在 `product.authBaseUrl` 之后）。 */
const ASTUDIO_POINTS_BALANCE_PATH = '/points/balance'

/**
 * ★★★ **逐笔积分明细端点**（2026-12-02 真机实测新增）。
 *
 * ## 为什么需要它（本渠道此前**根本拿不到逐笔到期日**）
 *
 * `/points/balance` 只回**汇总标量** + 每池一个 `*NextExpireTime`（**下一笔**到期），
 * 于是 `buildAstudioBalance` 只能造 3 个池，每个池挂一个「最早到期」时刻。
 *
 * 后果：面板的「临期 / 短期 / 长期」三段**全部落在同一个池的同一个时刻**上 ——
 * 用户有 9 笔不同到期日的积分（12-26 到次年 02-27），却只看到一句
 * 「赠送积分 1405，12-28 到期」，另外 8 笔的到期日**完全不可见**，
 * 「临期优先」的抢救语义在这个渠道上等于失效。
 *
 * ## 端点是**从客户端网页前端逆向**得到的，不是猜的
 *
 * 客户端 `app.asar` 里的 `studio-credits` 按钮走
 * `shell.openExternal('https://agent.xfyun.cn/studio-credits')`，
 * 那个页面加载 `studio-portal/assets/index-*.js`，其中逐字写着：
 *
 * ```js
 * W3 = "/xingchen-studio/points"
 * H7 = e => Lt.get(`${W3}/details`, { params: e })
 * // 调用：H7({ ...S0(range), pageNum, pageSize, direction: 'DEBIT' | 'CREDIT' })
 * // S0(range) 产出 { startTime: 'YYYY-MM-DD HH:mm:ss', endTime: 同格式 }
 * ```
 *
 * ⇒ 本仓此前**从未请求过**这个端点。
 *
 * ## 实测响应（真机，2026-12-02）
 *
 * ```json
 * {"flag":true,"code":0,"data":{"total":9,"pageNum":1,"pageSize":100,"items":[
 *   {"assetCode":"GENERAL_POINTS","direction":"CREDIT","operation":"GRANT",
 *    "amount":100,"balanceAfter":1422,"sourceType":"ACTIVITY",
 *    "reason":"每日登录赠送","createTime":"2026-12-02T11:24:20",
 *    "expireTime":"2027-01-02T11:24:20","deductions":[]}]}}
 * ```
 *
 * `expireTime` 就是**逐笔**到期时刻 —— 这正是 `/points/balance` 给不了的那一格。
 */
const ASTUDIO_POINTS_DETAILS_PATH = '/points/details'

/**
 * 明细查询的**回看窗口**（天）。
 *
 * ⚠️ 实测边界（2026-12-02）：
 * - 365 天内正常返回；
 * - `startTime=2020-01-01` 会回 **`data: null`**（不是报错，是空壳）⇒ 窗口**有上限**。
 *
 * 取 365 而不是「最近 30 天」：积分发放是**稀疏**的（本账号 9 笔跨 3 个月），
 * 窗口太短会让「还没花完的老积分」整笔消失 ⇒ 分档凭空少一段，比查不到更糟。
 *
 * ⚠️ 但这**不是**完整账本：实测 `balanceAfter` 链存在断档
 * （`1022 → 965` 之间少了 57 分，而 DEBIT 里没有对应记录）⇒ 上游会清理早期明细。
 * ⇒ 展示层**不得**声称「这是全部历史」，只能声称「这是近一年可查的逐笔」。
 */
const ASTUDIO_POINTS_DETAILS_WINDOW_DAYS = 365

/**
 * 明细分页大小（上游 `pageSize`）。
 *
 * ⚠️ 实测该端点**单页 100 条**正常；取 100 是「一页够用」与「不触发上游分页保护」
 * 之间的取舍。真正翻页由 {@link fetchAstudioPointsDetails} 的 `maxPages` 控制。
 */
const ASTUDIO_POINTS_DETAILS_PAGE_SIZE = 100

/**
 * 最多翻几页（防御性上限）。
 *
 * 100 × 5 = 500 笔，远超真实用量（本账号一年 9 笔）。
 * ⚠️ 必须有上限：若上游某天开始回**不递减的 `total`**，无上限翻页会让面板
 * 每次刷新都打 N 次请求（`collectCreditBalances` 是**串行**的，会拖死整轮）。
 */
const ASTUDIO_POINTS_DETAILS_MAX_PAGES = 5


/**
 * 积分单位：量纲是**整数积分**（不是元、不是 token）。
 *
 * ⚠️ 上游所有数字都是**积分点**（实测 totalAmount=1200 / totalBalance=1192），
 * 展示侧不得除 100、不得做浮点折算 —— 与 accio 同为 'credit'，与 zcode 的
 * 'token' **不同**（那是刻意指明的单位，见 provider-credits.ts 的 zcode 条目）。
 */
const ASTUDIO_CREDIT_UNIT = 'credit'

/**
 * 纯读的超时兜底。
 *
 * ⚠️ 不用 `product.requestTimeoutMs`（30s 是给推理首包的）：额度是面板上的
 * 逐账号串行读数（`collectCreditBalances` 注释明确「顺序查询，避免并发触发风控」），
 * 30s 会把整轮面板拖死。8s 足够（实测该端点为轻量 GET）。
 */
const ASTUDIO_CREDITS_TIMEOUT_MS = 8_000

/** 注入替身用（单测不碰真实凭据与网络）。 */
export interface AstudioCreditsOptions {
  fetcher?: typeof fetch
  product?: AstudioProduct
  timeoutMs?: number
}

/**
 * 一条**逐笔积分明细**（`/points/details` 的 `items[]`）。
 *
 * ⚠️ 字段名用上游原文（`snake_case` 风格的上游这里是 `camelCase`），
 * 不做改名 —— 改名会让「对着上游报文排查」多一层翻译。
 */
export interface AstudioPointsDetail {
  /** `GENERAL_POINTS` / 星火池等其他 asset code。 */
  assetCode: string
  /** `'CREDIT'`（获得）或 `'DEBIT'`（消耗）。 */
  direction: 'CREDIT' | 'DEBIT' | string
  /** `GRANT` / `CONSUME` 等。 */
  operation: string
  /** 本笔积分数（恒为正数，方向由 `direction` 表达）。 */
  amount: number
  /** 本笔发生后的账户余额（上游给，用于对账/诊断）。 */
  balanceAfter: number | undefined
  /** 来源分类（`ACTIVITY` 等）；消耗记录恒 `null`。 */
  sourceType: string | undefined
  /** 人类可读说明（「每日登录赠送」/「对话（…）」）。 */
  reason: string
  /** 发生时刻（上游本地时间串，`YYYY-MM-DDTHH:mm:ss`）。 */
  createTime: string
  /**
   * ★★★ **本笔的到期时刻**（上游本地时间串）。
   *
   * - 获得记录（`CREDIT`）**恒有**；
   * - 消耗记录（`DEBIT`）恒为 `null`。
   *
   * 这就是本文件新增这个端点的**全部目的**。
   */
  expireTime: string
}

/**
 * 解析 `/points/details` 的响应体，取 `data.items[]`。
 *
 * ⚠️ **形状不认识就返回 `undefined`**（不是空数组）—— 两者语义不同：
 * - `undefined` = 「这次没读到」，调用方应**回落**到只有汇总的旧行为；
 * - `[]` = 「读到了，确实一笔都没有」。
 *
 * 把前者当后者会让面板显示「无积分」，而实际只是这个端点挂了。
 */
export function parseAstudioPointsDetails(body: unknown): AstudioPointsDetail[] | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const envelope = body as Record<string, unknown>
  /** 信封与其它积分端点同形：`{flag, code, data}`。 */
  if (envelope.flag !== true) return undefined
  const data = envelope.data
  if (typeof data !== 'object' || data === null) return undefined
  const items = (data as Record<string, unknown>).items
  if (!Array.isArray(items)) return undefined

  const out: AstudioPointsDetail[] = []
  for (const raw of items) {
    if (typeof raw !== 'object' || raw === null) continue
    const row = raw as Record<string, unknown>
    const amount = readAstudioInt(row, 'amount')
    /**
     * ⚠️ `amount` 缺失/非数字 ⇒ **跳过这一笔**而不是记 0：
     * 记 0 会让「这笔积分」在分档里凭空出现一个 0 额度的包，
     * 面板上就是一行「0 分 · 12-26 到期」的噪声。
     */
    if (amount === undefined) continue
    out.push({
      assetCode: typeof row.assetCode === 'string' ? row.assetCode : '',
      direction: typeof row.direction === 'string' ? row.direction : '',
      operation: typeof row.operation === 'string' ? row.operation : '',
      amount,
      balanceAfter: readAstudioInt(row, 'balanceAfter'),
      sourceType: typeof row.sourceType === 'string' ? row.sourceType : undefined,
      reason: typeof row.reason === 'string' ? row.reason : '',
      createTime: typeof row.createTime === 'string' ? row.createTime : '',
      expireTime: typeof row.expireTime === 'string' ? row.expireTime : '',
    })
  }
  return out
}

/**
 * 把**逐笔获得记录**折成 `CreditPackage[]`，让前端按真实到期日分档。
 *
 * ## 这是本渠道「像 buddy 系一样精细分档」的核心
 *
 * buddy 系的每个 `CreditPackage` 都带自己的 `deductionEndTime`，于是
 * `splitCreditsByExpiry` 能把它们分进「临期 / 短期 / 长期」三档。
 * 而 astudio 原先只有 3 个汇总池 ⇒ 三档退化成「按池名分」。
 *
 * ⇒ 本函数把「每一笔获得」变成**一个包**，`deductionEndTime` 用该笔的
 *   `expireTime`，于是分档就是**真实的逐笔分档**。
 *
 * ## ⚠️ 只折 `CREDIT`（获得），不折 `DEBIT`（消耗）
 *
 * 消耗记录没有 `expireTime`（恒 `null`），把它当包会造出一堆「无到期日」的
 * 假永久包。消耗的作用是**扣减**，不是「一个会过期的额度」。
 *
 * ## ⚠️ 上游 `amount` 是「这笔发了多少」，不是「这笔还剩多少」
 *
 * 这是最容易被误读的一格。实测：9 笔获得合计 1900，而余额只有 1405
 * ⇒ 差额是消耗掉的。**上游不下发「逐笔剩余」**。
 *
 * ## ⚠️⚠️ 分配方向：**FEFO —— 从最晚到期往最早到期分配**（2026-12-02 修正）
 *
 * ### 我第一版写反了
 *
 * 第一版按「从早到晚」逐笔扣满（`budget` 递减），即把缺口留在**最晚到期**那笔。
 * 那是**反的**，与 `raccoon-credits.ts` 的 `dailyPackagesOf` 记过的同一个错误同型
 * （该文件 2026-12-01 的注释逐字写着「我第一版：12-07 那批 236，其余各 300 ❌ 缺口落在最晚」）。
 *
 * ### 为什么 FEFO 必须是「从晚往早分」
 *
 * FEFO 的含义是「**最早到期的先被消耗**」⇒ 消耗过的额度**集中在最早那几笔**，
 * 而剩余额度**集中在最晚那几笔**。
 *
 * 所以正确的做法是：**先把剩余额度从最晚那笔开始往回填满**，
 * 填到哪笔预算不够了，**缺口就落在那一笔**（也就是最早到期的那几笔之一）。
 *
 * ```
 * 3 批各 100、剩余 250（缺口 50）
 *   正确（FEFO）：最早那批 50，中间 100，最晚 100   ← 缺口落在最早
 *   第一版：      最早 100，中间 100，最晚 50       ← ❌ 缺口落在最晚
 * ```
 *
 * ### ⚠️ 方向写反的后果不是「数字小 50」，而是**紧急度信号被倒置**
 *
 * 最该抢救的那批（最早到期）显示满额，最不急的反而显示不足
 * ⇒ 用户会优先去用**错的**批次。这是本仓最恨的「显示与真实相反」形态。
 *
 * 实测佐证（本渠道自己的数据）：`balanceAfter` 链在
 * `2026-11-27T00:02` 那笔之后从 `1022` 掉到 `965`（少了 57 分），
 * 而它**正是最早到期的批次之一** ⇒ 早期批次确实先被消耗。
 *
 * @param details - `/points/details` 的 items（两个方向都要传，消耗用于算总预算）
 * @param totalRemaining - `/points/balance` 的 `totalBalance`（**权威**剩余总额）
 * @param now - 当前时刻（注入以便单测）
 */
export function buildAstudioPackagesFromDetails(
  details: readonly AstudioPointsDetail[],
  totalRemaining: number,
  now: number = Date.now(),
): CreditPackage[] {
  /**
   * ⚠️ 只取 `GENERAL_POINTS`：星火积分是**独立池**（不参与主池合计，
   * 见 `buildAstudioBalance` 的既有口径）⇒ 把它的逐笔混进来会让
   * 「逐包之和 = totalBalance」这条自洽关系被打破。
   */
  const grants = details.filter(
    (d) => d.direction === 'CREDIT' && d.amount > 0 && d.assetCode === 'GENERAL_POINTS',
  )
  if (grants.length === 0) return []

  /** 按到期日升序（无到期日的排最后 —— 它们不是「永久」，只是「不知道」）。 */
  const ordered = [...grants].sort((a, b) => {
    const am = astudioDetailTimeMs(a.expireTime)
    const bm = astudioDetailTimeMs(b.expireTime)
    if (am === undefined && bm === undefined) return 0
    if (am === undefined) return 1
    if (bm === undefined) return -1
    return am - bm
  })

  /**
   * ⚠️ 已过期的笔**不计入**：它们的 `expireTime` 早于 `now`，
   * 上游却仍留在明细里（实测窗口是 365 天）⇒ 直接计入会虚增总额。
   */
  const live = ordered.filter((grant) => {
    const endMs = astudioDetailTimeMs(grant.expireTime)
    return endMs === undefined || endMs > now
  })

  /**
   * ★★★ **FEFO 分配：从「最晚到期」往「最早到期」填满**（见上方函数注释）。
   *
   * `taken[i]` = 第 `i` 笔（升序下标）分到的剩余额度。
   *
   * ⚠️ 用**下标**记账而不是用 `expireTime` 当键：同一秒发放的多笔可能
   * 到期时刻完全相同（实测 11-26 那批有三笔），拿时刻当键会互相覆盖。
   */
  let budget = Math.max(0, Math.trunc(totalRemaining))
  const taken = new Array<number>(live.length).fill(0)
  for (let i = live.length - 1; i >= 0; i -= 1) {
    if (budget <= 0) break
    const grant = live[i]!
    const take = Math.min(grant.amount, budget)
    budget -= take
    taken[i] = take
  }

  const out: CreditPackage[] = []
  for (let i = 0; i < live.length; i += 1) {
    const grant = live[i]!
    const take = taken[i]!
    if (take <= 0) continue
    const endMs = astudioDetailTimeMs(grant.expireTime)
    const expiredTime = grant.expireTime
    const label = grant.reason.length > 0 ? grant.reason : '积分'
    out.push({
      name: label,
      unit: ASTUDIO_CREDIT_UNIT,
      remaining: take,
      /**
       * ⚠️ `total` 填 `amount`（这笔当初发了多少），**不填 `take`**：
       * `take` 是「按预算分配后剩多少」，拿它当分母会让面板出现
       * `30/30` 这种「分母跟着余额跑」的假读数（本仓 `totalKnown` 那条注释
       * 记过同型缺陷）。
       */
      total: grant.amount,
      totalKnown: true,
      used: Math.max(0, grant.amount - take),
      active: take > 0,
      /** 上游不给周期概念（额度按笔发放、按笔到期）⇒ 留空而不是编造。 */
      cycleStartTime: grant.createTime,
      cycleEndTime: '',
      expiredTime,
      /**
       * ★ 分档**只认**这个字段（`credit-expiry.js` 的 `packageExpiryMs`：
       * `deductionEndTime` 优先，`expiredTime` 兜底）。
       * 两者都给：`expiredTime` 供 tooltip 原样显示，`deductionEndTime` 供分档。
       */
      ...(endMs === undefined ? {} : { deductionEndTime: endMs }),
      /**
       * ⚠️ 解析不出到期时刻 ⇒ 置 `expiryUnknown`（**不是**当永久）。
       * 本仓红线 IKTLMX：「拿不到日期」不等于「永不到期」。
       */
      ...(endMs === undefined ? { expiryUnknown: true } : {}),
    })
  }

  /**
   * ⚠️ **预算没分完**（明细不全 / 有更早的发放不在窗口内）⇒ 把差额补成一个
   * 「到期未知」包，而不是丢掉。
   *
   * 丢掉会让「逐包之和 < totalBalance」⇒ 面板总额与明细对不上，
   * 而用户看到的「少了一截」会以为是插件算错了。
   */
  if (budget > 0) {
    out.push({
      name: '积分（明细未覆盖部分）',
      unit: ASTUDIO_CREDIT_UNIT,
      remaining: budget,
      total: budget,
      totalKnown: false,
      used: 0,
      active: true,
      cycleStartTime: '',
      cycleEndTime: '',
      expiredTime: '',
      expiryUnknown: true,
    })
  }
  return out
}

/**
 * 把明细里的**本地时间串**折算成毫秒。
 *
 * 与 `astudioLocalTimeMs` 同一条判据（`replace(' ', 'T')` 后 `Date.parse`），
 * 但入参是**裸字符串**而不是 `Record` —— 明细里的时间在 `items[]` 的
 * `expireTime` / `createTime` 上，不是信封字段。
 *
 * ⚠️ 解析不出来返回 `undefined`，**绝不编造时刻**（本仓红线）。
 */
function astudioDetailTimeMs(raw: string): number | undefined {
  if (raw.length === 0) return undefined
  const ms = Date.parse(raw.replace(' ', 'T'))
  return Number.isFinite(ms) ? ms : undefined
}


/** 安全读整数：非有限数 / 非数字一律 `undefined`（**不回落 0**）。 */
function readAstudioInt(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key]
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : undefined
}

/** 安全读「本地时间字符串」；空串与非字符串都算「没有」。 */
function readAstudioLocalTime(source: Record<string, unknown>, key: string): string {
  const value = source[key]
  return typeof value === 'string' ? value : ''
}

/**
 * 把 `*NextExpireTime` 的**不带时区本地时间串**折算成毫秒时间戳。
 *
 * ## 为什么先 `replace(' ', 'T')` 再 `Date.parse`（⚠️ 已按实测订正 2026-10-21）
 *
 * 实测上游下发的是 `"2026-11-20T01:50:14"`（无 `Z`、无 `+08:00`）。ES 规范对这种
 * **仅日期时间**形式（`date-time`，无偏移）的解析是「按**本地时区**解释」。
 * 而空格分隔的 `"2026-11-20 01:50:14"` **不在**规范保证的三种格式内
 *（ISO / `toString` / `toUTCString`）⇒ 属**实现自定义**，`Date.parse` **允许**
 * 返回 `NaN`（规范明确写了「鼓励但不要求」支持其它格式）。
 *
 * ⇒ 先 `replace(' ', 'T')` 把它收进**有保证**的形式，两条输入形态走同一条判据。
 *
 * ⚠️⚠️ **但必须如实说明：这行在当前 V8 上是「冗余」的**（2026-10-21 审计实测）。
 *    本机 Node 26 / V8 对空格形态**非常宽容**，甚至多空格也认：
 *    ```
 *    Date.parse('2026-11-20 01:50:14')  === Date.parse('2026-11-20T01:50:14')  // true
 *    Date.parse('2026-11-20  01:50:14') === 同上                              // true
 *    ```
 *    ⇒ 把它删掉，**本机全部 109 条相关用例仍然全绿** —— 这是**实测无牙**，
 *    已如实登记，**不为它编一条恒真的用例**（本仓库红线）。
 *    保留这行的理由是**规范保证**而非「当前引擎会坏」：换引擎（JSC / SpiderMonkey）
 *    或 V8 收紧解析时，空格形态会静默变 `NaN` ⇒ 该包**静默落永久桶** ⇒
 *    永久锁对它失效。这是一条**前向防御**，不是现存缺陷的修复。
 *
 *    ⇒ 守卫只能是「两形态给出**相同毫秒**」这个**契约**断言
 *    （`astudio-lock-wiring.spec.ts` 的「空格形态与 T 形态给出相同的毫秒」），
 *    它锁的是「两条形态必须等价」这件事，**不锁 `replace` 这一行本身**。
 *
 * ⚠️ **解析不出来就返回 `undefined`，绝不编造一个时刻**（本仓库红线）。
 *   上游若改成带偏移的 ISO（`...Z`），`Date.parse` 同样能认，无需改动。
 *
 * ## ⚠️⚠️ **未验证项（如实登记，2026-10-21 合并审计）**：服务端到底是哪个时区
 *
 * 上面「按本地时区解释」那条**只对了一半**：它决定了**我们**怎么解释这个串，
 * 但**没有**证明「本机时区 == 服务端时区」。而这两者不必然相同：
 *
 * - 实测样本 `"2026-11-20T01:50:14"` 是**在哪台机器、哪个时区**采的 ——
 *   `aggregate-expiry.ts` / `aggregate-adapter.ts` / `src/index.ts` 三处注释
 *   都只抄了这个串，**没有任何一处记录采集时的机器时区**；
 * - `tests/e2e/astudio-popups-probe.e2e.spec.ts` 只 `console.log` 原始报文，
 *   **不校验**时区，也没有拿官方客户端显示的到期日做对照。
 *
 * ⇒ 如果服务端固定按 **UTC+8** 下发本地时间，而用户机器在 UTC+0，那么这里
 *   算出的时刻会**整体偏移 8 小时**。后果是「临期 / 长期」的分档边界移动
 *   （15 天窗口的判据在整天粒度上仍然成立，但**倒计时显示**会差 8 小时）。
 *
 * **为什么现在不改**：没有任何一条实测证据能确定服务端时区。三种候选做法
 *（按本机 / 固定 +08:00 / 要求上游带偏移）**都是猜**，而本仓库红线是
 *「绝不编造」。故**保持既有行为（按本机时区）并把未验证如实登记在这里**，
 * 由后续真机取证决定（取证方式：同一账号同时看官方客户端面板显示的到期日
 * 与本函数算出的日期，且**在两台不同时区的机器上各做一次**）。
 *
 * ⚠️ 不要因为「看起来对」就把这条注释删掉 —— 它记录的是**证据强度**，
 *   不是实现细节。本仓库对「结构上可达、零实测」的项一律这样标注。
 */
function astudioLocalTimeMs(source: Record<string, unknown>, key: string): number | undefined {
  const raw = readAstudioLocalTime(source, key)
  if (raw.length === 0) return undefined
  const ms = Date.parse(raw.replace(' ', 'T'))
  return Number.isFinite(ms) && ms > 0 ? ms : undefined
}

/** 上游文案可能不在 `message` 而在 `desc` —— 由 parseAstudioEnvelope 归一，这里只兜底。 */
function failDetail(error: string): ProviderBalanceDetail {
  return { balance: null, error }
}

/**
 * 把 `points/balance` 的 data 映射成 `CreditBalance`。
 *
 * ## 口径（与客户端一致，用户可与官方面板逐数核对）
 *
 * - `total` = 上游**权威**字段 `totalBalance`（主池可用合计），**不是**逐包求和。
 *   实测 `totalBalance === activityBalance`（1192），而 `totalAmount - totalBalance = 8`
 *   正是已消耗 —— 用求和会在星火池在场时凭空多出 5000。
 * - `packages` 按**来源四分法**分桶（member / buy / activity，均为**主池**），
 *   星火池作为**最后一个**条目并如实标注「独立池，不参与主池合计」。
 *   ⚠️ 这是刻意与 zcode 的「`total` 必须等于逐包之和」**不同**的口径：本渠道
 *   服务端本身就给了两个互不相通的池，压成一个数才是撒谎。
 *   ⇒ 面板若按「逐包之和」显示总额会偏大；接线时若需要严格自洽，可以把星火条目
 *     移出 `packages` 并在 `extra` 里给短标签，但那需要扩 `RpcCreditsBalanceExtra`
 *     （现只有 `accountTier`），属接口扩张，**本轮不做**。
 * - `expiredTotal` = 0：上游**不下发**失效额度（无独立 frozen 字段、也不回已失效桶），
 *   如实为 0 并在此注明「不是估算出来的 0」。
 *
 * ⚠️ `spark*` 六项在官方 Schema 里是 **optional** ⇒ 老响应可能整个缺席，
 * 缺席时**不生成**该条目（生成一个 `remaining: 0` 的星火包会让用户以为星火没了）。
 */
export function buildAstudioBalance(data: Record<string, unknown>): CreditBalance | null {
  const total = readAstudioInt(data, 'totalBalance')
  if (total === undefined) return null // 形状不认识 ⇒ 调用侧报「未包含余额字段」，不编造 0
  const totalAmount = readAstudioInt(data, 'totalAmount')

  const packages: CreditPackage[] = []
  const used = totalAmount !== undefined ? Math.max(0, totalAmount - total) : 0

  const pushPool = (
    name: string,
    totalKey: string,
    balanceKey: string,
    expireKey: string,
  ): void => {
    const remaining = readAstudioInt(data, balanceKey)
    if (remaining === undefined) return // 该池不下发 ⇒ 不臆造条目
    const poolTotal = readAstudioInt(data, totalKey) ?? remaining
    const expiredTime = readAstudioLocalTime(data, expireKey)
    // ⚠️ `expiredTime` 是**字符串**，而客户端的 `splitCreditsByExpiry` 只认
    //    `deductionEndTime`（毫秒数）—— 缺它就会把整个池算成「永久积分」。
    //    两者都给：`expiredTime` 供 tooltip 原样显示，`deductionEndTime` 供分档。
    const deductionEndTime = astudioLocalTimeMs(data, expireKey)
    packages.push({
      name,
      unit: ASTUDIO_CREDIT_UNIT,
      remaining,
      total: poolTotal,
      used: Math.max(0, poolTotal - remaining),
      active: remaining > 0,
      // 上游不给周期概念（额度按来源发放、按活动到期），起止留空而不是编造。
      cycleStartTime: '',
      cycleEndTime: '',
      // ⚠️ `*NextExpireTime` **不在官方 Schema 内**（Effect.Struct 会裁未知字段），
      // 且是**不带时区的本地时间串** ⇒ `expiredTime` 原样透出（展示用），
      // 数学比较统一走 `deductionEndTime`（上面的归一化值）。
      expiredTime,
      ...(deductionEndTime === undefined ? {} : { deductionEndTime }),
    })
  }

  pushPool('会员积分', 'memberTotal', 'memberBalance', 'memberNextExpireTime')
  pushPool('购买积分', 'buyTotal', 'buyBalance', 'buyNextExpireTime')
  pushPool('赠送积分', 'activityTotal', 'activityBalance', 'activityNextExpireTime')

  const sparkBalance = readAstudioInt(data, 'sparkTotalBalance')
  if (sparkBalance !== undefined) {
    const sparkTotal = readAstudioInt(data, 'sparkTotalAmount') ?? sparkBalance
    const sparkDeductionEndTime = astudioLocalTimeMs(data, 'sparkNextExpireTime')
    packages.push({
      name: '星火积分（独立池，不参与主池合计）',
      unit: ASTUDIO_CREDIT_UNIT,
      remaining: sparkBalance,
      total: sparkTotal,
      used: Math.max(0, sparkTotal - sparkBalance),
      active: sparkBalance > 0,
      cycleStartTime: '',
      cycleEndTime: '',
      expiredTime: readAstudioLocalTime(data, 'sparkNextExpireTime'),
      ...(sparkDeductionEndTime === undefined ? {} : { deductionEndTime: sparkDeductionEndTime }),
    })
  }

  // 上游只给了合计、一个池都没下发时补一个条目，否则面板拿到空列表连总额都不显示
  //（与 accio / raccoon 同取舍）。
  if (packages.length === 0) {
    packages.push({
      name: '可用积分',
      unit: ASTUDIO_CREDIT_UNIT,
      remaining: total,
      total: totalAmount ?? total,
      used,
      active: total > 0,
      cycleStartTime: '',
      cycleEndTime: '',
      expiredTime: '',
    })
  }

  return { total, packages, expiredTotal: 0 }
}

/**
 * 拉一次**逐笔积分明细**（`/points/details`，两个方向都拉）。
 *
 * ## 为什么两个方向都要
 *
 * `CREDIT` 是「每一笔获得」—— 分档用它；
 * `DEBIT` 是「每一笔消耗」—— 本函数**只用于对账/诊断**，不进分档
 * （消耗没有 `expireTime`，当包会造出假永久，见 `buildAstudioPackagesFromDetails`）。
 *
 * ⚠️ 但**必须拉**：`totalRemaining` 是权威剩余，而获得总额是「当初发了多少」
 * ⇒ 两者的差额只有消耗能解释。不拉 DEBIT 会让「明细未覆盖部分」那个兜底包
 * 恒为非零（用户会看到一行莫名其妙的「积分（明细未覆盖部分）」）。
 *
 * ## 失败一律返回 `undefined`（**不抛**）
 *
 * 明细是**增强**而不是必需：它挂了，调用方应回落到只有汇总的旧行为，
 * 而不是让整个积分查询失败（那样用户连总额都看不到）。
 *
 * ⚠️ 也**不返回 `[]`**：`[]` 会被读成「确实一笔都没有」。
 */
export async function fetchAstudioPointsDetails(
  credential: AstudioCredential,
  options: AstudioCreditsOptions = {},
): Promise<AstudioPointsDetail[] | undefined> {
  const fetcher = options.fetcher ?? fetch
  const product = options.product ?? ASTUDIO
  const timeoutMs = options.timeoutMs ?? ASTUDIO_CREDITS_TIMEOUT_MS
  const baseUrl = (product.authBaseUrl ?? '').replace(/\/+$/, '')
  if (baseUrl.length === 0) return undefined
  const cookie = astudioCookieHeader(credential)
  if (cookie.length === 0) return undefined

  /**
   * ⚠️ 时间格式必须是 `YYYY-MM-DD HH:mm:ss`（**空格分隔、无时区**）。
   * 这是从客户端 `studio-portal` 的 `W7()` 逐字抄来的；换成 ISO（带 `T`）
   * 实测未被验证过 —— 别"顺手规范化"。
   */
  const end = new Date()
  const start = new Date(end.getTime() - ASTUDIO_POINTS_DETAILS_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  const fmt = (d: Date): string => {
    const p = (n: number): string => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
      + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  }

  const collected: AstudioPointsDetail[] = []
  for (const direction of ['CREDIT', 'DEBIT'] as const) {
    for (let page = 1; page <= ASTUDIO_POINTS_DETAILS_MAX_PAGES; page += 1) {
      const query = new URLSearchParams({
        startTime: fmt(start),
        endTime: fmt(end),
        pageNum: String(page),
        pageSize: String(ASTUDIO_POINTS_DETAILS_PAGE_SIZE),
        direction,
      })
      let text: string
      try {
        const response = await fetcher(`${baseUrl}${ASTUDIO_POINTS_DETAILS_PATH}?${query.toString()}`, {
          method: 'GET',
          headers: { Accept: 'application/json', Cookie: cookie },
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (!response.ok) return undefined
        text = await response.text()
      } catch {
        return undefined
      }
      let body: unknown
      try {
        body = JSON.parse(text) as unknown
      } catch {
        return undefined
      }
      const items = parseAstudioPointsDetails(body)
      if (items === undefined) return undefined
      collected.push(...items)
      /**
       * ⚠️ 停止条件用「本页不满」而不是「`total` 已收够」：
       * `total` 是上游口径的笔数，与 `items.length` 未必严格一致
       * （实测一致，但不该赌）。「本页不满一页」是**结构上**可靠的终止判据。
       */
      if (items.length < ASTUDIO_POINTS_DETAILS_PAGE_SIZE) break
    }
  }
  return collected
}

/**
 * 查一次 AStudio 积分余额（**带原因**）。
 *
 * 判据阶梯（顺序**不可**调换，理由逐条）：
 * ① 本地就能判定的「没有会话 Cookie」⇒ 直接报未登录，**不发**一个必然 80000 的请求；
 * ② 传输层失败 / 非 2xx / 非 JSON ⇒ 「额度服务不可用（可重试）」；
 * ③ `flag=false`（HTTP 仍是 200）⇒ 用 `isAstudioSessionDeadError(code, 文案)` 分流
 *    「需人工重新登录」与「可重试」；
 * ④ `code=0` 但没有 `totalBalance` ⇒ 「响应未包含余额字段」。
 *
 * ⚠️ ③ 的终态判据**只此一份**（复用 `astudio.ts` 的 `isAstudioSessionDeadError`），
 * 本文件**不再抄一份业务码集合** —— 同一语义两套判据是本仓库的红线。
 * 该判据依赖 `src/astudio-product.ts` 的 `ASTUDIO_SESSION_DEAD_CODES` **含 80000**
 *（本轮实测已在盘：`new Set([1002, 1005, 80000])`）；否则「需重登」会退化成
 * 只靠服务端中文文案正则兜底、每轮白撞一次的可重试。
 */
export async function fetchAstudioBalanceDetailed(
  credential: AstudioCredential,
  options: AstudioCreditsOptions = {},
): Promise<ProviderBalanceDetail> {
  const fetcher = options.fetcher ?? fetch
  const product = options.product ?? ASTUDIO
  const timeoutMs = options.timeoutMs ?? ASTUDIO_CREDITS_TIMEOUT_MS

  const baseUrl = (product.authBaseUrl ?? '').replace(/\/+$/, '')
  if (baseUrl.length === 0) return failDetail('额度服务不可用（未配置账号后端地址）')

  // ⚠️⚠️ **先判凭据本身**（2026-10-20 用户报障）：账号条目在、但凭据读不到时
  //    `credential` 会是 `undefined`（调用方用 `as AstudioCredential` 硬转，运行时不拦）
  //    ⇒ `astudioCookieHeader(undefined)` **解引用崩**，而 TypeError 的消息
  //    （`Cannot read properties of undefined (reading '…')`）会被上层当成
  //    **余额文案**原样展示给用户（图 2 实测症状：积分行显示 `Cannot read properties of unde…`）。
  //    ⇒ 这里必须归成**可读失败**。判据放在本函数入口（一处）而不是各调用点 ——
  //    调用点只知道「要查余额」，不知道凭据该长什么样。
  const raw = credential as AstudioCredential | null | undefined
  if (raw === null || raw === undefined || typeof raw !== 'object') {
    return failDetail('未登录 AStudio（账号凭据缺失或读不到），请删除该账号后重新登录')
  }

  // ① 额度面只认 Cookie 的 ssoSessionId；没有它就没有任何可发的请求。
  const cookie = astudioCookieHeader(credential)
  if (cookie.length === 0) {
    return failDetail('未登录 AStudio（缺少登录会话 Cookie），请在 AStudio 客户端重新登录')
  }

  let response: Response
  let text: string
  try {
    response = await fetcher(`${baseUrl}${ASTUDIO_POINTS_BALANCE_PATH}`, {
      method: 'GET',
      headers: { Accept: 'application/json', Cookie: cookie },
      signal: AbortSignal.timeout(timeoutMs),
    })
    text = await response.text()
  } catch (error) {
    return failDetail(`额度服务不可用（网络异常）：${error instanceof Error ? error.message : String(error)}`)
  }

  // ② 实测正常与「未登录」都回 200；非 2xx 只可能是网关/服务端故障 ⇒ 可重试，
  //    **不得**报成需重登。
  if (!response.ok) {
    return failDetail(`额度服务不可用（HTTP ${String(response.status)}）`)
  }

  let body: unknown
  try {
    body = JSON.parse(text) as unknown
  } catch {
    return failDetail('额度服务不可用（响应不是 JSON）')
  }

  const envelope = parseAstudioEnvelope(body)
  if (!envelope.ok) {
    // ③ 终态 vs 可重试 —— 全部走那**一份**判据。
    if (isAstudioSessionDeadError(envelope.code, envelope.message)) {
      return failDetail('AStudio 登录会话已失效，需在 AStudio 客户端人工重新登录（微信扫码）')
    }
    return failDetail(`积分查询失败：${envelope.message}`)
  }

  const balance = buildAstudioBalance(envelope.data)
  if (balance === null) {
    // ④ 查询「成功」但形状不认识 ⇒ 仍然不编造 0。
    return failDetail('积分查询失败：响应未包含余额字段')
  }
  /**
   * ★★★ **逐笔明细增强**（2026-12-02）。
   *
   * `/points/balance` 只给汇总 + 每池一个「下一笔到期」⇒ 分档退化成「按池名」。
   * 拿到 `/points/details` 之后，每一笔获得都成为一个独立 `CreditPackage`
   * （带**自己的** `deductionEndTime`），前端 `splitCreditsByExpiry` 于是能
   * 按**真实到期日**分档 —— 与 buddy 系同构。
   *
   * ## ⚠️ 失败静默回落（不报错、不改 `total`）
   *
   * 明细是**增强**：它挂了就用原来那 3 个汇总池，用户仍能看到总额。
   * 反过来（让整次查询失败）会让「明细端点抖动 ⇒ 积分面板整块空」——
   * 那比少几档严重得多。
   *
   * ## ⚠️ 只在**有余额**时才拉明细
   *
   * `total === 0` 时逐笔明细毫无信息量（没有额度可分档），却要多打 2 个请求。
   * 而 `collectCreditBalances` 是**串行**的（该函数的注释明确「顺序查询」）
   * ⇒ 每个账号多 2 次往返会明显拖慢整轮面板。
   */
  if (balance.total > 0) {
    const details = await fetchAstudioPointsDetails(credential, options)
    if (details !== undefined && details.length > 0) {
      const perGrant = buildAstudioPackagesFromDetails(details, balance.total)
      /**
       * ⚠️ 只有**真的分出来了**才替换：`perGrant` 为空说明明细里没有可用的
       * `CREDIT` 记录（形状变了 / 全是星火池）⇒ 保留原来的汇总池，
       * 否则面板会变成「有总额、零个包」。
       */
      if (perGrant.length > 0) {
        /**
         * 星火池**必须保留**：它是独立池、不参与主池合计，
         * 而 `buildAstudioPackagesFromDetails` 刻意只折 `GENERAL_POINTS`。
         * 丢掉它会让「星火积分」整块从面板消失（用户以为被清零了）。
         */
        const spark = balance.packages.filter((p) => p.name.startsWith('星火积分'))
        return { balance: { ...balance, packages: [...perGrant, ...spark] } }
      }
    }
  }
  return { balance }
}

/**
 * 供 `BuddyBalanceSelector` 用的 `fetchBalance`（**丢失原因**的薄封装）。
 *
 * ## 为什么需要它
 *
 * `BuddyBalanceSelector` 的 `deps.fetchBalance` 契约是
 * `(credential, product) => Promise<CreditBalance | null>` —— 只回余额、不回原因
 * （分档逻辑对「为什么查不到」不感兴趣，一律归入最后一档）。
 * 而本文件的权威入口 {@link fetchAstudioBalanceDetailed} 回的是
 * `{ balance, error? }`，故这里把它**压平成 null**。
 *
 * ⚠️ **失败原因不要在这里丢掉就完事**：`fetchAstudioBalanceDetailed` 的三条失败
 * 路径（会话失效 / 服务不可用 / 形状不认识）对用户动作完全不同。选号器这条路上
 * 确实只需要 null（它会把该号归入「查不到」档，其他号继续用）；但面板上
 * 直接展示余额时走的仍是 `fetchAstudioBalanceDetailed`，原因在那里保留。
 *
 * ⚠️ **不要在本函数里再写一份失败分类**：那是 `fetchAstudioBalanceDetailed` 的职责，
 * 两处各写一遍必然漂移（本仓库红线）。
 */
export async function fetchAstudioCreditBalance(
  credential: AstudioCredential,
  product?: AstudioProduct,
): Promise<CreditBalance | null> {
  const result = await fetchAstudioBalanceDetailed(
    credential,
    product === undefined ? {} : { product },
  )
  return result.balance
}

// ── 每日奖励 / 签到能力 ──

/** 待处理弹窗查询端点（每日奖励等）。 */
export const ASTUDIO_CLIENT_POPUPS_PENDING_PATH = '/client-popups/pending'
/** 弹窗完成/领取端点。 */
export const ASTUDIO_CLIENT_POPUPS_COMPLETE_PATH = '/client-popups/complete'
/** 每日奖励弹窗类型标识。 */
export const ASTUDIO_POPUP_TYPE_DAILY_REWARD = 'DAILY_REWARD_DIALOG'
/** 新用户礼包弹窗类型标识。 */
export const ASTUDIO_POPUP_TYPE_NEW_USER = 'NEW_USER_DIALOG'

/** 可领取的福利弹窗类型列表。 */
export const ASTUDIO_CLAIMABLE_POPUP_TYPES = [
  ASTUDIO_POPUP_TYPE_DAILY_REWARD,
  ASTUDIO_POPUP_TYPE_NEW_USER,
] as const

/**
 * 取弹窗的**类型**标识（`ASTUDIO_CLAIMABLE_POPUP_TYPES` 的判据入口）。
 *
 * ## ⚠️⚠️ 真实字段是 `componentType`，**不是** `type`（2026-10-20 真机取证）
 *
 * 实测响应（`tests/e2e/astudio-popups-probe.e2e.spec.ts` 只读探针）：
 * ```
 * data: [{ popupId: 3, popupCode: 'DAILY_LOGIN_REWARD_V1', popupType: 'BANNER',
 *          componentType: 'DAILY_REWARD_DIALOG', priority: 100, instanceKey: '…',
 *          payload: { confirmText, title, content } }]
 * ```
 * 客户端自己也读 `componentType`（asar 证据：`Mc[popup.componentType]` 用于排序）。
 *
 * ⇒ 原实现读 `record.type`，而**响应里没有这个键** ⇒ `String(record.type ?? '')`
 *    恒为 `''` ⇒ **一个可领弹窗都识别不出来** ⇒ 直接走 `already-claimed`
 *    ⇒ 界面显示「今天已领取」而**积分一动不动**（用户 2026-10-20 报障的根因：
 *    客户端里明明写着「限时每日福利 · 今日可领 100 积分」，插件却说已领过）。
 *
 * ⚠️ 仍**兼容** `type`（防御上游换字段名或存在第二种形态），但**优先** `componentType`。
 * ⚠️ 只此一份实现：三个调用点（`extractAstudioClaimablePopups` 的两个分支 +
 *    `astudioClaimablePopups`）原先各写一遍 `record.type`，抄三遍就是三处一起错。
 */
function astudioPopupTypeOf(record: Record<string, unknown>): string {
  return String(record.componentType ?? record.type ?? '')
}

/** 领取弹窗数据结构（每日奖励或新用户礼包）。 */
export interface AstudioClaimablePopup {
  popupId: number
  instanceKey: string
  type: string
  payload?: {
    points?: string | number
    [key: string]: unknown
  }
}

/** 每日签到弹窗数据结构（兼容别名）。 */
export type AstudioDailyRewardPopup = AstudioClaimablePopup

function extractRecordPayload(record: Record<string, unknown>): Record<string, unknown> | undefined {
  if (typeof record.payload === 'object' && record.payload !== null) {
    return record.payload as Record<string, unknown>
  }
  if (typeof record.content === 'object' && record.content !== null) {
    return record.content as Record<string, unknown>
  }
  if (typeof record.content === 'string') {
    try {
      const parsed = JSON.parse(record.content)
      if (typeof parsed === 'object' && parsed !== null) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // 忽略非 JSON
    }
  }
  return undefined
}

/**
 * 解析弹窗或完成响应中的积分数值。
 * 支持字符串数字 "10"、数值 10 等形式。
 */
export function parseAstudioPopupPoints(payload: unknown): number {
  if (typeof payload === 'number' && Number.isFinite(payload) && payload >= 0) {
    return Math.floor(payload)
  }
  if (typeof payload === 'string') {
    const trimmed = payload.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed)
        const pts = parseAstudioPopupPoints(parsed)
        if (pts > 0) return pts
      } catch {
        // 回退
      }
    }
    const parsed = parseInt(trimmed, 10)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
  }
  if (typeof payload === 'object' && payload !== null) {
    const record = payload as Record<string, unknown>
    if ('points' in record) {
      return parseAstudioPopupPoints(record.points)
    }
    if ('credit' in record) {
      return parseAstudioPopupPoints(record.credit)
    }
    if ('rewardPoints' in record) {
      return parseAstudioPopupPoints(record.rewardPoints)
    }
    if ('reward_points' in record) {
      return parseAstudioPopupPoints(record.reward_points)
    }
  }
  return 0
}

/**
 * 解析待领取每日签到弹窗列表中的目标项。
 */
export function extractAstudioDailyRewardPopup(data: unknown): AstudioDailyRewardPopup | undefined {
  if (!Array.isArray(data)) return undefined
  for (const item of data) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    if (astudioPopupTypeOf(record) === ASTUDIO_POPUP_TYPE_DAILY_REWARD) {
      const rawId = record.popupId
      const popupId = typeof rawId === 'number' ? rawId : parseInt(String(rawId), 10)
      if (Number.isFinite(popupId)) {
        return {
          popupId,
          instanceKey: typeof record.instanceKey === 'string' ? record.instanceKey : '',
          type: ASTUDIO_POPUP_TYPE_DAILY_REWARD,
          payload: extractRecordPayload(record),
        }
      }
    }
  }
  return undefined
}

/**
 * 解析待领取新用户礼包弹窗（NEW_USER_DIALOG）。
 */
export function extractAstudioNewUserPopup(data: unknown): AstudioClaimablePopup | undefined {
  if (!Array.isArray(data)) return undefined
  for (const item of data) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    if (astudioPopupTypeOf(record) === ASTUDIO_POPUP_TYPE_NEW_USER) {
      const rawId = record.popupId
      const popupId = typeof rawId === 'number' ? rawId : parseInt(String(rawId), 10)
      if (Number.isFinite(popupId)) {
        return {
          popupId,
          instanceKey: typeof record.instanceKey === 'string' ? record.instanceKey : '',
          type: ASTUDIO_POPUP_TYPE_NEW_USER,
          payload: extractRecordPayload(record),
        }
      }
    }
  }
  return undefined
}

/**
 * 提取所有可领取的福利弹窗（包含每日签到与新用户礼包）。
 */
export function extractAstudioClaimablePopups(data: unknown): AstudioClaimablePopup[] {
  if (!Array.isArray(data)) return []
  const result: AstudioClaimablePopup[] = []
  const seenIds = new Set<number>()
  for (const item of data) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    const type = astudioPopupTypeOf(record)
    if (type === ASTUDIO_POPUP_TYPE_DAILY_REWARD || type === ASTUDIO_POPUP_TYPE_NEW_USER) {
      const rawId = record.popupId
      const popupId = typeof rawId === 'number' ? rawId : parseInt(String(rawId), 10)
      if (Number.isFinite(popupId) && !seenIds.has(popupId)) {
        seenIds.add(popupId)
        result.push({
          popupId,
          instanceKey: typeof record.instanceKey === 'string' ? record.instanceKey : '',
          type,
          payload: extractRecordPayload(record),
        })
      }
    }
  }
  return result
}

/**
 * 执行 AStudio 每日签到领取（claimDaily）。
 *
 * 对接：
 * 1. GET /client-popups/pending 查询待领取的 DAILY_REWARD_DIALOG 弹窗；
 *    若无弹窗或无 DAILY_REWARD_DIALOG，返回 already-claimed；
 * 2. POST /client-popups/complete 提交 popupId 与 instanceKey 领取积分；
 * 3. 终态鉴权失败（code 80000）返回 failed 并提示人工重登。
 */
export async function claimAstudioDailyReward(
  credential: AstudioCredential,
  options: AstudioCreditsOptions = {},
): Promise<ClaimOutcome> {
  const fetcher = options.fetcher ?? fetch
  const timeoutMs = options.timeoutMs ?? ASTUDIO_CREDITS_TIMEOUT_MS
  const product = options.product ?? ASTUDIO
  const baseUrl = (product.authBaseUrl ?? '').replace(/\/+$/, '')

  const cookie = astudioCookieHeader(credential)
  if (cookie.length === 0) {
    return {
      kind: 'failed',
      code: 80000,
      message: '未登录 AStudio（缺少登录会话 Cookie），请在 AStudio 客户端重新登录',
    }
  }

  // ① 查询 pending 弹窗
  let pendingResponse: Response
  let pendingText: string
  try {
    pendingResponse = await fetcher(`${baseUrl}${ASTUDIO_CLIENT_POPUPS_PENDING_PATH}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Cookie: cookie,
        clientType: product.clientType,
        studioVersion: product.studioVersion,
      },
      signal: AbortSignal.timeout(timeoutMs),
    })
    pendingText = await pendingResponse.text()
  } catch (error) {
    return {
      kind: 'failed',
      code: -1,
      message: `每日签到查询失败（网络异常）：${error instanceof Error ? error.message : String(error)}`,
    }
  }

  if (!pendingResponse.ok) {
    return {
      kind: 'failed',
      code: pendingResponse.status,
      message: `每日签到查询失败（HTTP ${pendingResponse.status}）`,
    }
  }

  let pendingBody: unknown
  try {
    pendingBody = JSON.parse(pendingText) as unknown
  } catch {
    return {
      kind: 'failed',
      code: -1,
      message: '每日签到查询失败（响应不是 JSON）',
    }
  }

  const pendingRecord = (typeof pendingBody === 'object' && pendingBody !== null ? pendingBody : {}) as Record<string, unknown>
  const pendingCode = typeof pendingRecord.code === 'number' ? pendingRecord.code : parseInt(String(pendingRecord.code ?? ''), 10)
  const pendingMsg = typeof pendingRecord.message === 'string' ? pendingRecord.message : String(pendingRecord.desc ?? '')

  if (pendingCode === 80000 || isAstudioSessionDeadError(pendingCode, pendingMsg)) {
    return {
      kind: 'failed',
      code: 80000,
      message: 'AStudio 登录会话已失效，需在 AStudio 客户端人工重新登录（微信扫码）',
    }
  }

  if (Number.isFinite(pendingCode) && pendingCode !== 0) {
    return {
      kind: 'failed',
      code: pendingCode,
      message: `每日签到查询失败：${pendingMsg || `code=${pendingCode}`}`,
    }
  }

  // 若 pending 为空数组或无可领取的弹窗，即为今日已领取（实测已领取时返回 code=0 data=[]）
  const popups = extractAstudioClaimablePopups(pendingRecord.data)
  if (popups.length === 0) {
    return {
      kind: 'already-claimed',
      message: '今天已领取每日签到奖励及福利礼包',
    }
  }

  // ② 依次调用 complete 完成领取（支持每日签到与新用户礼包）
  let totalCredit = 0
  for (const popup of popups) {
    let completeResponse: Response
    let completeText: string
    try {
      completeResponse = await fetcher(`${baseUrl}${ASTUDIO_CLIENT_POPUPS_COMPLETE_PATH}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Cookie: cookie,
          clientType: product.clientType,
          studioVersion: product.studioVersion,
        },
        body: JSON.stringify({
          popupId: popup.popupId,
          instanceKey: popup.instanceKey,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      completeText = await completeResponse.text()
    } catch (error) {
      return {
        kind: 'failed',
        code: -1,
        message: `领取每日签到及福利礼包失败（网络异常）：${error instanceof Error ? error.message : String(error)}`,
      }
    }

    if (!completeResponse.ok) {
      return {
        kind: 'failed',
        code: completeResponse.status,
        message: `领取每日签到及福利礼包失败（HTTP ${completeResponse.status}）`,
      }
    }

    let completeBody: unknown
    try {
      completeBody = JSON.parse(completeText) as unknown
    } catch {
      return {
        kind: 'failed',
        code: -1,
        message: '领取每日签到及福利礼包失败（响应不是 JSON）',
      }
    }

    const completeRecord = (typeof completeBody === 'object' && completeBody !== null ? completeBody : {}) as Record<string, unknown>
    const completeCode = typeof completeRecord.code === 'number' ? completeRecord.code : parseInt(String(completeRecord.code ?? ''), 10)
    const completeMsg = typeof completeRecord.message === 'string' ? completeRecord.message : String(completeRecord.desc ?? '')

    if (completeCode === 80000 || isAstudioSessionDeadError(completeCode, completeMsg)) {
      return {
        kind: 'failed',
        code: 80000,
        message: 'AStudio 登录会话已失效，需在 AStudio 客户端人工重新登录（微信扫码）',
      }
    }

    if (Number.isFinite(completeCode) && completeCode !== 0) {
      return {
        kind: 'failed',
        code: completeCode,
        message: `领取每日签到及福利礼包失败：${completeMsg || `code=${completeCode}`}`,
      }
    }

    // 解析领取到的积分值，优先 complete 响应，若无则取弹窗 payload
    const creditFromComplete = parseAstudioPopupPoints(completeRecord.data)
    const creditFromPayload = parseAstudioPopupPoints(popup.payload)
    const credit = creditFromComplete > 0 ? creditFromComplete : creditFromPayload
    totalCredit += credit
  }

  return {
    kind: 'claimed',
    credit: totalCredit,
    streakDays: 1,
    isStreakDay: false,
    unit: 'credit',
  }
}

/**
 * 单独领取新用户礼包（NEW_USER_DIALOG）。
 */
export async function claimAstudioNewUserGift(
  credential: AstudioCredential,
  options: AstudioCreditsOptions = {},
): Promise<ClaimOutcome> {
  const fetcher = options.fetcher ?? fetch
  const product = options.product ?? ASTUDIO
  const timeoutMs = options.timeoutMs ?? ASTUDIO_CREDITS_TIMEOUT_MS

  const baseUrl = (product.authBaseUrl ?? '').replace(/\/+$/, '')
  if (baseUrl.length === 0) {
    return { kind: 'failed', code: -1, message: '额度服务不可用（未配置账号后端地址）' }
  }

  const ssoSessionId = typeof credential.sso_session_id === 'string' ? credential.sso_session_id.trim() : ''
  if (!ssoSessionId) {
    return { kind: 'failed', code: 401, message: '缺少 sso_session_id，无法领取新用户礼包' }
  }

  const accountId = credential.account_id || credential.uid || ''
  const token = credential.token || ssoSessionId
  const cookie = `ssoSessionId=${ssoSessionId}; sso_sessionid=${ssoSessionId}; account_id=${accountId}; token=${token}`

  let pendingResponse: Response
  let pendingText: string
  try {
    pendingResponse = await fetcher(`${baseUrl}${ASTUDIO_CLIENT_POPUPS_PENDING_PATH}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Cookie: cookie,
        clientType: product.clientType,
        studioVersion: product.studioVersion,
      },
      signal: AbortSignal.timeout(timeoutMs),
    })
    pendingText = await pendingResponse.text()
  } catch (error) {
    return {
      kind: 'failed',
      code: -1,
      message: `查询新用户礼包失败（网络异常）：${error instanceof Error ? error.message : String(error)}`,
    }
  }

  if (!pendingResponse.ok) {
    return {
      kind: 'failed',
      code: pendingResponse.status,
      message: `查询新用户礼包失败（HTTP ${pendingResponse.status}）`,
    }
  }

  let pendingBody: unknown
  try {
    pendingBody = JSON.parse(pendingText) as unknown
  } catch {
    return { kind: 'failed', code: -1, message: '查询新用户礼包失败（响应不是 JSON）' }
  }

  const pendingRecord = (typeof pendingBody === 'object' && pendingBody !== null ? pendingBody : {}) as Record<string, unknown>
  const pendingCode = typeof pendingRecord.code === 'number' ? pendingRecord.code : parseInt(String(pendingRecord.code ?? ''), 10)
  const pendingMsg = typeof pendingRecord.message === 'string' ? pendingRecord.message : String(pendingRecord.desc ?? '')

  if (pendingCode === 80000 || isAstudioSessionDeadError(pendingCode, pendingMsg)) {
    return {
      kind: 'failed',
      code: 80000,
      message: 'AStudio 登录会话已失效，需在 AStudio 客户端人工重新登录（微信扫码）',
    }
  }

  if (Number.isFinite(pendingCode) && pendingCode !== 0) {
    return {
      kind: 'failed',
      code: pendingCode,
      message: `新用户礼包查询失败：${pendingMsg || `code=${pendingCode}`}`,
    }
  }

  const popup = extractAstudioNewUserPopup(pendingRecord.data)
  if (popup === undefined) {
    return {
      kind: 'already-claimed',
      message: '无待领取的新用户礼包或已领取',
    }
  }

  let completeResponse: Response
  let completeText: string
  try {
    completeResponse = await fetcher(`${baseUrl}${ASTUDIO_CLIENT_POPUPS_COMPLETE_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Cookie: cookie,
        clientType: product.clientType,
        studioVersion: product.studioVersion,
      },
      body: JSON.stringify({
        popupId: popup.popupId,
        instanceKey: popup.instanceKey,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    completeText = await completeResponse.text()
  } catch (error) {
    return {
      kind: 'failed',
      code: -1,
      message: `领取新用户礼包失败（网络异常）：${error instanceof Error ? error.message : String(error)}`,
    }
  }

  if (!completeResponse.ok) {
    return {
      kind: 'failed',
      code: completeResponse.status,
      message: `领取新用户礼包失败（HTTP ${completeResponse.status}）`,
    }
  }

  let completeBody: unknown
  try {
    completeBody = JSON.parse(completeText) as unknown
  } catch {
    return { kind: 'failed', code: -1, message: '领取新用户礼包失败（响应不是 JSON）' }
  }

  const completeRecord = (typeof completeBody === 'object' && completeBody !== null ? completeBody : {}) as Record<string, unknown>
  const completeCode = typeof completeRecord.code === 'number' ? completeRecord.code : parseInt(String(completeRecord.code ?? ''), 10)
  const completeMsg = typeof completeRecord.message === 'string' ? completeRecord.message : String(completeRecord.desc ?? '')

  if (completeCode === 80000 || isAstudioSessionDeadError(completeCode, completeMsg)) {
    return {
      kind: 'failed',
      code: 80000,
      message: 'AStudio 登录会话已失效，需在 AStudio 客户端人工重新登录（微信扫码）',
    }
  }

  if (Number.isFinite(completeCode) && completeCode !== 0) {
    return {
      kind: 'failed',
      code: completeCode,
      message: `领取新用户礼包失败：${completeMsg || `code=${completeCode}`}`,
    }
  }

  const creditFromComplete = parseAstudioPopupPoints(completeRecord.data)
  const creditFromPayload = parseAstudioPopupPoints(popup.payload)
  const credit = creditFromComplete > 0 ? creditFromComplete : creditFromPayload

  return {
    kind: 'claimed',
    credit,
    streakDays: 1,
    isStreakDay: false,
    unit: 'credit',
  }
}

/** 规范签到别名（对齐 claimDaily 规范）。 */
export const claimDaily = claimAstudioDailyReward
