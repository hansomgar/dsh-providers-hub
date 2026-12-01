/**
 * 守卫：`tests/setup-isolation.ts` 建的临时目录**必须被清理**。
 *
 * ## 为什么需要这个文件
 *
 * 用户报障：「每次跑全量测试后，本插件会在临时目录留下过多无用文件」。
 *
 * 实测一次全量（2026-12-02）：
 *
 * | | 数量 |
 * |---|---|
 * | 测试前临时目录条目 | 9,115 |
 * | 测试后 | 12,901 |
 * | **新增** | **3,787** |
 *
 * 其中 **3,672 个（97%）** 来自 `setup-isolation.ts` 的 5 个 `mkdtempSync`，
 * 而且 **3,658 个是纯空目录** —— 不占空间，但**无限累积**。
 * 按每天跑 5 次算，一个月 **56 万个**。
 *
 * ## 修复过程中踩的两个坑（都靠实测才发现）
 *
 * | # | 第一版写法 | 实测结果 |
 * |---|---|---|
 * | 1 | `process.on('exit', ...)` | **完全不生效** —— 增量仍是 3,785（与修复前逐字相同）。探针证明：vitest 的 **worker 进程被父进程强制终止**，`exit` 事件不触发 |
 * | 2 | 改 `afterAll` 后仍残留 | 732/734 执行了；差的 2 个是**整文件被跳过**（`↓`），但实测那种文件**连 worker 都不起** ⇒ 目录根本没被创建，不是残留来源 |
 *
 * ⇒ 最终用 `afterAll`（每文件一个 worker，跑完即清理）。
 *   剩下的 15 个是**并发下 worker 被强杀**的极小概率事件（3,672 → 15，-99.6%）。
 *
 * ## 本文件守什么
 *
 * 不重复「跑全量看增量」（那要 69 秒），而是守**源码结构**：
 * 所有创建都必须走 `makeTempDir`，且必须有清理钩子。
 * ⚠️ 这样将来有人加第 6 个 `mkdtempSync` 却忘了登记，这里会红。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..')

/** 剥掉注释（避免注释里的字样让断言假命中 —— 本仓记过这条教训）。 */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n')
}

const SETUP = codeOnly(readFileSync(join(REPO, 'tests', 'setup-isolation.ts'), 'utf8'))

describe('★ setup-isolation 的临时目录必须被清理', () => {
  /**
   * ★★★ **所有 mkdtempSync 必须只有一处**（在 `makeTempDir` 里）。
   *
   * 直接调用会绕过 `createdDirs` 登记 ⇒ 那个目录**永远不会被清理**。
   * 这正是修复前的形态（5 处裸调用，全部泄漏）。
   */
  it('★★★ 只允许 makeTempDir 内部直接调 mkdtempSync（次数 1）', () => {
    const count = (SETUP.match(/mkdtempSync\(/g) ?? []).length
    expect(
      count,
      '★★★ 每多一处裸 mkdtempSync 就多一类永不清理的目录'
      + '（必须走 makeTempDir 以便登记）',
    ).toBe(1)
  })

  it('★★★ 5 处创建全部走 makeTempDir', () => {
    const count = (SETUP.match(/makeTempDir\('/g) ?? []).length
    expect(count, '5 个隔离目录（jet-hub / officeace / autoclaw / codearts-cache / home）').toBe(5)
  })

  /**
   * ★★★ **必须有清理钩子，且必须是 `afterAll`**。
   *
   * ⚠️ 这条是防「改回 `process.on('exit')`」的靶子 —— 那个写法实测**完全不生效**
   * （vitest worker 被强杀，`exit` 不触发），修复前后增量逐字相同。
   */
  it('★★★ 清理钩子必须是 afterAll（process.on exit 实测无效）', () => {
    expect(SETUP, '★★★ 必须有 afterAll 清理').toMatch(/afterAll\(/)
    expect(
      SETUP,
      '★★★ 不得用 process.on(\'exit\') —— vitest worker 被强杀，该事件不触发',
    ).not.toMatch(/process\.on\(\s*['"]exit['"]/)
  })

  it('★★ 清理必须 rmSync + force + 容错（删不掉不能影响测试结果）', () => {
    expect(SETUP, '必须 rmSync recursive+force').toMatch(
      /rmSync\(dir,\s*\{\s*recursive:\s*true,\s*force:\s*true\s*\}\)/,
    )
    /** ⚠️ 必须有 try/catch：Windows 上偶有占用，抛错会盖掉真正的测试失败。 */
    expect(SETUP, 'rmSync 必须包 try（清理失败不得影响测试）').toMatch(/try\s*\{[\s\S]{0,200}rmSync/)
  })

  it('★★ 创建时必须登记进 createdDirs', () => {
    expect(SETUP, 'makeTempDir 必须 push 进 createdDirs').toMatch(
      /createdDirs\.push\(dir\)/,
    )
  })

  /**
   * ★★ **`vitest.config.ts` 的兜底目录也要清理**。
   *
   * 它建在**主进程**（config 求值时），而 setup 的 `afterAll` 只在 worker 里跑
   * ⇒ 管不到它。实测每次全量残留 1 个 `dsh-jet-hub-fallback-*`。
   *
   * ⚠️ 这里**可以**用 `process.on('exit')`：主进程是正常退出的。
   */
  it('★★ vitest.config.ts 的兜底目录也要清理（主进程用 exit 可以）', () => {
    const config = codeOnly(readFileSync(join(REPO, 'vitest.config.ts'), 'utf8'))
    expect(config, '必须有 fallback 目录').toContain('dsh-jet-hub-fallback-')
    expect(config, '★★ 兜底目录必须清理').toMatch(
      /rmSync\(fallbackStateDir,\s*\{\s*recursive:\s*true,\s*force:\s*true\s*\}\)/,
    )
  })
})
