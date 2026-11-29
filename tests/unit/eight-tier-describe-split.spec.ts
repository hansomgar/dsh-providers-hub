/**
 * ★★★ **`describeBuddyCreditSplit` 的拆桶连锁守卫**（2026-11-29）
 *
 * ## 本文件钉的是我**第二轮审核**才发现的一个真缺陷
 *
 * 加八档时我把 `split.permanent` 拆成 `longTerm` + `permanent`，
 * 改了 `buddyBalanceTier`，但**漏了 `describeBuddyCreditSplit`** ——
 * 它只读 `split.permanent`。
 *
 * 实测（修前）：
 *
 * | 输入 | 输出 | 问题 |
 * |---|---|---|
 * | `{expiring:0, permanent:0, longTerm:1000}` | **「无可用积分」** | 🔴 有 1000 分却说没有 |
 * | `{expiring:0, permanent:800, longTerm:1000}` | 「永久 **800**」 | 🔴 漏算 1000 |
 *
 * ## 为什么第一轮没发现
 *
 * `describeBuddyCreditSplit` 的注释自己写着「**本函数当前无生产调用点**（只在 spec 里）」
 * ⇒ 我按「不影响运行时」跳过了它。
 *
 * ⚠️ 但那句话说的是**当前**：它是展示层唯一一份「三段相加 = 合计」不变式的实现，
 * 将来接回展示层就会立刻暴露。而且它的**既有 spec 全绿**（因为没人喂 `longTerm`）
 * —— 正是「守卫覆盖不到新形状」的典型形态。
 *
 * ⇒ 补本文件：**喂拆桶后的形状**，钉住「长期必须算进永久档的合计」。
 */
import { describe, expect, it } from 'vitest'

import { describeBuddyCreditSplit } from '../../src/buddy-balance-rank.js'

const WINDOW = 15
const IMMINENT = 5

describe('★★★ describeBuddyCreditSplit：拆桶后长期必须算进「永久」合计', () => {
  it('★★★ 只有长期（有日期）⇒ 必须报出金额，**不能**说「无可用积分」', () => {
    /**
     * ⚠️⚠️ 这是那个真缺陷的形状：`permanent: 0` + `longTerm: 1000`。
     * 修前输出 `'无可用积分'` —— 用户看到「没积分」而实际有 1000。
     */
    const out = describeBuddyCreditSplit({ expiring: 0, permanent: 0, longTerm: 1000 }, WINDOW, IMMINENT)
    console.log('  [只有长期1000] ' + JSON.stringify(out))
    expect(out, '★★★ 有 1000 长期积分就绝不能说「无可用积分」').not.toBe('无可用积分')
    expect(out, '★★★ 金额必须出现在文案里').toContain('1000')
  })

  it('★★★ 长期 + 永久 ⇒ 合计是两者之和', () => {
    const out = describeBuddyCreditSplit({ expiring: 0, permanent: 800, longTerm: 1000 }, WINDOW, IMMINENT)
    console.log('  [长期1000+永久800] ' + JSON.stringify(out))
    expect(out, '★★★ 合计必须 1800（拆桶前是 1800，拆桶后不能变 800）').toContain('1800')
  })

  it('★★ 只有永久（无日期）⇒ 零回归（拆桶前也是这个输出）', () => {
    const out = describeBuddyCreditSplit({ expiring: 0, permanent: 800 }, WINDOW, IMMINENT)
    expect(out, '★★ 无日期的永久不受拆桶影响').toContain('800')
  })

  it('★★ 全 0 ⇒ 仍说「无可用积分」（这条不能因为修上面而丢）', () => {
    expect(describeBuddyCreditSplit({ expiring: 0, permanent: 0 }, WINDOW, IMMINENT))
      .toBe('无可用积分')
  })

  it('★★ 临期 + 长期 ⇒ 临期要单列，长期进第二段合计', () => {
    /**
     * ⚠️ 判据：`imminent` 是 `expiring` 的**子量** ⇒ 第二段要减掉它（既有不变式），
     * 而 `longTerm` **不在 `expiring` 里** ⇒ 必须整笔加到永久段。
     */
    const out = describeBuddyCreditSplit(
      { expiring: 100, permanent: 0, imminent: 100, longTerm: 1000 },
      WINDOW,
      IMMINENT,
    )
    console.log('  [临期100+长期1000] ' + JSON.stringify(out))
    expect(out, '★ 临期必须单列').toContain('临期 100')
    expect(out, '★★★ 长期 1000 必须进永久段合计（不能丢）').toContain('1000')
  })

  it('★★★ 守恒：三段相加必须等于合计（长期 + 永久合并进同一段）', () => {
    /**
     * ⚠️ 本函数的价值就在「三段相加 = 合计」这条不变式（它自己的注释写的）。
     * ⇒ 拆桶后任何一笔都不能从三段里消失。
     *
     * ⚠️ **注意输出的段结构**：`永久` 这一段装的是
     * 「长期 + 永久」（拆桶后在**四档语义**里同属 permanent 档，
     * 见 `describeBuddyCreditSplit` 里那句 `split.permanent + split.longTerm`）。
     * ⇒ 长期 500 **不会单独出现**，它并进 `永久 1200` 里 —— 这正是正确行为。
     *
     * 我在第一版把断言写成「输出里必须含 500」，那是**错的判据**：
     * 它要求拆桶后的展示仍分两段，而八档的设计恰恰是「展示仍四档、只有排序八档」。
     */
    const split = { expiring: 300, permanent: 700, imminent: 100, longTerm: 500 }
    const out = describeBuddyCreditSplit(split, WINDOW, IMMINENT)
    console.log('  [守恒式] ' + JSON.stringify(out))
    /** 临期 100 + 短期 200（= 300−100）+ 永久段 1200（= 700 + 500）= 1500 */
    expect(out, '★ 临期 100 必须在').toContain('临期 100')
    expect(out, '★ 短期母量减临期 = 200 必须在').toContain('200')
    expect(out, '★★★ 永久段必须含长期（700 + 500 = 1200）—— 丢长期就会变成 700').toContain('1200')
  })
})
