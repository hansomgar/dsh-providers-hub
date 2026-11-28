/**
 * **qwenworkintl 子代理接线守卫**（2026-11-28）。
 *
 * ## 缺陷形态
 *
 * qwenworkintl 是**自建选号**（`slotsFor` 闭包直接调 `pickBuddyAccount`），
 * 不走 `createCredentialResolver` ⇒ 上游那套子代理逻辑**完全拿不到**：
 *
 * > 用户在面板里给子代理配了起点策略，对 qwenwork **静默无效、零报错**。
 *
 * 与 `codearts` / `officeace` 是同一形态（那两家已由上游 PR #158 / #171 修好）。
 *
 * ## 必须做的三件事（缺任一即静默失效，且三者的失效症状不同）
 *
 * | # | 做什么 | 漏了会怎样 |
 * |---|---|---|
 * | ① | `registerSubagentStartIfNeeded` 登记分配 | `assignment` 恒 `undefined` ⇒ `slot` 兜底 0 ⇒ **所有子代理同一个起点** |
 * | ② | 闸门「只对子代理才改动」 | **主代理一配策略就被改号**（比原 bug 更坏）|
 * | ③ | `decideSubagentStart` 算起点 + 传 `pinnedFirst` | 策略完全不生效 |
 * | ④ | `setActiveAccount` 记录在用账号 | 子代理的**错开参照**恒 `undefined` ⇒ 分布方式不生效 |
 *
 * ## ⚠️ 本文件的两个「假绿」教训（写的时候踩过）
 *
 * 1. **判据锚点太宽 ⇒ 恒真**：写「文件里存在 `decideSubagentStart`」时，
 *    codearts / officeace 那两处也在同一文件里 ⇒ 删掉 qwenwork 那处仍然绿。
 *    ⇒ 必须**限定在 qwenwork 的 `slotsFor` 闭包内**。
 * 2. **「函数被调用」≠「结果被使用」**：只断言调用了 `decideSubagentStart` 时，
 *    算出的 `startId` 没传给 `pickBuddyAccount` 也照样绿。
 *    ⇒ 必须断言 `startId` **真的进入了传参**。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const here = import.meta.dirname

/**
 * 读源码并**剥掉注释**（防「注释里写了但代码没做」）。
 *
 * ⚠️⚠️ **不能简单用 `/(^|[^:])\/\/.*$/gm` 正则**（2026-11-28 实测教训）：
 * 那会把**字符串里**的 `//`（如 URL `https://…`）之后的内容
 * 连同**同行的大括号**一起删掉 ⇒ 后续按大括号配对切块时**切在半路**。
 *
 * 实测后果：`slotsFor` 闭包**原文 10997 字符，剥注释后只剩 4899** ——
 * 于是「块内不含 registerSubagentStartIfNeeded」的变异**测不出来**（它恰好落在
 * 被截断的那 4899 里）⇒ 守卫无牙。
 *
 * ⇒ 改为**逐行**剥：只剥行首（允许空白）就是双斜线的整行，
 *   以及块注释区间；**不动行内的 //**（那可能是字符串）。
 */
