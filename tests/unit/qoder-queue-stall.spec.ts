import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  QUEUE_STALL_TIMEOUT_MS,
  createQueueStallTracker,
  observeQueueStall,
  queueStallSignature,
  type QueueInfo,
} from '../../src/model-queue.js'

/**
 * ★★★ **队列卡死判据**（magpie-community/plugins#1220）。
 *
 * ## 报障（issue #1220 原文）
 *
 * qoder-cn 对一个 `RESOURCE_LIMIT` 队列回 `10605` 之后，**队列状态永远不动**：
 *
 * ```
 * 内层: {"code":"10605","isQueued":true,"modelKey":"dfmodel","queueCount":1,
 *        "queueType":"p4","retryAfterSeconds":60,"serviceAvailable":true,
 *        "subCode":"RESOURCE_LIMIT","waitTime":60}
 *
 * poll#0 [+343ms]:  {"queueCount":1,"retryAfterSeconds":60,...}
 * poll#1 [+15.5s]:  identical
 * poll#2 [+30.7s]:  identical
 * poll#3 [+45.8s]:  identical
 * poll#4 [+60.9s]:  identical
 * ```
 *
 * 而 agent 只收到 `: keepalive` —— **零内容帧、零错误**，直到它自己取消。
 * 实测持续 47s～370s 后被 agent 499 掉。
 *
 * ## 根因
 *
 * 旧实现只按**总时长**（`DSH_QODER_QUEUE_TIMEOUT_MS`，默认 30 分钟）退出，
 * **完全不看队列状态是否变化** ⇒ 卡死时是黑洞。
 *
 * ## 修法（上游维护者在 issue 里定的口径）
 *
 * > A queued wait whose state hasn't changed for 5 minutes (same `queueCount`,
 * > `queueType` and `retryAfterSeconds` on every status ask) will end with the
 * > queue's 503 + Retry-After, sent as the stream's error.
 *
 * ⚠️ **正在推进的队列必须照旧等完**（issue #807 已按「与 Qoder 官方客户端一致」
 * 结案）⇒ 判据只能是「状态变没变」，**不是**「等了多久」。
 */

const SRC = readFileSync(resolve(process.cwd(), 'src/qoder-adapter.ts'), 'utf8')

/** issue #1220 里那个**卡死**的队列状态（逐字节取自报告）。 */
const FROZEN: QueueInfo = {
  isQueued: true,
  modelKey: 'dfmodel',
  queueCount: 1,
  queueType: 'p4',
  retryAfterSeconds: 60,
  serviceAvailable: true,
  waitTime: 60,
}

describe('★★★ 队列状态签名', () => {
  it('★★★ 签名只取「会不会推进」的三个字段', () => {
    /**
     * ⚠️ **`modelKey` / `serviceAvailable` / `waitTime` 刻意不计入**：
     * - 前两个在卡死场景里本来就不变（算进来只会稀释判据）；
     * - `waitTime` 是**派生倒计时**，每次轮询都可能不同 ——
     *   一旦算进签名，卡死**永远判不出来**（这是最容易写错的一格）。
     */
    const a = queueStallSignature(FROZEN)
    /** 只改 waitTime / modelKey / serviceAvailable ⇒ 签名必须**不变** */
    expect(queueStallSignature({ ...FROZEN, waitTime: 30 })).toBe(a)
    expect(queueStallSignature({ ...FROZEN, modelKey: 'qmodel_latest' })).toBe(a)
    expect(queueStallSignature({ ...FROZEN, serviceAvailable: false })).toBe(a)
    /** 改那三个之一 ⇒ 签名必须变 */
    expect(queueStallSignature({ ...FROZEN, queueCount: 2 })).not.toBe(a)
    expect(queueStallSignature({ ...FROZEN, queueType: 'p5' })).not.toBe(a)
    expect(queueStallSignature({ ...FROZEN, retryAfterSeconds: 30 })).not.toBe(a)
  })

  it('★★★ `undefined` 与 `0` 必须区分（用 ~ 占位）', () => {
    /**
     * ⚠️ `queueCount` 从 `1` 变成**缺失**是变化，不能当成「还是 1」
     *   —— 用 `String(undefined)` 会得到 `'undefined'`，
     *   与 `String('~')` 的占位方案等价，但语义要显式测。
     */
    const withZero = queueStallSignature({ queueCount: 0 })
    const without = queueStallSignature({})
    expect(withZero).not.toBe(without)
    /** 空对象 / undefined ⇒ 空签名（调用方据此判「无从判断」）*/
    expect(queueStallSignature(undefined)).toBe('')
    expect(queueStallSignature({})).not.toBe('')
  })
})

