import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★★ **免费模型也必须走余额分档排序**（2026-12-02 用户报障，阻断级）。
 *
 * ## 用户报障（原话）
 *
 * > 「这个积分弹窗的排序还是有问题，像图中，实际上在用的是位次15，
 * >   但是为什么位次15没有排到最前面」
 *
 * > 「还是不对呀，你能不能好好排查好好修复好好验证之后再交付」
 *
 * ## 真根因（诊断日志实测确认）
 *
 * 用户的 `deepseek-v4.1-flash` 是**免费模型**（上游 `creditsRate = x0`）
 * ⇒ 走 `credential-resolver.ts` 的**免费快速路径**，而该路径此前是：
 *
 * ```js
 * for (const candidate of freeCandidates) {
 *   if (await readCredential(candidate.credentialRef) !== undefined) return credential
 * }
 * ```
 *
 * ⇒ **完全不查余额、不看档位、不调 `select()`**，直接按池位次取第一个。
 *
 * 实测（29 个 workbuddy 账号）：池位次 1~5 全部 `policyBlocked`
 * ⇒ 第一个可用的是**位次 6 = `y17 awb`**（长期档，面板排第 6）
 * ⇒ 用户看到「一直用 y17，而面板第一行是 hansupgar」。
 *
 * ## ⚠️ 决定性诊断证据
 *
 * 我在 `buddyBalanceFetch` 入口加了写文件的 `ENTER` 日志，
 * 重启后**一条都没有** —— 因为 `select()` 压根没被调用。
 * 这一条把「余额层问题」与「根本没走余额层」彻底区分开了。
 */

const SRC = readFileSync(resolve(process.cwd(), 'src/credential-resolver.ts'), 'utf8')

/**
 * 取免费分支的实现体（从 `if (free) {` 到 `pickBuddyAccount` 之前的付费段）。
 *
 * ⚠️ 用索引切片而不是正则：函数体含大量注释与嵌套括号，正则匹配不稳
 *（上一轮我在另一个文件上就写错过）。
 */
function freeBranchBody(): string {
  const start = SRC.indexOf('if (free) {')
  if (start < 0) return ''
  const end = SRC.indexOf('// ② 余额分档编排', start)
  return end < 0 ? '' : SRC.slice(start, end)
}

/** 去掉注释，避免注释里的示例代码造成假红/假绿。 */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

describe('★★★ 免费模型必须参与余额分档排序', () => {
  it('★★★ 免费分支必须调用 selector.select', () => {
    const body = stripComments(freeBranchBody())
    expect(body, '免费分支没找到').not.toBe('')
    expect(
      body,
      '★★★ 免费分支必须调 select() —— 否则它会按池位次取第一个，'
        + '与面板排序无关（这正是「面板第一行 ≠ 实际会用谁」的根因）',
    ).toMatch(/plan\.selector\.select\(/)
    /**
     * ⚠️⚠️ **必须排除 `if (false && …)` 短路**（变异 M1 实测无牙）。
     *
     * 上一版只断言「文本里有 `plan.selector.select(`」⇒ 把它包进
     * `if (false && plan.selector !== undefined)` 后**文本仍在**、用例全绿，
     * 而代码已完全失效。本仓已有五处同类教训（`if (false)` 短路是最常见的假绿形态）。
     */
    expect(
      body,
      '★★★ 不得用常量假条件短路 select 调用（`if (false && …)` 会让守卫形同虚设）',
    ).not.toMatch(/if\s*\(\s*false\s*&&/)
  })

  it('★★★ select 的结果必须真的影响取号顺序', () => {
    const body = stripComments(freeBranchBody())
    expect(body, '★ 必须有 freeRanked').toContain('freeRanked')
    expect(
      body,
      '★★ 循环必须遍历 freeRanked（而不是原来的 freeCandidates）',
    ).toMatch(/for \(const candidate of freeRanked\)/)
  })

  it('★★★ 选中的号必须被提到第一位', () => {
    const body = stripComments(freeBranchBody())
    expect(
      body,
      '★★ 选中的号必须在 freeRanked[0]，否则 select 的结果等于白算',
    ).toMatch(/freeRanked = \[\s*freeCandidates\.find\(\(c\) => c\.id === freePicked\.account\.id\)/)
  })

  it('★★ 免费模型不受永久积分锁定约束', () => {
    const body = stripComments(freeBranchBody())
    /**
     * ⚠️⚠️ **必须锚定到 `select()` 的 options 里那一行**（变异 M4 实测无牙）。
     *
     * 上一版只断言 `body` 里含 `allowPermanent: true` ⇒ 但 `decideSubagentStart`
     * 那段也有一处 `allowPermanent: true`，把它改成 `false` 时**另一处仍命中**
     * ⇒ 用例全绿而选号已按锁定态跑。
     *
     * ⇒ 用 `select(freeCandidates, {` 到 `})` 之间那段**限定作用域**再断言。
     */
    const selectCall = body.match(/plan\.selector\.select\(freeCandidates,\s*\{([\s\S]*?)\n\s*\}\)/)
    expect(selectCall, '找不到 select(freeCandidates, {...}) 调用').not.toBeNull()
    expect(
      selectCall![1],
      '★★ 免费模型不消耗积分 ⇒ select 的 options 里 allowPermanent 必须恒 true',
    ).toMatch(/allowPermanent:\s*true/)
  })

  it('★★ select 抛错时必须回落原顺序（不能把免费路径打死）', () => {
    const body = stripComments(freeBranchBody())
    expect(body, '★★ 必须有 try/catch').toMatch(/try \{[\s\S]*plan\.selector\.select/)
    expect(
      body,
      '★★ catch 不得重新抛出 —— 余额分档失败不该让免费模型不可用',
    ).toMatch(/catch \{[\s\S]{0,200}?\}/)
  })

  it('★★ 起点必须透传（池位次基准 + rotationStartId）', () => {
    const body = stripComments(freeBranchBody())
    expect(body, '★ 必须有 enabledAccountIdsFree').toContain('enabledAccountIdsFree')
    expect(body, '★ 起点要透传').toMatch(/rotationStartId: freeStartId/)
  })

  it('★ 池位次基准与付费路径同源（listAccountsByProvider + enabled）', () => {
    const body = stripComments(freeBranchBody())
    expect(body).toContain('listAccountsByProvider(providerId)')
    expect(body).toMatch(/\.filter\(\(a\) => a\.enabled\)/)
  })
})
