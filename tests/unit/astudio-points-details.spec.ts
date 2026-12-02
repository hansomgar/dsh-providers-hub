/**
 * astudio **逐笔积分到期分档**（2026-12-02 新增）。
 *
 * ## 缺陷本体
 *
 * `/points/balance` 只回**汇总标量** + 每池一个 `*NextExpireTime`（**下一笔**到期），
 * 于是 `buildAstudioBalance` 只能造 3 个池，每池挂一个「最早到期」时刻。
 *
 * 后果：9 笔不同到期日的积分（12-26 到次年 02-27）在面板上只显示成
 * 「赠送积分 1405，12-28 到期」—— 另外 8 笔的到期日**完全不可见**，
 * 「临期优先」的抢救语义在这个渠道上等于失效。
 *
 * ## 修法
 *
 * 新增 `/points/details`（端点从客户端 `studio-portal` 前端逆向得到，
 * 见 `astudio-credits.ts` 的 `ASTUDIO_POINTS_DETAILS_PATH` 注释），
 * 把**每一笔获得**折成一个 `CreditPackage`，各带自己的 `deductionEndTime`
 * ⇒ 前端 `splitCreditsByExpiry` 按**真实到期日**分档，与 buddy 系同构。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildAstudioPackagesFromDetails,
  parseAstudioPointsDetails,
  type AstudioPointsDetail,
} from '../../src/astudio-credits.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..')

/** 造一条明细（默认是「获得」）。 */
function grant(over: Partial<AstudioPointsDetail> = {}): AstudioPointsDetail {
  return {
    assetCode: 'GENERAL_POINTS',
    direction: 'CREDIT',
    operation: 'GRANT',
    amount: 100,
    balanceAfter: 100,
    sourceType: 'ACTIVITY',
    reason: '每日登录赠送',
    createTime: '2026-11-26T23:30:00',
    expireTime: '2026-12-26T23:30:00',
    ...over,
  }
}

/** 固定「现在」，让用例不随真实时间漂移。 */
const NOW = Date.parse('2026-12-02T12:00:00')

describe('★★★ parseAstudioPointsDetails：形状不认识必须回 undefined（不是 []）', () => {
  it('★ 正常响应 → 逐条解析出 expireTime', () => {
    const body = {
      flag: true,
      code: 0,
      data: {
        total: 1,
        pageNum: 1,
        pageSize: 100,
        items: [
          {
            assetCode: 'GENERAL_POINTS',
            direction: 'CREDIT',
            operation: 'GRANT',
            amount: 100,
            balanceAfter: 1422,
            sourceType: 'ACTIVITY',
            reason: '每日登录赠送',
            createTime: '2026-12-02T11:24:20',
            expireTime: '2027-01-02T11:24:20',
            deductions: [],
          },
        ],
      },
    }
    const items = parseAstudioPointsDetails(body)
    expect(items, '正常信封必须解析成功').toHaveLength(1)
    expect(items![0]!.expireTime, '★★ 逐笔到期时刻是本次新增的全部目的').toBe('2027-01-02T11:24:20')
    expect(items![0]!.amount).toBe(100)
    expect(items![0]!.reason).toBe('每日登录赠送')
  })

  /**
   * ★★★ **`undefined` 与 `[]` 语义不同**，这条是本次修复的安全边界。
   *
   * | 返回 | 含义 | 调用方行为 |
   * |---|---|---|
   * | `undefined` | 这次**没读到**（形状变了 / 端点挂了）| 回落旧的 3 池行为 |
   * | `[]` | 读到了，确实一笔都没有 | 分档为空 |
   *
   * 把前者当后者 ⇒ 面板显示「无积分」，而实际只是端点挂了。
   */
  it('★★★ 各种畸形形状 → undefined（不得回 []）', () => {
    const bad: unknown[] = [
      undefined,
      null,
      'not-json-object',
      42,
      [],
      {},
      { flag: false, data: { items: [] } },
      { flag: true },
      { flag: true, data: null },
      { flag: true, data: {} },
      { flag: true, data: { items: 'nope' } },
    ]
    for (const body of bad) {
      expect(parseAstudioPointsDetails(body), `畸形输入 ${JSON.stringify(body)} 必须回 undefined`).toBeUndefined()
    }
  })

  it('★★ 空 items 数组 → []（这是「读到了、确实没有」，不是 undefined）', () => {
    expect(parseAstudioPointsDetails({ flag: true, data: { items: [] } })).toEqual([])
  })

  it('★ 缺 amount 的条目被跳过（记 0 会造出「0 分」噪声行）', () => {
    const body = {
      flag: true,
      data: {
        items: [
          { assetCode: 'GENERAL_POINTS', direction: 'CREDIT', amount: 100, expireTime: '2026-12-26T00:00:00' },
          { assetCode: 'GENERAL_POINTS', direction: 'CREDIT', expireTime: '2026-12-27T00:00:00' },
          { assetCode: 'GENERAL_POINTS', direction: 'CREDIT', amount: 'x', expireTime: '2026-12-28T00:00:00' },
        ],
      },
    }
    const items = parseAstudioPointsDetails(body)
    expect(items, '只保留有合法 amount 的那一条').toHaveLength(1)
    expect(items![0]!.amount).toBe(100)
  })
})

