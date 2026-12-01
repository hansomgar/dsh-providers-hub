/**
 * 守卫：**任何代码都不得手工拼接 `.credentials.yaml`**（铁律四）。
 *
 * ## 真实事故（2026-12-01 13:08）
 *
 * 我在取证脚本里为了「把续期后的凭据写回」写了这段：
 *
 * ```js
 * const lines = yaml.split('\n')
 * const idx = lines.findIndex((l) => l.includes(REF + ':'))
 * lines[idx] = REF + ": '" + escaped + "'"     // ← ❌ 丢掉了原本的 2 空格缩进
 * fs.writeFileSync(CRED, lines.join('\n'))
 * ```
 *
 * 后果链（真实发生，DSH 完全起不来）：
 *
 * ```
 * 该行写成顶格（sp=0），而紧邻的下一条 ref 仍是 sp=2
 *   ⇒ js-yaml 报 BAD_INDENT at line 187~237（20+ 行）
 *   ⇒ @deepseek-ai/dsh-credentials-local 拒绝加载
 *   ⇒ "1 required plugin did not activate"
 *   ⇒ DesktopHostFatalError: dsh: startup failed
 * ```
 *
 * ## 为什么这条守卫值得存在
 *
 * `.credentials.yaml` 是**唯一一个写坏了会让 DSH 起不来**的用户文件
 * （凭据插件是 required）。而它的形状是「`refs:` 下每条 2 空格缩进的
 * `NAME: '<JSON>'`」—— 字符串拼接极易丢掉缩进或破坏引号配对。
 *
 * ## 判据
 *
 * 1. **生产代码**（`src/**`）不得出现「读 `.credentials.yaml` → 改行 → 写回」
 *    的形态：一律走 `ctx.credentials.set()` / `.unset()`（DSH 的序列化器负责格式）；
 * 2. 允许**只读**（`jet-hub-store.ts` 的 ref 提取是只取键名、不写）。
 *
 * ⚠️ 探针/脚本（`.agents_temp/`）不受本守卫约束，但**同样不该手工拼**——
 *   本次事故就是探针干的。正确做法是调用 `ctx.credentials.set()`，
 *   或写完立刻用 js-yaml 校验一遍。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src')

/** 递归收集 src 下所有 .ts。 */
function allTs(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...allTs(p))
    else if (name.endsWith('.ts')) out.push(p)
  }
  return out
}

/** 去掉块注释与行注释，只留可执行代码（避免注释里的示例命中）。 */
function codeOnly(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*)/.test(l))
    .join('\n')
}

describe('★ 铁律四：不得手工拼接 .credentials.yaml', () => {
  it('★★★ src 里没有任何「写 .credentials.yaml」的代码', () => {
    /**
     * ⚠️ 判据必须**精确到变量**，不能只问「这个文件里有没有 writeFileSync」：
     *   `jet-hub-store.ts` 合法地写 `state.json`（L2481 的 `writeFileSync(tmp, …)`），
     *   同时**合法地读** `.credentials.yaml`（恢复账号索引）。
     *   粗判据会把这两件事混起来（第一版就是这样误报的）。
     *
     * ⇒ 真正的危险形态是：**写入的目标表达式里出现 credentials 路径**。
     */
    const offenders: string[] = []
    for (const file of allTs(SRC)) {
      const raw = readFileSync(file, 'utf8')
      const code = codeOnly(raw)
      if (!/credential/i.test(code)) continue
      /**
       * ⚠️ 四个判据**全部修正过一次**（第一版三个都没命中，被变异验证当场证伪）：
       *
       * | 判据 | 第一版为什么漏 |
       * |---|---|
       * | ① 写 credentials 变量 | 正则 `[A-Za-z]*credentials[A-Za-z]*` 匹配不到 `credentialsPath` —— 变量名里 `credentials` 在**开头**，前面无字符可匹配 |
       * | ② 写 `.credentials.yaml` 字面路径 | 只查了 `.credentials.yaml`，而事故写法里路径是通过 `credentials` 变量传的 |
       * | ③ split→改→join 写回 | 要求同时出现 `'.credentials'`（带点），而代码里变量名是 `credentials`（无点）|
       *
       * ⇒ 现在 ① 放宽成「参数表达式里含 credential（大小写不敏感）」，
       *   ③ 放宽成「含 credential 且出现 split 后写回」。
       */
      /** ① 写入目标表达式里含 credential（覆盖 credentialsPath / credentialsFile / CRED 等）。 */
      const direct = /writeFileSync\s*\(\s*[^,)]*credential[^,)]*[,)]/i.test(code)
      /** ② 字面路径兜底。 */
      const byPath = /writeFileSync\s*\([^)]*\.credentials\.yaml/.test(code)
      /** ③ 拆行改写后再写回（本次事故形态）。 */
      const byLines = /split\s*\(\s*['"]\\n['"]\s*\)[\s\S]{0,400}writeFileSync/i.test(code)
      if (direct || byPath || byLines) {
        offenders.push(
          file.replace(process.cwd(), '')
          + (direct ? '  ← 写 credential 相关变量' : byPath ? '  ← 写 .credentials.yaml 路径' : '  ← 拆行改写后写回'),
        )
      }
    }
    expect(
      offenders,
      '★★★ 写凭据只能走 ctx.credentials.set()；手工拼 YAML 会因缩进/引号破坏让 DSH 起不来',
    ).toEqual([])
  })

  it('★★ 生产代码里 credentials.set 的调用点必须存在（证明走的是服务而非文件）', () => {
    let count = 0
    for (const file of allTs(SRC)) {
      const code = codeOnly(readFileSync(file, 'utf8'))
      count += (code.match(/\.credentials\s*\n?\s*\.set\(/g) ?? []).length
      count += (code.match(/\.credentials\.set\(/g) ?? []).length
    }
    expect(count, '续期/登录都该走 credentials.set').toBeGreaterThan(50)
  })

  it('★★ 唯一允许「读」该文件的地方是只读恢复（不写回）', () => {
    /**
     * `jet-hub-store.ts` 的 `recoverAccountsFromCredentials` 会**读**这个文件
     * 来重建账号索引（用户手动删 state.json 后的自救路径）。
     * ⚠️ 它必须只读 —— 一旦开始写，就会绕开 DSH 的序列化器。
     */
    const p = join(SRC, 'jet-hub-store.ts')
    const code = codeOnly(readFileSync(p, 'utf8'))
    if (code.includes('credentialsPath')) {
      /** 该文件里若出现对 credentialsPath 的写入即为违规。 */
      const writes = /writeFileSync\s*\(\s*credentialsPath|writeFile\s*\(\s*credentialsPath/.test(code)
      expect(writes, 'jet-hub-store 只能读 .credentials.yaml，不得写').toBe(false)
    }
  })
})