describe('★★★ 卡死观察器', () => {
  it('★★★ 复现 issue #1220：状态零变化 ⇒ 5 分钟后判卡死', () => {
    const tracker = createQueueStallTracker()
    const t0 = 1_000_000
    /** 第一次观察 ⇒ 开始计时，不判死 */
    expect(observeQueueStall(tracker, FROZEN, t0).stalled).toBe(false)
    /** issue 里那 5 次轮询（60 秒内全同）⇒ 都不判死 */
    for (const offset of [343, 15_500, 30_700, 45_800, 60_900]) {
      expect(
        observeQueueStall(tracker, FROZEN, t0 + offset).stalled,
        `+${offset}ms 时不该判死（还没到 5 分钟）`,
      ).toBe(false)
    }
    /** 差 1ms 到阈值 ⇒ 仍不判死 */
    expect(observeQueueStall(tracker, FROZEN, t0 + QUEUE_STALL_TIMEOUT_MS - 1).stalled).toBe(false)
    /** 到阈值 ⇒ 判死 */
    const atLimit = observeQueueStall(tracker, FROZEN, t0 + QUEUE_STALL_TIMEOUT_MS)
    expect(atLimit.stalled, '5 分钟零变化必须判死').toBe(true)
    expect(atLimit.stalledForMs).toBe(QUEUE_STALL_TIMEOUT_MS)
  })

  it('★★★ 队列在推进（queueCount 下降）⇒ 永远不判死', () => {
    /**
     * ⚠️ 这是 issue #807 结案的行为：官方客户端就是等完推进中的队列。
     *   本判据**不能**误杀它。
     */
    const tracker = createQueueStallTracker()
    const t0 = 1_000_000
    let now = t0
    /** 每 4 分钟 queueCount 降 1 —— 一直「在动」*/
    for (const count of [5, 4, 3, 2, 1]) {
      expect(observeQueueStall(tracker, { ...FROZEN, queueCount: count }, now).stalled).toBe(false)
      now += 4 * 60_000
    }
    /** 累计已过 20 分钟，但因为一直在动 ⇒ 从不判死 */
    expect(observeQueueStall(tracker, { ...FROZEN, queueCount: 1 }, now).stalled).toBe(false)
  })

  it('★★★ 签名变化即重新计时（不累计历史）', () => {
    const tracker = createQueueStallTracker()
    const t0 = 1_000_000
    observeQueueStall(tracker, FROZEN, t0)
    /** 4 分钟后变了 */
    const changed = t0 + 4 * 60_000
    expect(observeQueueStall(tracker, { ...FROZEN, queueCount: 2 }, changed).stalled).toBe(false)
    /** 再 4 分钟不变 ⇒ 只累计 4 分钟，不到 5 分钟 ⇒ 不判死 */
    expect(observeQueueStall(tracker, { ...FROZEN, queueCount: 2 }, changed + 4 * 60_000).stalled).toBe(false)
    /** 再 1 分钟 ⇒ 累计 5 分钟 ⇒ 判死 */
    expect(observeQueueStall(tracker, { ...FROZEN, queueCount: 2 }, changed + 5 * 60_000).stalled).toBe(true)
  })

  it('★★★ 没有队列信息 ⇒ 不累计（并清空计时）', () => {
    /**
     * ⚠️ 解析不到状态时无从判断。把它当成「和上次一样」会让**一次解析失败
     *   永久污染计时**（之后哪怕队列正常也会被误判）。
     */
    const tracker = createQueueStallTracker()
    const t0 = 1_000_000
    observeQueueStall(tracker, FROZEN, t0)
    /** 中途解析失败 */
    expect(observeQueueStall(tracker, undefined, t0 + 60_000).stalled).toBe(false)
    expect(tracker.sinceMs, '计时必须被清空').toBe(0)
    /** 之后重新开始计时（不是从 t0 算）*/
    observeQueueStall(tracker, FROZEN, t0 + 4 * 60_000)
    expect(
      observeQueueStall(tracker, FROZEN, t0 + 5 * 60_000).stalled,
      '只累计了 1 分钟，不该判死',
    ).toBe(false)
  })

  it('★★★ 阈值 <= 0 = 关闭本判据（不是「立即判死」）', () => {
    /**
     * ⚠️ 与 `DSH_QODER_QUEUE_TIMEOUT_MS` 的 `0 = 立即超时` **语义刻意不同**：
     *   本判据是「兜底防黑洞」，显式关掉它应**恢复旧行为**，
     *   而不是让每次排队都立刻失败。
     */
    const tracker = createQueueStallTracker()
    const t0 = 1_000_000
    observeQueueStall(tracker, FROZEN, t0, 0)
    expect(observeQueueStall(tracker, FROZEN, t0 + 10 * 60_000, 0).stalled).toBe(false)
    expect(observeQueueStall(tracker, FROZEN, t0 + 10 * 60_000, -1).stalled).toBe(false)
  })

  it('★ 默认阈值就是 5 分钟', () => {
    expect(QUEUE_STALL_TIMEOUT_MS).toBe(5 * 60_000)
  })
})

