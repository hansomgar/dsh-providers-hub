/**
 * 守卫：`unavailableIds` 的**数据来源**必须与 `reasonOf` 期望的形状一致。
 *
 * ## 我前两版为什么「测试全绿但线上不生效」
 *
 * 2026-12-01 用户三次报障「还是不行」，根因是：
 *
 * | 变量 | 真实形状 | `reasonOf` 期望 |
 * |---|---|---|
 * | `value.accounts`（`accounts`）| `{ accountId, nickname, balance }` **积分行** | — |
 * | `rotationState.accounts` | `{ id, nickname, policyBlocked, rateLimited }` **账号池条目** | ✅ 这个 |
 *
 * 我写成 `accounts.filter(a => reasonOf(a) !== null).map(a => a.id)`：
 * - 积分行没有 `.policyBlocked` / `.rateLimited` ⇒ `reasonOf` 恒 `null`
 * - 积分行没有 `.id` ⇒ 即使有值也取不到
 * ⇒ `unavailableIds` **恒为空集** ⇒ 沉底完全不生效。
 *
 * ⚠️ 而单元测试用的是**自己造的 row**（形状是账号池条目），
 *   所以测试全绿 —— **测试数据的形状与生产不一致**，这正是本仓
 *   failure-class「测试假绿」的典型形态。
 *
 * ## 本守卫怎么防
 *
 * 1. **源码级**：`unavailableIds` 的构造必须经过 `rowMetaOf(...)` 反查；
 * 2. **行为级**：用**真实形状**的积分行 + 真实形状的 `rotationState`
 *    跑一遍，断言受限账号确实沉底。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { orderCreditRows } from '../../plugin-src/client/badge-model.js'

const NOW = Date.UTC(2026, 11, 1, 7, 0, 0)
const DAY = 86_400_000

describe('★ unavailableIds 的数据来源（三次报障的根因）', () => {
  it('★★★ 源码：必须经 rowMetaOf 反查账号池条目，不得直接对积分行判原因', () => {
    const src = readFileSync(join(process.cwd(), 'plugin-src', 'client', 'usage-badge.js'), 'utf8')
    /** 找到 unavailableIds 那一段。 */
    const at = src.indexOf('unavailableIds: new Set(')
    expect(at, '必须存在 unavailableIds 构造').toBeGreaterThan(0)
    const seg = src.slice(at, at + 400)

    expect(
      seg,
      '★★★ 必须经 rowMetaOf 反查 —— 直接对 value.accounts 的积分行调 reasonOf 会恒得空集',
    ).toContain('rowMetaOf(')

    /**
     * ⚠️ 反向断言：**不得**出现「对 accounts 直接 filter + reasonOf」的形态。
     *   （那正是我前两版的写法）
     */
    expect(
      /accounts\s*\.\s*filter\(\s*\(\s*account\s*\)\s*=>\s*reasonOf\(\s*account\s*\)/.test(seg),
      '★★★ 不得对 accounts（积分行）直接调 reasonOf',
    ).toBe(false)
  })

  it('★★★ 行为：用**真实形状**跑一遍，受限账号必须沉底', () => {
    /**
     * ⚠️ 这里刻意用**生产的真实形状**：
     * - `value.accounts` 行：`{ accountId, nickname, balance }`
     * - `rotationState.accounts`：`{ id, nickname, policyBlocked }`
     *
     * 前两版用例用的是「row 本身就是账号池条目」的假形状 ⇒ 抓不到缺陷。
     */
    const rows = [
      { accountId: 'p2', nickname: 'somgarcon', balance: pkg(1) },
      { accountId: 'p4', nickname: 'clover', balance: pkg(1) },
      { accountId: 'b22', nickname: 'cupergar', balance: pkg(1) },      // 受限
      { accountId: 'b23', nickname: 'chenshuiguang', balance: pkg(1) }, // 受限
      { accountId: 'p1', nickname: 'wbyint00', balance: pkg(30) },
    ]
    const rotationAccounts = [
      { id: 'p2', nickname: 'somgarcon', position: 2 },
      { id: 'p4', nickname: 'clover', position: 4 },
      { id: 'b22', nickname: 'cupergar', position: 22, policyBlocked: true },
      { id: 'b23', nickname: 'chenshuiguang', position: 23, policyBlocked: true },
      { id: 'p1', nickname: 'wbyint00', position: 1 },
    ]

    /** 复刻生产的两步：先反查 meta，再判原因，最后取 meta.id。 */
    const rowMetaOf = (row: { accountId: string }) =>
      rotationAccounts.find((a) => a.id === row.accountId) ?? null
    const reasonOf = (meta: { policyBlocked?: boolean } | null) =>
      meta?.policyBlocked === true ? 'policy-blocked' : null

    const unavailableIds = new Set(
      rows
        .map((row) => rowMetaOf(row))
        .filter((meta) => meta !== null && reasonOf(meta) !== null)
        .map((meta) => meta!.id),
    )

    expect(unavailableIds.size, '★★★ 必须识别出 2 个受限账号').toBe(2)

    const { shown } = orderCreditRows(rows, {
      windowDays: 2, imminentDays: 1, now: NOW, expanded: true,
      rotationStartId: 'p2',
      unavailableIds,
    })
    const ids = shown.map((r: { accountId: string }) => r.accountId)
    const firstBlocked = ids.findIndex((id: string) => unavailableIds.has(id))
    const lastUsable = ids.reduce((acc: number, id: string, i: number) => (unavailableIds.has(id) ? acc : i), -1)

    expect(firstBlocked, '★★★ 受限账号必须全部在可用账号之后').toBeGreaterThan(lastUsable)
  })

  it('★★ 反向对照：若直接对积分行判原因（错误写法）⇒ 集合为空 ⇒ 沉底失效', () => {
    /**
     * 这条**刻意复现错误写法**，证明「为什么必须反查」。
     * 它同时说明：前两版用例若用积分行形状，会得到空集而不自知。
     */
    const rows = [
      { accountId: 'b1', nickname: 'blocked', balance: pkg(1) },
      { accountId: 'ok', nickname: 'ok', balance: pkg(30) },
    ]
    /** 错误写法：对积分行调 reasonOf（它读 .policyBlocked，积分行没有）。 */
    const reasonOfOnRow = (row: { accountId: string }) =>
      (row as { policyBlocked?: boolean }).policyBlocked === true ? 'policy-blocked' : null
    const wrong = new Set(rows.filter((r) => reasonOfOnRow(r) !== null).map((r) => r.accountId))
    expect(wrong.size, '错误写法必然得到空集').toBe(0)
  })
})

/** 造一个包（`days` 天后到期）。 */
function pkg(days: number) {
  return {
    packages: [{
      name: 'pkg', unit: '积分', remaining: 1000, total: 1000, used: 0, active: true,
      cycleStartTime: '', cycleEndTime: '', expiredTime: '',
      deductionEndTime: NOW + days * DAY,
    }],
  }
}