function readStripped(rel: string): string {
  const raw = readFileSync(resolve(here, '../..', rel), 'utf8')
  /** ① 去块注释（跨行，安全：TS 的块注释不会嵌在字符串里）。 */
  const noBlock = raw.replace(/\/\*[\s\S]*?\*\//g, '')
  /** ② 逐行去「行首 //」型单行注释（**只删整行**，保留行内 //）。 */
  return noBlock
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n')
}

/** 切出 qwenwork 的 `slotsFor` 闭包（从声明到配对结束）。 */
function qwenworkBlock(): string {
  const code = readStripped('src/index.ts')
  const at = code.indexOf('const slotsFor = async')
  expect(at, '找不到 slotsFor（形态变了？）').toBeGreaterThan(-1)
  let depth = 0
  let end = -1
  for (let i = code.indexOf('{', at); i < code.length; i++) {
    if (code[i] === '{') depth++
    else if (code[i] === '}') {
      depth--
      if (depth === 0) { end = i; break }
    }
  }
  expect(end, 'slotsFor 大括号不配对').toBeGreaterThan(at)
  return code.slice(at, end)
}

describe('★★★ qwenworkintl 子代理接线', () => {
  /**
   * ## Q1 必须**登记**子代理起点
   *
   * ⚠️ 这是最容易漏的一步：`assignment.slot` 只由 `recordSubagentStart` 写。
   * 不登记 ⇒ `slot` 恒 0 ⇒ `sequence` 模式下**所有子代理同一个起点**
   * ⇒ 用户看到「分布方式没生效」（2026-11-28 报障的一半）。
   */
  it('★★★ Q1 必须调 registerSubagentStartIfNeeded（否则 slot 恒 0）', () => {
    const block = qwenworkBlock()
    /**
     * ⚠️⚠️ **判据必须是「独占一行的调用语句」，不能是「标识符出现」**（变异实测 M1）：
     *
     * 我第一版写 `/registerSubagentStartIfNeeded\(\{/` —— 变异
     * `void 0 && registerSubagentStartIfNeeded({` **仍然绿**，
     * 因为那**确实还是调用**（JS 的 `&&` 短路仍会执行右侧）。
     *
     * ⇒ 改为要求该调用**行首只允许空白**（即独占一行）——
     *   「包在条件里 / 短路里 / 注释掉」的形态都不满足。
     */
    /**
     * ⚠️⚠️ **判据必须是「完整调用形态」**（变异 M1 实测两轮）：
     *
     * 第 1 版写 `/registerSubagentStartIfNeeded\(\{/` ⇒ 变异
     * `void 0 && registerSubagentStartIfNeeded({` 仍绿（短路仍会执行右侧）。
     *
     * 第 2 版写 `/^\s*registerSubagentStartIfNeeded\(\{$/m` ⇒ 整块删掉仍绿 ——
     * 因为**注释里**（本文件上方 Q1 的说明里）也有这个形态的字符串。
     *
     * ⇒ 必须锚「调用 + 它的 providerId 实参」这**一整段**，且两者都要在。
     *   这样「删整块」时两者一起消失 ⇒ 必然红。
     */
    expect(
      block,
      '没登记 ⇒ assignment 恒 undefined ⇒ slot 兜底 0 ⇒ 所有子代理同一个起点',
    ).toMatch(/registerSubagentStartIfNeeded\(\{[\s\S]{0,200}?providerId:\s*QWENWORK_INTL\.id/)
  })

  /**
   * ## Q2 必须先登记、**再**算起点
   *
   * ⚠️ 顺序不能反：`recordSubagentStart` 内部**先同步更新缓存**再异步落盘。
   * 反过来本次请求仍读到旧值（`undefined`）⇒ 第一发永远错开失败。
   */
  it('★★★ Q2 登记必须在 decideSubagentStart 之前', () => {
    const block = qwenworkBlock()
    const regAt = block.indexOf('registerSubagentStartIfNeeded(')
    const decAt = block.indexOf('decideSubagentStart(')
    expect(regAt, '未登记').toBeGreaterThan(-1)
    expect(decAt, '未算起点').toBeGreaterThan(-1)
    expect(
      regAt,
      '登记在算起点之后 ⇒ 本次请求读不到新 slot（第一发必错）',
    ).toBeLessThan(decAt)
  })

  /**
   * ## Q3 **闸门**：只对子代理才改动
   *
   * ⚠️⚠️ 这是上游 `P0-1` 修的真缺陷：没有闸门时**主代理一配策略就被改号**
   * ——修 bug 反而引入更坏的 bug。
   *
   * 判据与 `credential-resolver` 同源：`subagentAssignmentOf(...) !== undefined`。
   * 主代理**永不登记**分配表 ⇒ 该闸门对主代理恒 `false` ⇒ 零回归。
   */
  it('★★★ Q3 必须只对子代理改动（主代理零回归）', () => {
    const block = qwenworkBlock()
    expect(
      block,
      '没有 hasAssignment 闸门 ⇒ 主代理一配子代理策略就被改号（比原 bug 更坏）',
    ).toMatch(/subagentAssignmentOf\?\.\(QWENWORK_INTL\.id,\s*sessionId\)\s*!==\s*undefined/)
    /**
     * ⚠️⚠️ **判据已从 `if (qwenworkIsSubagent) {` 改为 `shouldDecideSubagentStartOnFirstUse`**
     *（2026-11-28 重构：只算不写 ⇒ 改成首次写入 `preferredRotation`）。
     *
     * 闸门的**语义没变**（仍是「只对子代理改动」），但外层多了一层
     * 「是否首次」—— 那个函数内部就判 `hasAssignment`。
     */
    expect(
      block,
      '主代理零回归必须靠 hasAssignment 闸门（现在在 shouldDecideSubagentStartOnFirstUse 里）',
    ).toMatch(/shouldDecideSubagentStartOnFirstUse\(\{[\s\S]{0,300}?hasAssignment:\s*qwenworkIsSubagent/)
    // 而且它必须真的包住 decideSubagentStart
    expect(block).toMatch(/shouldDecideSubagentStartOnFirstUse\(\{[\s\S]{0,1200}?decideSubagentStart\(/)
  })

  /**
   * ## Q4 算出的起点必须**真的用上**
   *
   * ⚠️「函数被调用」≠「结果被使用」：不覆盖 `effectiveRotationStartId`
   * 的话，策略算对了也不会生效。
   */
  it('★★★ Q4 起点必须**落盘**到 preferredRotation（只算不写 = 没生效）', () => {
    const block = qwenworkBlock()
    /**
     * ⚠️⚠️ **判据已重构**（2026-11-28 实测）：
     *
     * 我第一版断言的是「`startId` 覆盖 `effectiveRotationStartId`」——
     * 那是**只算不写**的实现，而真实 `state.json` 证明它**没生效**：
     *
     * ```
     * subagentAssignments.qwenworkintl: 6 条（slot 0~5，登记正常 ✅）
     * preferredRotation.qwenworkintl:  7 条，**全是 session-xxx（主代理）**
     *                                  ⇒ 一条子代理的都没有 ❌
     * ```
     *
     * ⇒ 真正重要的是 **`setPreferredRotation` 落盘**：不落盘 ⇒ 每发重算
     *   ⇒ 池子稍有波动就换号 ⇒ 用户看到「分布方式不生效」。
     */
    expect(
      block,
      '没有 setPreferredRotation ⇒ 起点从不落盘 ⇒ 每发重算 ⇒ 分布方式不生效',
    ).toMatch(/pool\.setPreferredRotation\?\.\(/)
    /**
     * 落盘后必须**重读并用于本次请求** —— 否则第一发仍用旧值
     *（`recordSubagentStart` 的先同步后落盘同款纪律）。
     */
    expect(
      block,
      '落盘后没重读 ⇒ 第一发仍按旧值选号',
    ).toMatch(/effectiveRotationStartId\s*=\s*afterWrite/)
  })

  /**
   * ## Q4b **已有起点时不得重算**（`hasPreferredRotation` 闸门）
   *
   * ⚠️⚠️ **这条守的是「每发重算」**（变异 M2 实测）—— 它与「落盘」是**两条独立的腿**：
   *
   * | 漏了什么 | 后果 |
   * |---|---|
   * | 不 `setPreferredRotation` | 起点从不落盘（Q4 守）|
   * | **不判 `hasPreferredRotation`** | 已定过也**每发重算** ⇒ 池子一波动就换号 |
   *
   * ⇒ 后者让 prompt cache 全失效（用户 2026-11-24 原话：
   *   「频繁换账号，缓存命中率就低了」），而界面上**看不出任何异常**。
   */
  it('★★★ Q4b 已有起点时不得重算（保 prompt cache）', () => {
    const block = qwenworkBlock()
    expect(
      block,
      '不判 hasPreferredRotation ⇒ 每发重算 ⇒ 池子一波动就换号 ⇒ 缓存全失效',
    ).toMatch(/hasPreferredRotation:\s*sessionId !== undefined[\s\S]{0,120}?preferredRotationFor\?\.\(QWENWORK_INTL\.id, sessionId\) !== undefined/)
  })

  /**
   * ## Q5 必须传 `selector`（本家**有**余额分档）
   *
   * ⚠️ 与 codearts 的关键差异：codearts 是纯 key 池（无档位）⇒ 不传；
   * qwenwork **有**档位 ⇒ 必须传，否则 `sequence` 不按档位过滤
   * ⇒ 子代理会先烧永久积分（违反用户「档次优先」的要求）。
   */
  it('★★★ Q5 qwenwork 必须传 selector（它有余额分档）', () => {
    const block = qwenworkBlock()
    expect(
      block,
      '没传 selector ⇒ 档位过滤失效 ⇒ 子代理可能先烧永久积分',
    ).toMatch(/decideSubagentStart\(\{[\s\S]{0,400}?selector:\s*qwenworkintlBalanceSelector/)
  })

  /**
   * ## Q6 `pinnedFirst` 必须真的传下去（`fixed` / 手选）
   *
   * ⚠️ 不传 ⇒ `pinnedHeld === false` ⇒ `fixed` 模式退化成「普通起点」
   *（该号烧完临期就交棒，而不是用户要的「烧完才切」）。
   */
  it('★★★ Q6 pinnedFirst 必须传给 pickBuddyAccount', () => {
    const block = qwenworkBlock()
    expect(block, '没把 pinnedFirst 传下去 ⇒ fixed 模式不生效').toMatch(
      /\.\.\.\(qwenworkSubagentPinnedFirst \? \{ pinnedFirst: true \} : \{\}\)/,
    )
  })

  /**
   * ## Q7 必须记录「实际在用账号」
   *
   * ⚠️ 上游把子代理的**错开参照**改成了「主代理实际在用账号」
   *（`activeAccountCache`），而那两处写入点都在 `credential-resolver` 里
   * ⇒ 本家**自建选号**从不经过它 ⇒ 参照恒 `undefined` ⇒ **分布方式不生效**
   *（2026-11-28 报障的另一半）。
   */
  it('★★★ Q7 必须 setActiveAccount（否则错开参照恒 undefined）', () => {
    const block = qwenworkBlock()
    expect(
      block,
      '没记「实际在用账号」⇒ 子代理的错开参照恒 undefined ⇒ 分布方式不生效',
    ).toMatch(/pool\.setActiveAccount\?\.\(QWENWORK_INTL\.id,\s*sessionId,\s*picked\.account\.id\)/)
    // ⚠️ 必须判 sessionId（与 resolver 的 report() 同判据）
    expect(block, '必须判 sessionId（目录/网关流量不写）').toMatch(
      /if \(sessionId !== undefined && sessionId\.length > 0\) \{[\s\S]{0,200}?setActiveAccount/,
    )
  })

  /**
   * ## Q8 主代理起点必须从**父会话**读
   *
   * ⚠️ 上游第四轮审计 P1 真缺陷：用子代理自己的 `sessionId` 查起点恒 `undefined`
   * ⇒ 档位/错开基准整块失效 ⇒ 池 `[临期, 临期, 永久]` 时 child-2 拿到永久号。
   */
  it('★★★ Q8 必须用父会话的起点作基准', () => {
    const block = qwenworkBlock()
    /**
     * ⚠️⚠️ **判据必须锚「它进了 mainSessionStartId 这个键」**（变异实测 M7）：
     *
     * 我第一版只写 `/subagentMainStartIdOf\(QWENWORK_INTL\.id, sessionId\)/` ——
     * 变异成 `mainSessionStartId: pool.preferredRotationFor?(...)` **仍然绿**，
     * 因为那个函数名在别处（Q8 上方的注释剥不干净 / 或别处的同类调用）也出现过。
     *
     * ⇒ 必须同时要求 `mainSessionStartId:` 与 `subagentMainStartIdOf(`
     *   **在同一个小窗口内**。
     */
    expect(
      block,
      '没用父会话起点作基准 ⇒ 错开基准恒 undefined（上游 P1 同型缺陷）',
    ).toMatch(/mainSessionStartId:\s*subagentMainStartIdOf\(QWENWORK_INTL\.id,\s*sessionId\)/)
  })
})
