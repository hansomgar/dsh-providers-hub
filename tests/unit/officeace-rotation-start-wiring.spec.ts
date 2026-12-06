/**
 * ★★★ **officeace 主代理轮换起点必须生效**（2026-12-06 用户报障 + 修复）。
 *
 * ## 报障
 *
 * > 「排查一下，为什么 officeace 的账号轮换起点不起作用？」
 *
 * ## 根因（真机复现，真池 9 个账号）
 *
 * 改前 `index.ts` 的 `resolveOfficeAceCredential` 这样读起点：
 *
 * ```ts
 * let rotationStartId = … : pool.activeAccountOf?.(OFFICEACE.id, sessionId)
 *                            ?? pool.preferredRotationFor(OFFICEACE.id, sessionId)
 * ```
 *
 * 即**「上次实际用过的号」优先于「用户设的起点」**。实测复现：
 *
 * | 步骤 | preferredRotationFor（用户设）| activeAccountOf（上次用过）| 实际选中 |
 * |---|---|---|---|
 * | ① 设起点 position=3 | `1c8ee86a` ✅ | `undefined` | `1c8ee86a` ✅ |
 * | ② 第一轮跑完 | `1c8ee86a` | **写入 `1c8ee86a`** | — |
 * | ③ 用户改 position=7 | **`390aafa2`** ✅ | `1c8ee86a`（旧值）| — |
 * | ④ 第二轮 | `390aafa2` | `1c8ee86a` | ❌ **`1c8ee86a`** |
 *
 * ⇒ 症状：**改起点第一轮有效、之后永远不生效**，零报错零日志。
 *
 * ## 两个 API 的语义不同（`account-pool.ts` 原文）
 *
 * | API | 含义 | 谁该用 |
 * |---|---|---|
 * | `preferredRotationFor` | **用户设的起点**（位次 → 账号 id）| ★ 主代理选号 |
 * | `activeAccountOf` | **该会话上次实际用过的号**（纯内存）| ★ 子代理参照主代理 |
 *
 * `activeAccountOf` 的文档注释逐字写着它是给**子代理**读的：
 * > 子代理的起点策略要参照「主代理**实际在用**的号」，不是「下拉框选的位次」
 *
 * ## 修法
 *
 * 对齐 codearts 那条腿（`preferredRotationFor('codearts', sessionId)` **只读一个来源**）。
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const here = import.meta.dirname
const rpcSource = readFileSync(resolve(here, '../../src/index.ts'), 'utf8')
const poolSource = readFileSync(resolve(here, '../../src/account-pool.ts'), 'utf8')

/**
 * 剥掉块注释与行注释 —— **判据必须打在代码上，不能打在注释上**。
 *
 * ⚠️ 我第一版直接对切片做 `not.toContain('activeAccountOf')`，结果被我**自己写的
 * 修复注释**（里面解释了 activeAccountOf 的语义）判红 —— 注释里提到某个符号
 * 不等于代码在用它。与本仓既有的「源码文本断言」教训同型。
 */
