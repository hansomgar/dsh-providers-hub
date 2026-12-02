import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★★ **AStudio 的三条写池路径都必须写真实 `expiresAt`**
 * （2026-12-03 用户报障）。
 *
 * ## 用户报障（原话）
 *
 * > 「为什么我新登录的一个帐号，它不会显示凭据有效期呀，是不是你没修复好呀」
 *
 * ## 真根因：**我上一轮只改了一条路径**
 *
 * AStudio 有**三条**写账号池的路径，上一轮只改了「微信扫码」那条：
 *
 * | 路径 | `login_method` | 上一轮 |
 * |---|---|---|
 * | 微信扫码（`login.poll`）| `wechat` | ✅ 已修 |
 * | 导入本机会话（`loginMethod !== 'web'`）| `local` | ❌ **漏了** |
 * | Carrier 网页登录（短信 / **密码** / 扫码）| `password` / `sms` | ❌ **漏了** |
 *
 * ⇒ 用户用**密码登录**建的新账号（`astudio-ba8cb9e6`）**必然**
 * `expiresAt: undefined`，与「修复是否生效」无关 —— 它压根没走被修的路径。
 *
 * ## 实测证据（那个账号）
 *
 * - 凭据里 `model_bearer_token` 是**正常的 155 字符 JWT**；
 * - `astudioCredentialExpiresAtMs` 对它算出 `2029-12-03` **完全正确**；
 * - 但池条目 `expiresAt === undefined`。
 *
 * ⇒ 判据（函数）没问题，**写池的地方漏了两条**。
 *
 * 这正是本仓反复记录的「同一语义多处实现必然漏一条」。
 */

const SRC = readFileSync(resolve(process.cwd(), 'src/jet-hub-rpc.ts'), 'utf8')
const LINES = SRC.split('\n')

/** 去掉注释，避免注释里的示例代码造成假红/假绿。 */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

/**
 * 找出**所有** AStudio 的 `pool.updateAccount(...)` 写池点。
 *
 * 判据：`updateAccount(` 之后 14 行内出现 `astudioAccountNickname`
 * （那是 AStudio 专属的昵称函数，别家不会用）。
 */
function astudioPoolWrites(): Array<{ at: number; body: string }> {
  const out: Array<{ at: number; body: string }> = []
  /**
   * ⚠️⚠️ **必须在「逐行剥注释」的版本上定位**，不能用整段 `stripComments`
   *（第一版就踩了：整段剥离会删掉多行注释 ⇒ 行号整体偏移，
   *  报出来的 `L2496/L4868/L4907` 全是错位的位置，断言打在无关代码上）。
   *
   * ⇒ 逐行处理：只跳过「整行是注释」的行，**行数保持不变** ⇒ 行号可直接用。
   */
  for (let i = 0; i < LINES.length; i += 1) {
    const line = LINES[i]!
    if (/^\s*(\*|\/\*|\/\/)/.test(line)) continue
    if (!/pool\.updateAccount\(/.test(line)) continue
    const body = LINES.slice(i, i + 14).join('\n')
    if (!/astudioAccountNickname/.test(body)) continue
    out.push({ at: i, body })
  }
  return out
}

describe('★★★ AStudio 每条写池路径都要写 expiresAt', () => {
  it('★★★ 必须找到三条写池路径（微信 / 导入 / Carrier）', () => {
    const writes = astudioPoolWrites()
    /**
     * ⚠️ 数量本身就是判据：少一条 = 有人删了某条路径（或改了昵称函数名）。
     * 本仓多次出现「漏一条」的缺陷，`toBe(3)` 让它一旦减少就当场变红。
     */
    expect(
      writes.length,
      '★★★ AStudio 应有 3 条写池路径（微信扫码 / 导入本机会话 / Carrier 网页登录）',
    ).toBe(3)
  })

  it('★★★ 三条都必须传 expiresAt（不得硬编码 undefined）', () => {
    const writes = astudioPoolWrites()
    const offenders: string[] = []
    for (const w of writes) {
      if (/expiresAt:\s*undefined/.test(w.body)) {
        offenders.push(`L${w.at + 1} 硬编码 undefined`)
        continue
      }
      if (!/expiresAt/.test(w.body)) offenders.push(`L${w.at + 1} 完全没写 expiresAt`)
    }
    expect(
      offenders,
      `★★★ 这些写池点漏了 expiresAt（用户实测「新登录账号有效期未知」）：${offenders.join('；')}`,
    ).toEqual([])
  })

  it('★★★ 每条都必须调 astudioCredentialExpiresAtMs（单一判据）', () => {
    const writes = astudioPoolWrites()
    const offenders: string[] = []
    for (const w of writes) {
      /** 判据可能在调用点前几行（`const expiresAt = …`）⇒ 往前多看 4 行。 */
      const withBefore = LINES.slice(Math.max(0, w.at - 4), w.at + 14).join('\n')
      if (!/astudioCredentialExpiresAtMs\(/.test(stripComments(withBefore))) {
        offenders.push(`L${w.at + 1}`)
      }
    }
    expect(
      offenders,
      `★★★ 必须复用 astudioCredentialExpiresAtMs（不得自己解析 JWT）：${offenders.join('，')}`,
    ).toEqual([])
  })

  it('★★ 不得写 `expiresAt: undefined`（有值才写的展开式才对）', () => {
    const code = stripComments(SRC)
    /**
     * 全文件扫描：AStudio 的写池不该出现 `expiresAt: undefined`
     *（别家可能的用法不在此约束内，故只看含 astudioAccountNickname 的块 ——
     * 上面那条已覆盖。这条是**兜底**，防有人新增第四处）。
     */
    const astudioBlocks = code.split('pool.updateAccount(')
      .filter((b) => /astudioAccountNickname/.test(b.slice(0, 600)))
    for (const block of astudioBlocks) {
      expect(
        block.slice(0, 600),
        '★★ AStudio 写池块里不得出现 `expiresAt: undefined`',
      ).not.toMatch(/expiresAt:\s*undefined/)
    }
  })
})