describe('★★★ buildAstudioPackagesFromDetails：每笔一个包，各带自己的到期日', () => {
  /**
   * ★★★ **核心判据**：N 笔不同到期日的获得 ⇒ N 个包，**到期日各不相同**。
   *
   * 这正是旧实现的缺口：旧实现只有 3 个池、每池一个「最早到期」，
   * 于是 9 笔的到期信息被压成 3 个时刻。
   */
  it('★★★ 3 笔不同到期日 ⇒ 3 个包，deductionEndTime 各不相同', () => {
    const details = [
      grant({ amount: 100, expireTime: '2026-12-26T23:30:00' }),
      grant({ amount: 200, expireTime: '2026-12-28T10:00:00' }),
      grant({ amount: 300, expireTime: '2027-02-27T23:30:00' }),
    ]
    const pkgs = buildAstudioPackagesFromDetails(details, 600, NOW)
    expect(pkgs).toHaveLength(3)
    const times = pkgs.map((p) => p.deductionEndTime)
    expect(new Set(times).size, '★★★ 每笔的到期时刻必须独立保留').toBe(3)
    expect(pkgs.every((p) => typeof p.deductionEndTime === 'number')).toBe(true)
  })

  /**
   * ★★ **预算分配：按到期日从早到晚，先到期的先扣满。**
   *
   * 上游只给「每笔发了多少」，**不给「每笔还剩多少」**（实测：9 笔合计 1900，
   * 余额 1405 ⇒ 差额是消耗）。⇒ 必须自己按到期顺序分配剩余预算。
   *
   * 方向是**保守**的：把更多额度算进「快到期的」那一档，用户会更早被提醒，
   * 而不是以为额度还很充裕。
   */
  /**
   * ★★★ **FEFO：缺口必须落在「最早到期」那几笔，不是最晚那笔**（2026-12-02 修正）。
   *
   * ## 我第一版写反了（这是那条用例的旧期望）
   *
   * 第一版按「从早到晚」逐笔扣满，把缺口留在**最晚到期**那笔：
   *
   * ```
   * 3 批各 100、剩余 250（缺口 50）
   *   第一版（错）：[100, 100, 50]   ← 缺口落在最晚
   *   FEFO（对）：  [ 50, 100, 100]  ← 缺口落在最早
   * ```
   *
   * ## ⚠️ 为什么方向反了是**严重**缺陷
   *
   * 不是「数字小 50」，而是**紧急度信号被倒置**：最该抢救的那批（最早到期）
   * 显示满额，最不急的反而显示不足 ⇒ 用户会优先去用**错的**批次。
   *
   * 与 `raccoon-credits.ts` 的 `dailyPackagesOf` 记过的同一个错误同型
   *（该文件 2026-12-01 注释逐字写着「我第一版：12-07 那批 236 ❌ 缺口落在最晚」）。
   */
  it('★★★ FEFO：预算不足时缺口落在最早到期那笔（不是最晚）', () => {
    const details = [
      grant({ amount: 100, expireTime: '2026-12-26T00:00:00' }),
      grant({ amount: 100, expireTime: '2026-12-27T00:00:00' }),
      grant({ amount: 1000, expireTime: '2027-02-27T00:00:00' }),
    ]
    const pkgs = buildAstudioPackagesFromDetails(details, 250, NOW)
    /**
     * FEFO：从最晚往回填 ⇒ 最晚那笔拿满 1000？不，预算只有 250
     * ⇒ 最晚先拿 250，然后预算耗尽，最早两笔拿 0。
     *
     * ⚠️ 等等 —— 这里要看清「先到期的先被消耗」到底意味着什么：
     * 消耗先吃最早的 ⇒ 剩余集中在最晚的。
     * 所以 `[0, 0, 250]` 才是 FEFO 的正解。
     */
    expect(pkgs.map((p) => p.remaining), '★★★ FEFO：剩余集中在最晚到期那笔').toEqual([250])
    expect(pkgs[0]!.name, '★ 分到的是最晚那笔').toBe('每日登录赠送')
    expect(pkgs[0]!.deductionEndTime, '★ 到期日必须是最晚的').toBe(Date.parse('2027-02-27T00:00:00'))
  })

  /**
   * ★★★ **FEFO 的核心不变式**：每一笔的 `remaining` 必须**不超过**它的 `amount`，
   * 且**逐包之和 = 预算**。
   *
   * 这两条与方向无关，是任何正确实现都必须满足的守恒式。
   */
  it('★★★ 守恒式：逐包之和恒等于预算，且每笔不超额', () => {
    const details = [
      grant({ amount: 200, expireTime: '2026-12-26T00:00:00' }),
      grant({ amount: 100, expireTime: '2026-12-27T00:00:00' }),
      grant({ amount: 100, expireTime: '2026-12-28T00:00:00' }),
      grant({ amount: 100, expireTime: '2026-12-29T00:00:00' }),
      grant({ amount: 1000, expireTime: '2027-02-27T00:00:00' }),
    ]
    for (const budget of [0, 50, 495, 1500, 5000]) {
      const pkgs = buildAstudioPackagesFromDetails(details, budget, NOW)
      expect(
        pkgs.reduce((a, p) => a + p.remaining, 0),
        `预算 ${budget} 时逐包之和必须等于预算`,
      ).toBe(budget)
      for (const p of pkgs) {
        expect(p.remaining, `「${p.name}」不得超出原始发放额 ${p.total}`).toBeLessThanOrEqual(p.total)
      }
    }
  })

  /**
   * ★★★ **真实数据回归**（用户截图，2026-12-02）。
   *
   * 9 笔合计 1900、余额 1405 ⇒ 缺口 495，全部由**最早那几笔**承担。
   *
   * 这正是用户报障「现在你的计算不对」时看到的那份数据。
   */
  it('★★★ 用户截图的真实数据：缺口落在最早的 4 笔', () => {
    const details = [
      grant({ amount: 200, expireTime: '2026-12-26T23:30:20', reason: '完成新手引导奖励' }),
      grant({ amount: 100, expireTime: '2026-12-27T23:30:22' }),
      grant({ amount: 100, expireTime: '2026-12-28T00:02:41' }),
      grant({ amount: 100, expireTime: '2026-12-29T00:17:38' }),
      grant({ amount: 100, expireTime: '2026-12-30T11:24:39' }),
      grant({ amount: 100, expireTime: '2026-12-31T10:55:45' }),
      grant({ amount: 100, expireTime: '2027-01-01T10:07:34' }),
      grant({ amount: 100, expireTime: '2027-01-02T11:24:20' }),
      grant({ amount: 1000, expireTime: '2027-02-27T23:30:08', reason: '客户端下载奖励' }),
    ]
    const pkgs = buildAstudioPackagesFromDetails(details, 1405, NOW)
    /** 最早的 4 笔被吃光（200+100+100+100 = 500 > 495）⇒ 只留 12-29 那笔 5 分。 */
    const byEnd = [...pkgs].sort((a, b) => (a.deductionEndTime ?? 0) - (b.deductionEndTime ?? 0))
    expect(byEnd.map((p) => p.remaining), '★★★ 缺口必须落在最早那几笔').toEqual([5, 100, 100, 100, 100, 1000])
    expect(
      byEnd[0]!.deductionEndTime,
      '★ 最早活下来的是 12-29 那笔（前 3 笔已被吃光）',
    ).toBe(Date.parse('2026-12-29T00:17:38'))
    expect(byEnd.reduce((a, p) => a + p.remaining, 0)).toBe(1405)
  })

  /**
   * ★★★ **必须按到期日升序分配 —— 输入乱序也要给出同一结果**（2026-12-02 变异实测）。
   *
   * ## 为什么需要这条（上一版守卫无牙）
   *
   * 上一条用例的输入**本来就是升序** ⇒ 把 `sort` 整个删掉仍然全绿
   * （`sort` 返回 0 时顺序不变，而输入恰好已排好）。
   *
   * 而真实明细是**按 `createTime` 倒序**返回的（最新在前），与到期日顺序
   * **不一致**：`createTime` 越晚 ⇒ `expireTime` 通常也越晚，但**发放顺序与
   * 到期顺序没有保证**（实测 11-26 那批有三笔同一秒发放、到期日却不同）。
   *
   * ⇒ 判据必须是「**乱序输入**给出与升序输入**逐字节相同**的结果」。
   */
  it('★★★ 乱序输入必须给出与升序输入完全相同的结果（排序不能省）', () => {
    const asc = [
      grant({ amount: 100, expireTime: '2026-12-26T00:00:00', reason: '早' }),
      grant({ amount: 100, expireTime: '2026-12-27T00:00:00', reason: '中' }),
      grant({ amount: 1000, expireTime: '2027-02-27T00:00:00', reason: '晚' }),
    ]
    /** 同样的三笔，**倒序**传入（模拟上游按 createTime 倒序返回）。 */
    const shuffled = [asc[2]!, asc[0]!, asc[1]!]

    const fromAsc = buildAstudioPackagesFromDetails(asc, 250, NOW)
    const fromShuffled = buildAstudioPackagesFromDetails(shuffled, 250, NOW)

    expect(
      fromShuffled.map((p) => ({ name: p.name, remaining: p.remaining, end: p.deductionEndTime })),
      '★★★ 输入顺序不得影响分配结果（必须按到期日排序后再分配）',
    ).toEqual(fromAsc.map((p) => ({ name: p.name, remaining: p.remaining, end: p.deductionEndTime })))
    /** ★ 正向对照：FEFO 下剩余确实集中在最晚那笔（不是碰巧相等）。 */
    expect(fromAsc.map((p) => p.remaining), '★★ FEFO：剩余集中在最晚').toEqual([250])
  })

  it('★★ 预算充足时每笔都拿满（多出的预算补成「到期未知」包）', () => {
    const details = [
      grant({ amount: 100, expireTime: '2026-12-26T00:00:00' }),
      grant({ amount: 200, expireTime: '2027-02-27T00:00:00' }),
    ]
    const pkgs = buildAstudioPackagesFromDetails(details, 500, NOW)
    /**
     * ⚠️ **三**个包，不是两个：两笔各拿满（100 + 200 = 300），
     * 剩下的 200 预算无处归属 ⇒ 补成「到期未知」包。
     *
     * 这是**刻意**的（见 `budget > 0` 那段注释）：丢掉那 200 会让
     * 「逐包之和 < totalBalance」，面板总额与明细对不上，
     * 用户会以为插件算错了。
     */
    expect(pkgs).toHaveLength(3)
    expect(pkgs.slice(0, 2).map((p) => p.remaining)).toEqual([100, 200])
    expect(pkgs[2]!.remaining, '★★ 多出的预算补成兜底包').toBe(200)
    expect(pkgs[2]!.expiryUnknown, '★★ 兜底包必须标「到期未知」').toBe(true)
    expect(pkgs.reduce((a, p) => a + p.remaining, 0)).toBe(500)
  })

  /**
   * ⚠️ `total` 必须是**这笔当初发了多少**（`amount`），不是分配后的 `remaining`。
   *
   * 拿 `remaining` 当分母会让面板出现 `50/50` 这种「分母跟着余额跑」的假读数
   * —— 本仓 `CreditPackage.totalKnown` 那条注释记过同型缺陷（用户 2026-11-05 报障）。
   */
  it('★★ total 用原始 amount（不是分配后的 remaining），避免「分母跟着余额跑」', () => {
    const pkgs = buildAstudioPackagesFromDetails([grant({ amount: 1000 })], 400, NOW)
    expect(pkgs[0]!.total, '★★ total 是原始发放额').toBe(1000)
    expect(pkgs[0]!.remaining).toBe(400)
    expect(pkgs[0]!.used).toBe(600)
  })

  /**
   * ★★ **消耗记录（DEBIT）不得折成包**：它没有 `expireTime`（恒 `null`），
   * 当包会造出一堆「无到期日」的假永久包。
   */
  it('★★ DEBIT 记录不折成包', () => {
    const details = [
      grant({ amount: 100 }),
      grant({ direction: 'DEBIT', operation: 'CONSUME', amount: 50, expireTime: '' }),
    ]
    const pkgs = buildAstudioPackagesFromDetails(details, 100, NOW)
    expect(pkgs).toHaveLength(1)
    expect(pkgs[0]!.remaining).toBe(100)
  })

  /**
   * ★★ **星火池（非 `GENERAL_POINTS`）不得混进来**。
   *
   * 星火是独立池、不参与主池合计（`buildAstudioBalance` 的既有口径）。
   * 混进来会让「逐包之和 = totalBalance」这条自洽关系被打破。
   */
  it('★★ 非 GENERAL_POINTS 的记录不折成包', () => {
    const details = [
      grant({ amount: 100 }),
      grant({ assetCode: 'SPARK_POINTS', amount: 999 }),
    ]
    const pkgs = buildAstudioPackagesFromDetails(details, 100, NOW)
    expect(pkgs).toHaveLength(1)
    expect(pkgs[0]!.remaining).toBe(100)
  })

  /**
   * ★★ **已过期的笔必须被剔除**（上游明细窗口 365 天，早过期的记录仍在里面）。
   *
   * ## ⚠️ 上一版这条用例**无牙**（2026-12-02 变异实测）
   *
   * 旧用例是「已过期 100 + 未过期 200、预算 200」：
   * FEFO 从最晚往回填 ⇒ 未过期那笔拿满 200、预算耗尽 ⇒ 已过期那笔本来也拿不到 0
   * ⇒ **不剔除也得到同样结果**，删掉过滤条件仍然全绿。
   *
   * ⇒ 必须构造「**预算足够多**」的场景：这样不剔除的话，已过期那笔会真的分到额度，
   *   结果与剔除时**明显不同**。
   */
  it('★★ 已过期的笔被剔除（预算充足时也不能给它分额度）', () => {
    const details = [
      /** 早于 NOW ⇒ 已过期，必须剔除。 */
      grant({ amount: 100, expireTime: '2026-01-01T00:00:00', reason: '已过期' }),
      grant({ amount: 200, expireTime: '2027-01-01T00:00:00', reason: '未过期' }),
    ]
    /** ⚠️ 预算 300 = 全部发放额 ⇒ 不剔除的话已过期那笔会分到 100。 */
    const pkgs = buildAstudioPackagesFromDetails(details, 300, NOW)
    expect(
      pkgs.map((p) => p.name),
      '★★ 已过期那笔不得出现（只会剩「未过期」+ 可能的兜底包）',
    ).not.toContain('已过期')
    const live = pkgs.find((p) => p.name === '未过期')
    expect(live?.remaining, '★ 只有未过期那笔拿额度').toBe(200)
    /**
     * ★★ 剩下的 100 预算必须补成「到期未知」兜底包
     * （因为上游说总余额 300，而可归属的只有 200）。
     */
    expect(pkgs).toHaveLength(2)
    expect(pkgs[1]!.expiryUnknown).toBe(true)
    expect(pkgs[1]!.remaining).toBe(100)
  })

  /**
   * ★★ **已过期的笔不得把 `deductionEndTime` 带进结果**（哪怕额度是 0）。
   *
   * 0 额度的包会让面板多一行「0/100 · 已过期」的噪声，
   * 而它对应的额度上游早已清零 —— 显示它等于谎报「你还欠着这笔」。
   */
  it('★★ 已过期的笔连 0 额度包都不产出', () => {
    const pkgs = buildAstudioPackagesFromDetails(
      [grant({ amount: 100, expireTime: '2026-01-01T00:00:00' })],
      100,
      NOW,
    )
    expect(pkgs.every((p) => p.deductionEndTime !== Date.parse('2026-01-01T00:00:00'))).toBe(true)
  })

  /**
   * ★★★ **预算没分完必须补一个「到期未知」包**，而不是丢掉。
   *
   * 丢掉会让「逐包之和 < totalBalance」⇒ 面板总额与明细对不上，
   * 用户会以为插件算错了。
   *
   * ⚠️ 而且这个包必须置 `expiryUnknown: true`（**不是**当永久）——
   * 本仓红线 IKTLMX：「拿不到日期」不等于「永不到期」。
   */
  it('★★★ 预算没分完 ⇒ 补「到期未知」包（不是丢掉，也不是当永久）', () => {
    const details = [grant({ amount: 100 })]
    const pkgs = buildAstudioPackagesFromDetails(details, 500, NOW)
    expect(pkgs).toHaveLength(2)
    const filler = pkgs[1]!
    expect(filler.remaining, '★★ 差额必须补上').toBe(400)
    expect(filler.expiryUnknown, '★★ 必须标「到期未知」，不得当永久').toBe(true)
    expect(pkgs.reduce((a, p) => a + p.remaining, 0), '★★ 逐包之和必须等于 total').toBe(500)
  })

  it('★ 无可用记录 ⇒ 空数组（调用方据此回落旧的 3 池行为）', () => {
    expect(buildAstudioPackagesFromDetails([], 100, NOW)).toEqual([])
    expect(buildAstudioPackagesFromDetails([grant({ direction: 'DEBIT' })], 100, NOW)).toEqual([])
  })

  /**
   * ⚠️ **到期时刻解析不出来**（上游改成别的格式）⇒ 该包置 `expiryUnknown`，
   * **不得**编造一个时刻，也不得当成永久。
   */
  it('★★ 到期时刻解析不出来 ⇒ expiryUnknown（不编造、不当永久）', () => {
    const pkgs = buildAstudioPackagesFromDetails(
      [grant({ amount: 100, expireTime: '不是时间' })],
      100,
      NOW,
    )
    expect(pkgs).toHaveLength(1)
    expect(pkgs[0]!.deductionEndTime).toBeUndefined()
    expect(pkgs[0]!.expiryUnknown, '★★ 解析不出来必须标未知').toBe(true)
  })
})