describe('★★★ 接线：两个入口都必须有判据', () => {
  it('★★★ 观察器必须建在 attempt 循环之外（不是每次新建）', () => {
    /**
     * ⚠️⚠️ **最容易写错的一格**：每次 attempt 新建一个观察器
     *   ⇒ 永远「刚重置」⇒ 判据永远不成立，而代码看上去完全正常
     *   （这是「假绿」最典型的形态）。
     */
    expect(SRC, '★★ 必须有观察器').toContain('createQueueStallTracker()')
    const decl = SRC.indexOf('const queueStallTracker = createQueueStallTracker()')
    expect(decl, '★★★ 必须声明一次').toBeGreaterThan(0)
    /** 声明必须在 `let queueAttempts = 0` 的同一层作用域（附近）*/
    const attempts = SRC.indexOf('let queueAttempts = 0')
    expect(attempts).toBeGreaterThan(0)
    expect(
      Math.abs(decl - attempts),
      '★★★ 观察器必须在 attempt 计数器旁的同一作用域',
    ).toBeLessThan(600)
    /** 全文件只允许出现一次（在循环里再建一次就是上面那个坑）*/
    const all = SRC.match(/createQueueStallTracker\(\)/g) ?? []
    expect(all.length, '★★★ 只允许新建一次').toBe(1)
  })

  it('★★★ HTTP 层与 SSE 层两个入口都必须调 assertQueueNotStalled', () => {
    /**
     * ⚠️ 两层是**两个入口、同一条不变式**。只修一处会让另一半静默失效
     *   （本仓记录过多次同型事故）。
     */
    const calls = SRC.match(/this\.assertQueueNotStalled\(/g) ?? []
    expect(calls.length, '★★★ 必须两处调用').toBe(2)
    /** 每个调用都必须紧跟在「让出名额」之后、`waitForQueueFrames` 之前 */
    for (const m of SRC.matchAll(/this\.assertQueueNotStalled\(/g)) {
      const after = SRC.slice(m.index, m.index + 400)
      expect(
        after.includes('waitForQueueFrames(') || SRC.slice(m.index, m.index + 900).includes('waitForQueueFrames('),
        '★★ 判据必须在进入等待之前',
      ).toBe(true)
    }
  })

  it('★★★ 抛出的错误必须带 503 + Retry-After（上游口径）', () => {
    /**
     * issue #1220 原文：「will end with the queue's 503 + Retry-After,
     * sent as the stream's error, **so the agent gets a refusal it can act on**」。
     *
     * ⚠️ `LlmError` 的第三参**校验很严**（实测：`status=700` /
     *   `providerRetryAfterMs=0` / `-1` 都会**抛校验错并丢掉 message**）
     *   ⇒ 必须**先判合法**再带，否则反而丢掉错误文案。
     */
    const at = SRC.indexOf('private assertQueueNotStalled(')
    expect(at, '★★ 必须有该方法').toBeGreaterThan(0)
    const body = SRC.slice(at, at + 2600)
    expect(body, '★★ 必须带 status 503').toMatch(/status:\s*503/u)
    expect(body, '★★ 必须带 providerRetryAfterMs').toContain('providerRetryAfterMs')
    /** ⚠️ 反向：必须**先判 > 0** 才带（否则 LlmError 抛校验错）*/
    expect(
      body,
      '★★★ 必须判 `> 0` 才带该字段（LlmError 会拒绝 0 / 负数）',
    ).toMatch(/retryAfterSeconds\s*>\s*0/u)
    /** 非法时必须退回 2 参 */
    expect(body, '★★ 必须有 2 参兜底').toMatch(/new LlmError\(message, 'QUEUE'\)/u)
  })

  it('★★ 错误码必须是 QUEUE（可分类重试的那一格）', () => {
    const at = SRC.indexOf('private assertQueueNotStalled(')
    const body = SRC.slice(at, at + 2600)
    expect(body).toContain("'QUEUE'")
    /** ⚠️ 不得归 AUTH/QUOTA —— 那会连 message 一起被宿主的固定文案替换掉 */
    expect(body).not.toContain("'AUTH'")
    expect(body).not.toContain("'QUOTA'")
  })

  it('★ 阈值可被环境变量覆盖，且等于 0 时关闭', () => {
    expect(SRC, '必须有解析器').toContain('resolveQueueStallTimeoutMs')
    expect(SRC, '环境变量名').toContain('DSH_QODER_QUEUE_STALL_TIMEOUT_MS')
    const at = SRC.indexOf('function resolveQueueStallTimeoutMs')
    const body = SRC.slice(at, at + 700)
    expect(body, '★ 非负才接受').toMatch(/parsed\s*>=\s*0/u)
    expect(body, '★ 非法值回默认').toContain('QUEUE_STALL_TIMEOUT_MS')
  })
})