function stripComments(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

/** 截取 `resolveOfficeAceCredential` 里「算起点」的那一段（已剥注释）。 */
function officeAceStartBlock(): string {
  /**
   * ⚠️ 锚点必须带**行首缩进**：注释里也有一句
   * `* const resolveOfficeAceCredential = async () => { … }`（L7186 附近），
   * 裸 `indexOf` 会命中注释、把切片起点落在注释里 ⇒ 测试拿不到真实代码。
   * 我第一版就是这么漏的（`preferredRotationFor` 明明存在却断言失败）。
   */
  const anchor = '\n  const resolveOfficeAceCredential = async (sessionId?: string, allowPermanent = true)'
  const start = rpcSource.indexOf(anchor)
  expect(start, 'index.ts 里找不到 resolveOfficeAceCredential 定义（被改名/移动了？）').toBeGreaterThan(-1)
  /**
   * 到「真正调用 `registerSubagentStartIfNeeded`」之前 —— 那之后是子代理腿，判据不同。
   *
   * ⚠️ **终点锚点也必须带缩进**：函数体内的长注释里也出现了
   * `1. **先登记分配**（registerSubagentStartIfNeeded）` 这句，
   * 裸 `indexOf` 会把切片截在注释里 ⇒ 668 字符就把整段算完了、
   * 连 `preferredRotationFor` 都框不进来（我第二版又漏在这）。
   */
  const end = rpcSource.indexOf('\n      registerSubagentStartIfNeeded({', start)
  expect(end, '找不到真正调用 registerSubagentStartIfNeeded 的那一行').toBeGreaterThan(start)
  return stripComments(rpcSource.slice(start, end))
}

describe('★★★ officeace 主代理轮换起点：只读用户设的起点', () => {
  it('★★★ 不得读 `activeAccountOf` 当主代理起点（改前的缺陷）', () => {
    /**
     * ⚠️ 这是本次修复的核心守卫。`activeAccountOf` 是「上次用过的号」，
     * 一旦写过就永远压住用户改的起点 ⇒ 起点功能**静默失效**。
     *
     * ⚠️ 判据必须落在**主代理算起点那一段**（`registerSubagentStartIfNeeded`
     * 之前）：子代理腿**应该**读 `activeAccountOf`（那是它的设计用途），
     * 全文 grep 会误伤它。
     */
    const block = officeAceStartBlock()
    expect(
      block,
      '★★★ 主代理起点里出现 activeAccountOf ⇒ 用户改起点后第二轮起不生效（实测复现）',
    ).not.toContain('activeAccountOf')
  })

  it('★★★ 必须读 `preferredRotationFor(OFFICEACE.id, sessionId)`', () => {
    /**
     * 与 codearts 那条腿**同一形态**（`preferredRotationFor('codearts', sessionId)`）。
     * 少了它 ⇒ 起点完全不生效（改前的更早期形态就是这样，注释里记过）。
     */
    const block = officeAceStartBlock()
    expect(block, '★ 必须读用户设的起点').toContain('pool.preferredRotationFor(OFFICEACE.id, sessionId)')
  })

  it('★★★ 起点必须真的传给八档选号（pickBuddyAccount）', () => {
    /**
     * ⚠️ 算出起点却不传下去 = 死代码。
     *
     * ★ **2026-12-06 改**：officeace 从「`getAvailableAccount` 第 4 参」
     *   换成「`pickBuddyAccount` 的 `rotationStartId` 选项」——
     *   因为改走八档选号后，起点由那个函数透传（与 codearts 同款）。
     *   断言方向随之调整，但**核心意图不变**：起点必须**真的到达选号层**。
     */
    const anchor = '\n  const resolveOfficeAceCredential = async (sessionId?: string, allowPermanent = true)'
    const start = rpcSource.indexOf(anchor)
    const end = rpcSource.indexOf('const officeAceAdapter', start)
    /** ⚠️ 必须剥注释：本条注释里也提到 `getAvailableAccount`，裸切片会假红。 */
    const body = stripComments(rpcSource.slice(start, end > start ? end : undefined))
    expect(body, '★★★ 八档选号必须存在').toContain('pickBuddyAccount')
    expect(
      body,
      '★★★ 起点必须传给 pickBuddyAccount（否则用户设的起点不生效）',
    ).toContain('rotationStartId')
    /** 反向守卫：改走八档后**不得**再直接调 getAvailableAccount（那是旧路径） */
    expect(
      body,
      '★ 改走八档后不得再调 getAvailableAccount（它没有余额档位）',
    ).not.toContain('getAvailableAccount(')
  })

  it('★★ 子代理腿**仍然**要读 `activeAccountOf`（别把正确的用途一起删了）', () => {
    /**
     * ⚠️ 反向守卫：`activeAccountOf` 对**子代理**是正确的（参照主代理实际在用的号）。
     * 本次只删「主代理起点」那一格，子代理那条腿必须保留。
     *
     * ⚠️ **判据必须落在 officeace 分支内**（我第一版对全文做 `toContain`，
     * 删掉那次**调用**后函数**定义**还在 ⇒ 变异零红、假绿）。这里改用
     * 「从 `resolveOfficeAceCredential` 到适配器装配」这一段，断言调用仍在。
     */
    const anchor = '\n  const resolveOfficeAceCredential = async (sessionId?: string, allowPermanent = true)'
    const start = rpcSource.indexOf(anchor)
    const end = rpcSource.indexOf('const officeAceAdapter', start)
    const body = stripComments(rpcSource.slice(start, end > start ? end : undefined))
    expect(
      body,
      '★ officeace 子代理腿必须调 resolveSubagentMainStartId（参照主代理实际在用的号）',
    ).toContain('resolveSubagentMainStartId(')
    expect(body, '★ officeace 子代理腿必须调 decideSubagentStart').toContain('decideSubagentStart(')
  })

  it('★★★ `activeAccountOf` 的文档语义是「给子代理读」（架构事实守卫）', () => {
    /**
     * 这条锁的是**为什么**不能拿它当主代理起点 —— 语义写在 `account-pool.ts` 里。
     * 若将来有人改了那个语义，这条会红，提示重新评估本文件的所有判断。
     */
    expect(poolSource, '★ activeAccountOf 必须仍以「子代理参照主代理」为设计用途').toContain('子代理')
    expect(poolSource, '★ 必须仍声明「上次实际用过的号」这个语义').toContain('实际在用')
  })
})