describe('★★ 接线：明细必须真的接到 fetchAstudioBalanceDetailed 里', () => {
  const src = readFileSync(join(REPO, 'src', 'astudio-credits.ts'), 'utf8')
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n')

  it('★★★ 定义了 /points/details 端点', () => {
    expect(code).toMatch(/ASTUDIO_POINTS_DETAILS_PATH\s*=\s*['"]\/points\/details['"]/)
  })

  it('★★★ fetchAstudioBalanceDetailed 真的调用明细并替换 packages', () => {
    expect(code, '★★ 必须拉明细').toMatch(/fetchAstudioPointsDetails\(/)
    expect(code, '★★ 必须把逐笔折成包').toMatch(/buildAstudioPackagesFromDetails\(/)
    expect(code, '★★ 必须替换 packages').toMatch(/packages:\s*\[\.\.\.perGrant/)
  })

  /**
   * ★★★ **行为级：明细必须真的改变 `packages`**（2026-12-02 变异实测）。
   *
   * ## 为什么需要这条（上一版守卫无牙）
   *
   * 上一版只做源码文本断言（`toMatch(/fetchAstudioPointsDetails\(/)`）。
   * 把 `if (balance.total > 0) {` 改成 `if (false && balance.total > 0) {`
   * 之后：**函数定义仍在**、**调用文本仍在** ⇒ 文本断言全绿，
   * 而明细实际上一次都不拉。
   *
   * ⇒ 必须用**注入 fetcher 的真调用**验行为：喂一个只回「1 笔」的假服务端，
   *   断言返回的 `packages` 是**逐笔**形态（含该笔自己的到期时刻），
   *   而不是旧的 3 个汇总池。
   */
  it('★★★ 行为级：明细接口可用时 packages 变成逐笔形态', async () => {
    const { fetchAstudioBalanceDetailed } = await import('../../src/astudio-credits.js')
    const { ASTUDIO } = await import('../../src/astudio-product.js')

    const calls: string[] = []
    const fetcher = (async (input: unknown) => {
      const url = String(input)
      calls.push(url)
      /** 余额端点：只给汇总（模拟上游真实形状）。 */
      if (url.includes('/points/balance')) {
        return new Response(JSON.stringify({
          flag: true,
          code: 0,
          data: {
            totalAmount: 300,
            totalBalance: 250,
            memberTotal: 0,
            memberBalance: 0,
            buyTotal: 0,
            buyBalance: 0,
            activityTotal: 300,
            activityBalance: 250,
            memberNextExpireTime: null,
            buyNextExpireTime: null,
            activityNextExpireTime: '2026-12-28T00:00:00',
            sparkTotalAmount: 0,
            sparkTotalBalance: 0,
          },
        }), { status: 200 })
      }
      /** 明细端点：**两笔**不同到期日。 */
      if (url.includes('/points/details')) {
        const isCredit = url.includes('direction=CREDIT')
        return new Response(JSON.stringify({
          flag: true,
          code: 0,
          data: {
            total: isCredit ? 2 : 0,
            pageNum: 1,
            pageSize: 100,
            items: isCredit
              ? [
                { assetCode: 'GENERAL_POINTS', direction: 'CREDIT', operation: 'GRANT', amount: 100, reason: 'A', createTime: '2026-12-01T00:00:00', expireTime: '2026-12-26T00:00:00' },
                { assetCode: 'GENERAL_POINTS', direction: 'CREDIT', operation: 'GRANT', amount: 200, reason: 'B', createTime: '2026-12-02T00:00:00', expireTime: '2027-02-27T00:00:00' },
              ]
              : [],
          },
        }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch

    const credential = {
      access_token: 'k',
      account_id: 'a',
      sso_session_id: 's',
      token: 't',
    }
    const result = await fetchAstudioBalanceDetailed(credential as never, {
      fetcher,
      product: ASTUDIO,
    })

    expect(result.error, '不得失败').toBeUndefined()
    const pkgs = result.balance!.packages
    /** ★★★ 逐笔形态：两笔各有自己的到期日 ⇒ 不是旧的 3 个汇总池。 */
    expect(pkgs.length, '★★★ 必须是逐笔形态（2 笔 + 可能的兜底）').toBeGreaterThanOrEqual(2)
    const ends = pkgs.filter((p) => p.name === 'A' || p.name === 'B').map((p) => p.deductionEndTime)
    expect(ends, '★★★ 两笔必须各带自己的到期时刻').toEqual([
      Date.parse('2026-12-26T00:00:00'),
      Date.parse('2027-02-27T00:00:00'),
    ])
    expect(calls.some((u) => u.includes('/points/details')), '★★ 必须真的请求了明细端点').toBe(true)
  })

  /**
   * ★★ **星火池必须保留**：它是独立池，而逐笔只折 `GENERAL_POINTS`
   * ⇒ 不显式保留会让「星火积分」整块从面板消失（用户以为被清零）。
   */
  it('★★ 星火池必须保留在结果里', () => {
    expect(code, '★★ 必须过滤出星火包并拼回').toMatch(/startsWith\('星火积分'\)/)
  })

  /**
   * ★★ **明细失败必须静默回落**：它挂了就用原来的 3 个汇总池，
   * 而不是让整个积分查询失败（那样用户连总额都看不到）。
   */
  it('★★ 明细失败不得让整次查询失败', () => {
    /** 取数函数内部失败一律 `return undefined`，绝不 `throw`。 */
    const fn = code.slice(code.indexOf('export async function fetchAstudioPointsDetails'))
    const body = fn.slice(0, fn.indexOf('\n}\n'))
    expect(body, '★★ 失败必须 return undefined').toMatch(/return undefined/)
    expect(body, '★★ 不得 throw').not.toMatch(/\bthrow\b/)
  })
})
