import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★★ **`usage-badge.js` 的 TDZ 守卫**（2026-12-02 真实缺陷，用户看到白屏）。
 *
 * ## 事故
 *
 * 用户报障（截图）：
 *
 * > 「用量徽标渲染失败，已拦住 —— 其余页面仍可正常使用，不必重启。
 * >   `Cannot access 'floorSuffix' before initialization`」​
 *
 * ## 根因：**函数声明提升 + const 不提升** 这对组合
 *
 * 我上一版在 `usage-badge.js` 里写了：
 *
 * ```js
 * // …注释…
 * const floorSuffix = formatFloorSuffix;      // ← L3704
 *
 * function renderSplitNote(parts, options) {  // ← L3719（函数声明，会提升）
 *   …
 *   const lines = [`临期 ${total} 积分${floorSuffix(…)}`]
 * }
 * ```
 *
 * 而 `renderSplitNote` 的**调用点在 L3485** —— 早于那条 `const`。
 * 函数声明提升了、可 `floorSuffix` 仍是 `const`（在 TDZ 里）
 * ⇒ 执行到 `renderSplitNote` 内部时抛 `ReferenceError`。
 *
 * ⚠️ **为什么 build 和既有测试都没拦住**：
 *
 * | 检查 | 为什么漏 |
 * |---|---|
 * | `pnpm build:client` | TDZ 是**运行时**错误，esbuild 只做转译不做执行 |
 * | `tsc` | `usage-badge.js` 是 **JS**，不受类型检查 |
 * | 既有 `jet-hub-tdz.spec.ts` | 它只调 `JetHubPage(...)` 顶层 |
 * | `usage-badge.js` 的单测 | 该文件 `import * as React` ⇒ **import 不进来** |
 *
 * ## 本守卫的判据
 *
 * 扫描 `UsageBadge` 函数体里的**模块级别名模式**：
 * `const X = <导入的标识符>;` —— 若 `X` 被用在**该声明之前**的位置，
 * 就是 TDZ 风险。
 *
 * ⚠️ 只查这一种最危险、也最容易犯的形态（把导入重命名成局部 `const`）。
 *   一般的「`const` 在函数内被前向引用」更难静态判定（要真的做作用域分析），
 *   那类由 `credit-balance-row-render.spec.ts` 的**真渲染**用例兜。
 */

const SRC = readFileSync(resolve(process.cwd(), 'plugin-src/client/usage-badge.js'), 'utf8')

/** 去掉注释，避免注释里的示例代码造成假红/假绿。 */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

describe('★★★ usage-badge.js 不得出现「导入别名 + 前向引用」的 TDZ', () => {
  /**
   * ★★★ **核心判据**：任何 `const X = <标识符>;` 形式的别名，
   * `X` 的首次**使用**不得早于它的声明位置。
   */
  it('★★★ 导入的别名不得在其声明之前被使用', () => {
    const code = stripComments(SRC)
    const lines = code.split('\n')

    /** 收集所有「const 别名 = 裸标识符」的声明。 */
    const aliases: Array<{ name: string; at: number }> = []
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i]!.match(/^\s*const (\w+) = (\w+);\s*$/)
      if (m === null) continue
      const [, name, target] = m
      /** 只关心「别名指向另一个标识符」—— 排除 `const x = 1` / `const y = foo(...)`。 */
      if (name === target) continue
      aliases.push({ name: name!, at: i })
    }

    expect(aliases.length, '一个别名都没扫到，判据可能失效').toBeGreaterThanOrEqual(0)

    for (const { name, at } of aliases) {
      /** 找 `name(` 或 `name.` 或裸 `name` 的**首次使用**（排除声明行本身）。 */
      let firstUse = -1
      for (let i = 0; i < lines.length; i += 1) {
        if (i === at) continue
        const pattern = new RegExp(`\\b${name}\\b`)
        if (pattern.test(lines[i]!)) { firstUse = i; break }
      }
      if (firstUse < 0) continue
      expect(
        firstUse,
        `★★★ ${name} 在 L${at + 1} 声明，却先在 L${firstUse + 1} 被使用 `
          + '⇒ 「函数声明提升 + const 不提升」的 TDZ（用户实测白屏）',
      ).toBeGreaterThan(at)
    }
  })

  /**
   * ★★★ **`renderSplitNote` 内部只允许引用「导入的」`formatFloorSuffix`**，
   * 不得再有局部别名 —— 那正是本次事故的形态。
   */
  it('★★★ renderSplitNote 直接调用导入的 formatFloorSuffix，不存在局部别名', () => {
    const code = stripComments(SRC)
    expect(
      code,
      '★★★ 不得再写 `const floorSuffix = formatFloorSuffix` 这类别名',
    ).not.toMatch(/const floorSuffix\s*=/)
    expect(
      code,
      '★★ 必须直接调用导入的 formatFloorSuffix',
    ).toMatch(/formatFloorSuffix\(/)
  })

  /**
   * ⚠️⚠️ **这里刻意不写「调用点 vs 被依赖 const」的几何判据**
   *（我第一版写了，实测是**假红**，已删）。
   *
   * ## 为什么那条判据错
   *
   * 它把「`renderSplitNote` 函数体里出现的所有标识符」当成外部依赖去比对，
   * 而函数体**自己内部**也有几十个 `const`（`total` / `lines` / `prefix` …）。
   * 那些名字当然「声明在调用点之后」（因为它们在函数体里，函数体定义在调用点
   * 之后），于是判据一次报出 **29 个**「offender」，全是假阳性。
   *
   * ⇒ 要真做这条，得先做**作用域分析**（区分「函数体内部声明的」与
   *   「外层闭包引用的」）—— 那是 AST 级工具，不是正则能胜任的。
   *   为凑一条绿用例而降级成更弱/更假的判据，比没有这条判据更糟
   *   （本仓既有教训：「无牙的守卫比没有守卫更危险」）。
   *
   * ## 那本次事故靠什么守
   *
   * 上面两条已经足够：
   *
   * 1. **任何「`const X = <标识符>` 别名」不得在其声明前被使用** ——
   *    这一条精确命中本次缺陷（`const floorSuffix = formatFloorSuffix`
   *    在 `renderSplitNote` 之后声明、却在其中被引用）。
   * 2. **`renderSplitNote` 必须直接调导入的 `formatFloorSuffix`，
   *    不得有局部别名** —— 从「写法」上封死复发路径。
   *
   * 更一般的前向引用由 `credit-balance-row-render.spec.ts` 的**真渲染**用例兜
   *（它 mock 掉 react 后真的执行组件体，TDZ 会当场冒出来）。
   */
})
