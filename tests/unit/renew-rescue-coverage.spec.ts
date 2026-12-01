/**
 * 守卫：**所有会轮换 refresh_token 的续期路径，都必须在
 * 「200 但解析失败」时抢救响应体**（2026-12-01，方案 A）。
 *
 * ## 这条守卫存在的理由
 *
 * 2026-12-01 qwenworkintl 上，「上游返回 200、代码读不到字段、响应体被丢弃」
 * 一次杀死 **5 个健康账号**。根因不是某一家写错，而是**这类失败形态普遍缺防护**。
 *
 * 修复方式不是逐家打补丁，而是：
 * 1. 共享工具 `src/renew-rescue.ts`（一份实现）；
 * 2. 每家续期函数在「200 后失败」的两类分支调用它；
 * 3. **本守卫**确保新增/改动不会漏接。
 *
 * ## 判据
 *
 * 对每个含「续期函数」的文件：
 * - 若它**会写回新 refresh_token**（= 轮换 ⇒ 有报废风险）
 * - 则必须在**续期函数体内**出现 `rescueRenewResponse`
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src')

/** 续期函数名特征（与 `scripts` 里的扫描口径一致）。 */
const RENEW_DEF = /(?:async\s+)?(?:private\s+|export\s+)*function\s+(?:refreshCredential|renewCredential|refreshToken|exchangeRefreshToken|doRefresh)\b|(?:async\s+)?(?:private\s+)?(refreshCredential|renewCredential|refreshTokenFor)\s*\(/

/** 去注释。 */
function codeOnly(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*)/.test(l))
    .join('\n')
}

/** 取函数体（按花括号配平）。 */
function bodyRange(lines: string[], start: number): [number, number] {
  let depth = 0
  let started = false
  for (let i = start; i < lines.length; i += 1) {
    for (const ch of lines[i]!) {
      if (ch === '{') { depth += 1; started = true } else if (ch === '}') depth -= 1
    }
    if (started && depth === 0) return [start, i]
  }
  return [start, Math.min(start + 120, lines.length - 1)]
}

describe('★ 续期抢救覆盖率：会轮换 refresh_token 的家必须接 rescueRenewResponse', () => {
  it('★★★ 每个轮换 refresh_token 的续期函数内都必须调用 rescueRenewResponse', () => {
    const missing: string[] = []
    const covered: string[] = []

    for (const f of readdirSync(SRC).filter((x) => x.endsWith('.ts')).sort()) {
      const lines = readFileSync(join(SRC, f), 'utf8').split('\n')
      const code = codeOnly(lines.join('\n'))
      /** 该文件是否会写回「从响应取来的」refresh_token。 */
      const rotates = /\.refresh_?[Tt]oken\s*=\s*[A-Za-z_$]/.test(code)
        || /refresh_?[Tt]oken\s*:\s*(payload|body|token|raw|next|exchange|params)\b/.test(code)
      if (!rotates) continue

      /** 找续期函数体。 */
      for (let i = 0; i < lines.length; i += 1) {
        const l = lines[i]!
        if (/^\s*\*/.test(l) || l.trim().startsWith('//')) continue
        if (!RENEW_DEF.test(l)) continue
        const [s, e] = bodyRange(lines, i)
        const body = lines.slice(s, e + 1).join('\n')
        /** ⚠️ 只看「200 后失败」的两类分支是否接；没有这些分支的函数不需要接。 */
        const hasFailBranch = /\.json\(\)/.test(body) || /缺少访问令牌|缺少 access|accessToken\.length === 0/.test(body)
        if (!hasFailBranch) continue
        const hasRescue = body.includes('rescueRenewResponse')
        const label = f + '  @L' + (i + 1)
        if (hasRescue) covered.push(label)
        else missing.push(label)
      }
    }

    expect(
      missing,
      '★★★ 这些续期函数会在 200 后丢响应体 ⇒ 上游已消耗 refresh_token 时会永久丢失新令牌'
      + '\n已覆盖: ' + (covered.join(' / ') || '（无）'),
    ).toEqual([])
  })

  it('★★ 共享实现必须只有一份（不得各写一套落盘逻辑）', () => {
    /**
     * ⚠️ 判据必须**看真实的写文件调用**，不能只看「文件里出现 renew-rescue 字样」：
     *   `qwenwork-auth.ts` 现在只是**委托**给共享模块（方法名还叫
     *   `preserveRenewResponse`），它本身**不写文件** —— 第一版把它误判成
     *   第二份实现（因为它字符串里含 `renew-rescue` 且历史注释提到 writeFile）。
     *
     * ⇒ 真正的判据：该文件里有没有**自己调用 `writeFile`/`writeFileSync`
     *   去写续期抢救文件**。
     */
    const writers: string[] = []
    for (const f of readdirSync(SRC).filter((x) => x.endsWith('.ts')).sort()) {
      const code = codeOnly(readFileSync(join(SRC, f), 'utf8'))
      /** 必须同时满足：① 真的写文件 ② 写的是抢救文件（路径/文件名含 renew-rescue）。 */
      const writesFile = /writeFile(Sync)?\s*\(/.test(code)
      const targetsRescue = /renew-rescue/.test(code)
      if (writesFile && targetsRescue) writers.push(f)
    }
    expect(
      writers.sort(),
      '★★ 落盘逻辑必须收敛到 renew-rescue.ts（唯一实现）',
    ).toEqual(['renew-rescue.ts'])
  })

  it('★★★ 已接入的家数必须 ≥ 5（防止有人整体回滚掉）', () => {
    /**
     * 当前覆盖：cline / lobsterai / qoder / trae / qwenworkintl。
     * ⚠️ 这条是「防回滚」下限，不是目标值 —— 将来接更多家时上调即可。
     */
    const users: string[] = []
    for (const f of readdirSync(SRC).filter((x) => x.endsWith('.ts')).sort()) {
      if (f === 'renew-rescue.ts') continue
      const code = codeOnly(readFileSync(join(SRC, f), 'utf8'))
      if (code.includes('rescueRenewResponse(')) users.push(f)
    }
    expect(users.length, '已接入: ' + users.join(', ')).toBeGreaterThanOrEqual(5)
  })
})
