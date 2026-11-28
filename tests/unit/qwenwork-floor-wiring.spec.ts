/**
 * ★★★ **qwenworkintl 接线级守卫**（2026-11-29 补）
 *
 * ## 为什么需要它（`qwenwork-floor-behavior.spec.ts` 为什么不够）
 *
 * 那个文件**自己构造** `BuddyBalanceSelector` 并**自己注入** `readCreditWindow`
 * ⇒ 它证明的是「selector 拿到窗口后会按阈值选号」（纯逻辑），
 * **不证明 `index.ts` 真的把窗口传进去了**。
 *
 * 实测证据（变异）：把 `index.ts` 里 `qwenworkintlBalanceSelector` 的
 * `readCreditWindow: safeCreditWindowReader(pool),` **整行删掉**
 * ⇒ `qwenwork-floor-behavior.spec.ts` **仍 4 passed**（0 failed）。
 *
 * ⇒ 这正是 #179 那次的同型缺陷：**「配置 → 存储 → 选号」链路一格没覆盖**。
 *
 * ## 本文件守什么
 *
 * | # | 判据 | 类型 |
 * |---|---|---|
 * | 1 | `index.ts` 的 qwenworkintl selector **有** `readCreditWindow` | 源码定位（AST 式切片）|
 * | 2 | 它传的是 `safeCreditWindowReader(pool)`（不是别的 reader） | 同上 |
 * | 3 | 子代理选号那处也传了 `allowPermanent`（锁定态要生效） | 同上 |
 *
 * ⚠️ **本文件是文本级**（`index.ts` 的装配代码在 `apply()` 内部，
 * 起真 ctx 跑 `apply()` 的成本远超本条不变式的价值 —— 那是
 * `qwenwork-lock-wiring.spec.ts` 已有的行为级用例覆盖的部分）。
 * 但**文本级 + 精确切片**足以挡住「整行删掉」这个最高频的回归形态。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '../../src/index.ts')
const src = readFileSync(SRC, 'utf8')

/**
 * 取「从某个锚点起、到指定结束标记」的片段。
 *
 * ⚠️ 用 `new BuddyBalanceSelector(...)` 的**完整构造**做锚点 —— `index.ts` 里
 *    有 14 个同类构造，只认 `qwenworkintlBalanceSelector` 这一个变量名。
 */
function selectorBlock(): string {
  const start = src.indexOf('const qwenworkintlBalanceSelector = new BuddyBalanceSelector')
  expect(start, '未找到 qwenworkintlBalanceSelector 的构造').toBeGreaterThan(-1)
  /** 构造到 `})` 收尾。 */
  const end = src.indexOf('\n  })', start)
  expect(end, '未找到构造的收尾').toBeGreaterThan(start)
  return src.slice(start, end + 4)
}

describe('★★★ qwenworkintl 的档位窗口接线（挡住「整行删掉」）', () => {
  it('★★★ selector 构造里必须有 `readCreditWindow`', () => {
    /**
     * ⚠️⚠️ **这是本文件的核心断言**。
     *
     * 删掉它 ⇒ 阈值与窗口天数**全部失效**（selector 会退回默认 15/5 天、
     * 两个 floor 恒 0 = 关闭）⇒ 用户在面板上改了阈值，**选号完全不跟**，
     * 而所有行为级测试**仍然全绿**（实测：4 passed / 0 failed）。
     */
    const block = selectorBlock()
    console.log('  [selector 块] ' + block.split('\n').filter((l) => /readCreditWindow/.test(l)).join(' | ') || '（无）')
    expect(
      block.includes('readCreditWindow'),
      '★★★ qwenworkintl 的 selector 缺 readCreditWindow ⇒ 阈值/窗口天数完全不生效',
    ).toBe(true)
  })

  it('★★★ 传给的是 `safeCreditWindowReader(pool)`（与其余 13 家同源）', () => {
    /**
     * ⚠️ 不能是别的 reader（例如硬编码常量）：那会让面板设置与实际选号分叉
     * —— 本仓红线「同一语义不得两套」。
     */
    expect(selectorBlock()).toContain('readCreditWindow: safeCreditWindowReader(pool)')
  })

  it('★★★ 同一个 selector 还必须注入 `resolveCredential`（否则选出的号拿不到凭据）', () => {
    /**
     * ⚠️ `select()` 只保证档位最优，**不保证凭据可读** ——
     * 少了它，选中的号在下一步 `resolveCredential` 时拿不到 token，
     * 症状是「选号成功但请求 401」（与「账号失效」同形）。
     */
    expect(selectorBlock()).toContain('resolveCredential')
  })

  it('★★★ 子代理起点判定必须传 `allowPermanent`（锁定态要真的生效）', () => {
    /**
     * ⚠️ `decideSubagentStart` 的 `allowPermanent` 来自 `pool.permanentLocked(providerId)`。
     * 漏了它 ⇒ 子代理的「永久积分锁定」形同虚设（会烧长期积分）。
     *
     * ⚠️ **锚点必须用 `decideSubagentStart({` 而不是 `providerId: QWENWORK_INTL.id`** ——
     * 后者在 `registerSubagentStartIfNeeded` 里也有（**第一处**），用它做锚点会
     * 截到那个不带 `allowPermanent` 的块 ⇒ **假红**（我第一版就这么错的）。
     */
    const blocks = [...src.matchAll(/decideSubagentStart\(\{[\s\S]{0,700}?\}\)/g)].map((m) => m[0])
    const qw = blocks.filter((b) => b.includes('providerId: QWENWORK_INTL.id'))
    expect(qw.length, '未找到 qwenworkintl 的起点判定').toBeGreaterThan(0)
    expect(
      qw[0]!.includes('allowPermanent'),
      '★★★ 子代理起点判定缺 allowPermanent ⇒ 锁定态对子代理失效',
    ).toBe(true)
  })

  it('★★ 子代理那处必须传 selector（否则起点算法不知道档位）', () => {
    const blocks = [...src.matchAll(/decideSubagentStart\(\{[\s\S]{0,700}?\}\)/g)].map((m) => m[0])
    const qw = blocks.filter((b) => b.includes('providerId: QWENWORK_INTL.id'))
    expect(qw.length).toBeGreaterThan(0)
    expect(qw[0]!, '★★ 缺 selector ⇒ 起点按池序而非档位').toContain('selector:')
  })
})
