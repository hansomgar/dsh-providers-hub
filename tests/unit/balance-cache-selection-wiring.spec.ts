import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★★ **选号必须走共享余额缓存**（2026-12-02 用户报障，阻断级）。
 *
 * ## 用户报障（原话）
 *
 * > 「你自己看积分列表和token统计记录，现在证明用的就是y16，这个不要不认，
 * >   我说的是真的，你仔细排查源码，找出原因」
 *
 * ## 真根因
 *
 * `buddyBalanceSelector` / `workbuddyBalanceSelector` 构造时**没有注入
 * `fetchBalance`** ⇒ `fetchSource` 走 `buddy-balance-selector.ts` 的兜底分支
 * （`injected ?? fetchCreditBalance(...)`）⇒ **每次选号直接打上游，且从不写回缓存**。
 *
 * 而面板的 `credits.balances` 走 `balanceCache`（磁盘 `balance-readings.json`）。
 *
 * ⇒ 两条完全独立的数据路径：
 *
 * | | 数据源 | 实测 |
 * |---|---|---|
 * | 面板（积分弹窗）| `balanceCache` 磁盘快照 | 停在 **139 分钟前** |
 * | 宿主（选号）| 直连上游 | 每次新值 |
 *
 * 实测后果：面板把 `y16 awb` 算成「长期档」（缓存里最早 4.3 天到期，3 天窗口外）
 * ⇒ 排第 10；宿主实时查到它有临期积分 ⇒ 算成「临期一档」⇒ 排第 1。
 *
 * ## 修法
 *
 * 给两个 selector 注入 `fetchBalance`，让它读**同一个 `balanceCache` 实例**。
 */

const SRC = readFileSync(resolve(process.cwd(), 'src/index.ts'), 'utf8')

/**
 * 取出 `buddyBalanceFetch` 的实现体。
 *
 * ⚠️ 用**索引切片**而不是正则：函数体里含大量注释与嵌套括号，
 * 正则会因为「贪婪 / 跨行 / 注释里的反引号」而匹配失败（第一版就写错了，
 * 四条用例全红在「buddyBalanceFetch 没找到」）。
 */
function buddyBalanceFetchBody(): string {
  const start = SRC.indexOf('const buddyBalanceFetch')
  if (start < 0) return ''
  const end = SRC.indexOf('\n  const buddyBalanceSelector', start)
  return end < 0 ? '' : SRC.slice(start, end)
}

/** 取出两个 selector 的构造块（含 `fetchBalance` 注入）。 */
function selectorBlock(product: 'CODEBUDDY' | 'WORKBUDDY'): string {
  const re = new RegExp(
    `new BuddyBalanceSelector\\(\\{\\s*product: ${product},[\\s\\S]{0,600}?\\}\\)`,
  )
  const m = SRC.match(re)
  return m === null ? '' : m[0]
}

describe('★★★ 选号与面板必须吃同一份余额读数', () => {
  /**
   * ⚠️ 这条是**源码级**：`fetchBalance` 的注入发生在装配层，而装配层
   * （`src/index.ts`）不能被单测 import（它启动整个插件）。
   * 行为级验证见下面那条「`buddyBalanceFetch` 的实现形状」。
   */
  it('★★★ 两个 buddy selector 都必须注入 fetchBalance', () => {
    for (const product of ['CODEBUDDY', 'WORKBUDDY'] as const) {
      const block = selectorBlock(product)
      expect(block, `${product} 的构造块没找到`).not.toBe('')
      expect(
        block,
        `★★★ ${product} 没注入 fetchBalance ⇒ 选号会绕过 balanceCache 直接打上游`
          + '（那正是「面板第一行 ≠ 实际会用谁」的根因）',
      ).toContain('fetchBalance:')
    }
  })

  it('★★★ fetchBalance 必须读 balanceCache，不得直连上游', () => {
    const body = buddyBalanceFetchBody()
    expect(body, 'buddyBalanceFetch 没找到').not.toBe('')
    expect(body, '★ 必须读共享缓存').toContain('balanceCache.readOne(')
    expect(
      body,
      '★★ 不得直连上游（那会重新引入「两条数据路径」）',
    ).not.toContain('fetchCreditBalance')
  })

  /**
   * ★★★ **陈旧读数照用**（2026-12-02 实测修正，别改回去）。
   *
   * 我第一版照抄折算侧的纪律写了 `if (reading.stale === true) return null`，
   * 实测后果：磁盘缓存 139 分钟前 ⇒ **每一个账号都 stale** ⇒ 全部 `null`
   * ⇒ `buddyTierRank` 收到全 `undefined` ⇒ 全落 `[3,0]` 同档
   * ⇒ **退化按池位次排 ⇒ 池位次 1 的号永远第一**。
   *
   * 那正是本次报障的形态，只是换了个触发条件。
   */
  it('★★★ 不得因 stale 而回 null（会让全池退化成同档）', () => {
    const body = buddyBalanceFetchBody()
    expect(body, 'buddyBalanceFetch 没找到').not.toBe('')
    /** 去掉注释后再断言，避免注释里的示例代码造成假红。 */
    const code = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(
      code,
      '★★★ 不得有 `stale === true ⇒ return null`（实测会让 29 个账号全部同档）',
    ).not.toMatch(/stale\s*===\s*true[\s\S]{0,80}return\s+null/)
    expect(code, '★ 必须有 `reading.value ?? null`').toContain('reading.value ?? null')
  })

  it('★★ 失败必须回 null 而不是 undefined', () => {
    const body = buddyBalanceFetchBody()
    expect(body, 'buddyBalanceFetch 没找到').not.toBe('')
    expect(
      body,
      '★★ `fetchSource` 对 null 判「查询失败」，对 undefined 会当「没返回」继续往下走',
    ).toContain('if (reading.error !== undefined) return null')
  })

  it('★★ 缺 accountId 时不得发起查询（否则 readOne 拿不到 entry）', () => {
    const body = buddyBalanceFetchBody()
    expect(body, 'buddyBalanceFetch 没找到').not.toBe('')
    /**
     * ⚠️ 窗口从 60 放宽到 1200：`buddyBalanceFetch` 入口在 2026-12-02 加了一段
     * **临时诊断**（`diag('ENTER …')`），把 `accountId` 判断与它之间隔开了
     * 好几百字符。断言的**意图**是「必须挡掉空 accountId」，不是「两行必须相邻」。
     *
     * ⚠️ 定位完删掉诊断代码时，这条窗口可以缩回 60（但没必要 —— 宽窗口不会假绿，
     * 因为 `return null` 必须真的出现在 `accountId` 判断之后）。
     */
    expect(body, '★★ 必须挡掉空 accountId').toMatch(/typeof accountId !== 'string'[\s\S]{0,1200}?return null/)
  })
})
