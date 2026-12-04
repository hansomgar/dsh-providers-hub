import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★ **等响应头的超时**（本 fork 补齐上游 `18f254dd`）。
 *
 * ## 修前为什么是黑洞
 *
 * 三个超时预算**全部作用在拿到 `Response` 之后**：
 *
 * | 阶段 | 修前 | 现在 |
 * |---|---|---|
 * | 建连 / 发请求 | 无 | 由宿主 `options.signal` 兜 |
 * | **等响应头** | **无** ← 缺陷 | **`DSH_QODER_HEADER_TIMEOUT_MS`（默认 120s）** |
 * | 读到第一帧 | `firstTokenTimeoutMs` | 同 |
 * | 后续帧 | `chunkTimeoutMs` | 同 |
 *
 * ⇒ 上游**收下请求但不回响应头**时，`await fetcher(...)` 永久挂住，
 *   首字计时器**根本没启动**（还没进读取循环）⇒ 界面「深度求索中」无限数秒、
 *   **零错误**。这与 issue #191 报障的观感**逐字吻合**。
 */

const SRC = readFileSync(resolve(process.cwd(), 'src/qoder-adapter.ts'), 'utf8')

/** 取 `sendEncrypted` 的实现范围（到下一个私有方法/类结束前）。 */
function sendEncryptedBody(): string {
  const at = SRC.indexOf('private async sendEncrypted(')
  expect(at, '找得到 sendEncrypted').toBeGreaterThan(0)
  return SRC.slice(at, at + 4200)
}

describe('★★★ 等响应头必须有预算', () => {
  it('★★★ sendEncrypted 不得只透传宿主 signal', () => {
    /**
     * ⚠️ 修前的形态就是这一行：
     * ```ts
     * return await fetcher(request.url, { …, signal: options.signal })
     * ```
     * ⇒ 上游不回响应头时永久挂住。
     */
    const body = sendEncryptedBody()
    expect(
      body,
      '★★★ 不得再把宿主的 signal 直接交给 fetch（那等于这一格没有预算）',
    ).not.toMatch(/signal:\s*options\.signal,/u)
    expect(body, '★★ 必须用自己造的 controller.signal').toContain('signal: controller.signal')
  })

  it('★★★ 必须有定时器，且超时能 abort', () => {
    const body = sendEncryptedBody()
    expect(body, '★★ 必须有 resolveHeaderTimeoutMs()').toContain('resolveHeaderTimeoutMs()')
    expect(body, '★★ 必须建 AbortController').toContain('new AbortController()')
    expect(body, '★★★ 到点必须 abort').toMatch(/setTimeout\(\(\) => \{ timedOut = true; controller\.abort\(\) \}/u)
  })

  it('★★★ 超时必须给人话错误，且码是 TIMEOUT', () => {
    /**
     * ⚠️ 码不能归 `AUTH` / `QUOTA`：宿主的固定文案会**替换掉**我们写的诊断，`message` 全丢。
     */
    const body = sendEncryptedBody()
    expect(body, '★★ 必须有可读文案').toMatch(/等待响应头超时/u)
    expect(body, '★★ 必须带秒数').toMatch(/headerTimeoutMs \/ 1000/u)
    expect(body, '★★★ 码必须是 TIMEOUT').toMatch(/'TIMEOUT'/u)
    expect(body, '★ 不得归 AUTH').not.toMatch(/等待响应头超时[\s\S]{0,400}'AUTH'/u)
  })

  it('★★★ 必须能区分「用户取消」与「本超时」', () => {
    /**
     * ⚠️ 两者都抛 `AbortError`。只看 `controller.signal.aborted` 会把
     *   用户主动停止误报成「超时」。判据只能是 `timedOut` 标志。
     */
    const body = sendEncryptedBody()
    expect(body, '★★ 必须有 timedOut 标志').toMatch(/let timedOut = false/u)
    expect(body, '★★★ 超时分支必须由 timedOut 守卫').toMatch(/if \(timedOut\) \{/u)
    /** 用户取消要原样抛（让上层识别为中止，而不是可重试超时） */
    expect(body, '★★ 用户取消走原样抛').toMatch(/if \(options\.signal\?\.aborted\) throw error/u)
  })

  it('★★★ 宿主的取消信号必须仍能生效（不能替换掉）', () => {
    /** ⚠️ 自己造 controller 后若不转发宿主 signal，用户的「停止」按钮就失效了。 */
    const body = sendEncryptedBody()
    expect(body, '★★ 必须转发 abort').toMatch(/addEventListener\('abort', forwardAbort/u)
    expect(body, '★★ 已经 aborted 的情形也要覆盖').toMatch(/options\.signal\?\.aborted === true/u)
  })

  it('★★★ 必须清理定时器与监听器（否则长会话泄漏）', () => {
    /**
     * ⚠️ 不清理的话每次请求留一个定时器 + 一个监听器 ⇒ 长会话里
     *   `MaxListenersExceededWarning` 刷屏，而那条警告指向宿主的 signal、
     *   看不出真正根因。
     */
    const body = sendEncryptedBody()
    expect(body, '★★ 必须有 finally').toMatch(/\} finally \{/u)
    expect(body, '★★ 必须 clearTimeout').toMatch(/clearTimeout\(headerTimer\)/u)
    expect(body, '★★ 必须移除监听器').toMatch(/removeEventListener\('abort', forwardAbort\)/u)
  })

  it('★★ 阈值可配，且 0 = 关掉本超时（不是「立即超时」）', () => {
    expect(SRC, '★★ 环境变量名').toContain('DSH_QODER_HEADER_TIMEOUT_MS')
    const at = SRC.indexOf('function resolveHeaderTimeoutMs')
    expect(at, '★★ 必须有解析器').toBeGreaterThan(0)
    const body = SRC.slice(at, at + 700)
    expect(body, '★★ 默认 120s').toMatch(/120_000/u)
    expect(body, '★★ 非负才接受（0 合法）').toMatch(/parsed >= 0/u)
    /** ⚠️ 0 必须在调用侧被当成「不建定时器」 */
    expect(sendEncryptedBody(), '★★★ 0 时不建定时器').toMatch(/headerTimeoutMs > 0/u)
  })
})