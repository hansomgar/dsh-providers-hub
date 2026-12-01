/**
 * 守卫：`tools/check-change-surface.mjs` 的判据必须**不假绿**。
 *
 * ## 为什么需要这个文件
 *
 * 那个脚本的用途是「决定跑 `--changed` 还是全量」。它**假绿**（漏报盲区）的
 * 后果是**带着坏代码提交**；**假红**（多报）的后果只是白跑 69 秒。
 *
 * ⚠️ 我在写它的过程中**踩了三个真 bug**，每一个都靠真实数据才发现：
 *
 * | # | bug | 症状 |
 * |---|---|---|
 * | 1 | 正则加了 `(?:^|\/)` 前缀约束 | 模板串 `` `src/x.ts` `` 全漏（143 个文件）|
 * | 2 | import 图没遍历 `tests/` | spec 的 import 边不进图 ⇒ **全部**判成盲区 |
 * | 3 | 用「spec 的 import 里有它吗」比对闭包 | 闭包是**依赖者**集合、imports 是**目标**集合 ⇒ 语义相反，永不相等 |
 * | 4 | 裸根目录 `src` 按前缀匹配 | 改任何 src 文件都误报（13 个假盲区）|
 *
 * ⇒ 本文件把这些判据**钉死**，防止将来「优化」时又退化。
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..')
const SCRIPT = join(REPO, 'tools', 'check-change-surface.mjs')

/** 跑脚本，返回 { stdout, code }（**不**因非零退出码抛错）。 */
function run(args: string[]): { stdout: string; code: number } {
  try {
    const stdout = execFileSync('node', [SCRIPT, ...args], {
      cwd: REPO,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { stdout, code: 0 }
  } catch (error) {
    const e = error as { stdout?: string; status?: number }
    return { stdout: e.stdout ?? '', code: e.status ?? 1 }
  }
}

/** 从输出里抽出「盲区名单」。 */
function blindSpecs(stdout: string): string[] {
  return [...stdout.matchAll(/^\s{6}(\S+\.spec\.ts)$/gm)].map((m) => m[1]!)
}

describe('★ tools/check-change-surface.mjs', () => {
  it('脚本存在', () => {
    expect(existsSync(SCRIPT), '改动面检查脚本必须入库').toBe(true)
  })

  /**
   * ★★★ **这条是防 bug #3 的靶子**（语义相反的集合比对）。
   *
   * `src/provider-registry.ts` 被 12 个 spec 打破过（2026-12-01 实测），
   * 其中 4 个 import 的是**下游模块**（`jet-hub-rpc` / `credits-capabilities` / …），
   * 只有算**传递闭包**才能覆盖。
   *
   * ⚠️ 若有人把闭包改回「直接 import 比对」，这 4 个会重新变成盲区 ⇒ 本条变红。
   */
  it('★★★ 改 provider-registry.ts ⇒ 12 个历史被打破的 spec 全部被覆盖', () => {
    const { stdout } = run(['--files', 'src/provider-registry.ts'])
    const blind = blindSpecs(stdout)

    /** 2026-12-01 两轮修复实际打破过的 spec（真实数据，不是编的）。 */
    const mustBeCovered = [
      'provider-registry.spec.ts',
      'credit-window-entry-gating.spec.ts',
      'credits-capabilities.spec.ts',
      'jet-hub-panel-wiring.spec.ts',
      'loomy-client.spec.ts',
      'permanent-lock-execution.spec.ts',
      'permanent-lock-trae-lobsterai.spec.ts',
      'provider-registry-consumers.spec.ts',
      'provider-toggle.spec.ts',
      'strict-manual-order-wiring.spec.ts',
      'strict-manual-order.spec.ts',
      'is-free-model-required.spec.ts',
    ]

    const wronglyBlind = mustBeCovered.filter((s) => blind.includes(s))
    expect(
      wronglyBlind,
      '★★★ 这些 spec 曾被 provider-registry.ts 的改动打破，脚本却把它们判成盲区 '
      + '（说明传递闭包算错了 ⇒ 会假绿）',
    ).toEqual([])
  })

  /**
   * ★★★ **这条是防 bug #4 的靶子**（裸根目录误匹配）。
   *
   * 有 spec 写 `` `src` `` 做目录存在性断言。若按前缀匹配，改**任何** src 文件
   * 都会命中它 ⇒ 实测改 `src/trae-credits.ts` 时误报 13 个盲区（真相关只有 1 个）。
   *
   * ⚠️ **本文件自己也会出现在名单里**：它字面量提到了 `src/trae-credits.ts`
   * （就在下面的断言里）⇒ 按「读了它文本」算命中。这是**判据的固有行为**
   * （无法区分「断言用」与「注释用」），不是 bug —— 而它**只会多报不会漏报**，
   * 所以符合「宁可多报」的取向。
   */
  it('★★★ 改 trae-credits.ts ⇒ 盲区不超过 2 个（裸 `src` 目录不得误伤）', () => {
    const { stdout } = run(['--files', 'src/trae-credits.ts'])
    const blind = blindSpecs(stdout)

    /**
     * 允许 2 个：`credit-expiry.spec.ts`（真盲区）+ 本文件（字面量提及，见上）。
     * ⚠️ 若 bug #4 复活，这里会变成 13 个 ⇒ 必红。
     */
    expect(
      blind.length,
      '★★★ 误报过多说明「裸 src 目录」被按前缀匹配了（bug #4）：' + blind.join(', '),
    ).toBeLessThanOrEqual(2)
    /** 真正读它的那个必须在名单里。 */
    expect(blind, '★ credit-expiry.spec.ts 确实只读文本、不 import').toContain('credit-expiry.spec.ts')
  })

  /**
   * ★ **真盲区必须被报出来**（否则脚本永远说「够用」，等于失效）。
   *
   * `provider-icon-coverage.spec.ts` 只 `readFileSync('src/provider-registry.ts')`，
   * **不 import** 它 ⇒ 是真盲区，`--changed` 不会跑它。
   */
  it('★ 真盲区必须被报出（provider-icon-coverage.spec.ts）', () => {
    const { stdout, code } = run(['--files', 'src/provider-registry.ts'])
    expect(blindSpecs(stdout), '只读文本不 import 的 spec 必须被报出').toContain(
      'provider-icon-coverage.spec.ts',
    )
    expect(code, '有盲区时退出码必须是 1（让 CI / 脚本能判）').toBe(1)
  })

  it('★ 没有源码改动 ⇒ 退出码 0（可用 --changed）', () => {
    const { stdout, code } = run(['--files', 'docs/agent-notes/misc.md'])
    expect(code, '非源码改动不该被判成需要全量').toBe(0)
    expect(stdout).toContain('--changed')
  })
})
