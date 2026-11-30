/**
 * 「循环起点不可用 ⇒ 切换循环」—— 前后端逐字节同构（2026-11-30）。
 *
 * ## 用户报障（原话）
 *
 * > 「这里选择了位次5 作为轮换起点，当它没有短临积分后，它就禁用了，
 * >   这个没问题，交出首位，但是为什么首位是位次1，
 * >   应该是位次5 的后面也就是位次6 呀，选择了位次5 作为循环起点，
 * >   所以排序要从 5 开始，**5678-1234** 这样，当 5 不可用了，
 * >   则变成 **678-1234-5** 这样呀」
 *
 * > 「选择轮换起点要记得这是起点，循环起点，所以作为一个原则，
 * >   **循环起点不可用，则切换循环**」
 *
 * ## 修的是什么
 *
 * 旧实现把「起点所在档」当锚点做**档内循环**。起点掉到 `none` 档时，
 * `none` 档在档序里排最后 ⇒ 其它档整档追加在前面 ⇒
 * 输出 `1 2 3 4 6 7 8 | 5`（从位次1 开始 —— 正是用户看到的错误）。
 *
 * ⇒ 改成**两条独立坐标轴**：
 * - 循环轴 = **池位次**（从起点的下一位开始绕）；
 * - 可用性轴 = 档位元组（不可用的沉底）。
 *
 * ## ⚠️ 必须同时守的三条
 *
 * | # | 不变量 |
 * |---|---|
 * | ① | **起点不可用** ⇒ 从池位次的下一位开始绕 |
 * | ② | **起点可用**（哪怕档位变了/无快照）⇒ 从**起点本身**开始绕 |
 * | ③ | 环切必须两段都取 —— 只取一半会让账号**静默消失** |
 */
import { describe, expect, it } from 'vitest'
import {
  rotateFromPreferred,
  splitBuddyCreditsByExpiry,
  buddyTierRank,
  BUDDY_BALANCE_TIER,
} from '../../src/buddy-balance-rank.js'

const DAY = 86_400_000

/** 造一个后端账号条目（`rotateFromPreferred` 真正吃的形状）。 */
const acct = (id: string, imm: number, lt: number) => ({
  id,
  imminentBalance: imm,
  expiringBalance: imm,
  longTermBalance: lt,
  permanentBalance: 0,
  tier: 0,
})

const ids = (list: readonly { id: string }[]) => list.map((a) => a.id)

/** 8 个号：p1..p8，`unusable` 那个完全没有额度。 */
const rowOf = (n: number, unusable = 'p5') =>
  Array.from({ length: n }, (_, i) => {
    const id = `p${i + 1}`
    return id === unusable ? acct(id, 0, 0) : acct(id, 100, 3400)
  })

const poolOf = (n: number) => Array.from({ length: n }, (_, i) => `p${i + 1}`)

describe('循环起点不可用 ⇒ 切换循环（后端）', () => {
  it('★★★ 起点 p5 不可用 ⇒ 从 p6 开始绕（用户核心场景）', () => {
    const ranked = rowOf(8)
    const out = rotateFromPreferred(ranked, {
      allowPermanent: false,
      rotationStartId: 'p5',
      rotationStartTier: 'imminent',
      enabledAccountIds: poolOf(8),
    })
    expect(ids(out), '起点不可用 ⇒ 678-1234-5').toEqual(
      ['p6', 'p7', 'p8', 'p1', 'p2', 'p3', 'p4', 'p5'],
    )
  })

  it('★★★ 环切不许丢账号（总数必须守恒）', () => {
    const ranked = rowOf(8)
    const out = rotateFromPreferred(ranked, {
      allowPermanent: false,
      rotationStartId: 'p5',
      rotationStartTier: 'imminent',
      enabledAccountIds: poolOf(8),
    })
    expect(out.length, '8 个号进 ⇒ 8 个号出（曾出现只剩 4 个的缺陷）').toBe(8)
    expect(new Set(ids(out)).size, '不得重复').toBe(8)
  })

  it('★★ 起点 p1（首位）不可用 ⇒ 从 p2 开始', () => {
    const ranked = rowOf(4, 'p1')
    const out = rotateFromPreferred(ranked, {
      allowPermanent: false,
      rotationStartId: 'p1',
      rotationStartTier: 'imminent',
      enabledAccountIds: poolOf(4),
    })
    expect(ids(out)).toEqual(['p2', 'p3', 'p4', 'p1'])
  })

  it('★★ 起点 p4（末位）不可用 ⇒ 绕回 p1', () => {
    const ranked = rowOf(4, 'p4')
    const out = rotateFromPreferred(ranked, {
      allowPermanent: false,
      rotationStartId: 'p4',
      rotationStartTier: 'imminent',
      enabledAccountIds: poolOf(4),
    })
    expect(ids(out), '末位不可用 ⇒ 绕回开头，它自己沉底').toEqual(['p1', 'p2', 'p3', 'p4'])
  })

  it('★★★ 起点**可用** ⇒ 从起点本身开始绕（不是下一位）', () => {
    const ranked = rowOf(8, 'none')   // 全部可用
    const out = rotateFromPreferred(ranked, {
      allowPermanent: false,
      rotationStartId: 'p5',
      rotationStartTier: 'imminent',
      enabledAccountIds: poolOf(8),
    })
    expect(ids(out), '起点可用 ⇒ 循环起点就是它自己').toEqual(
      ['p5', 'p6', 'p7', 'p8', 'p1', 'p2', 'p3', 'p4'],
    )
  })

  it('★★ 起点在池里但不在候选集（被封禁）⇒ 从池下一位的候选开始', () => {
    /** 候选只有 a/c/e；池是 a..e ⇒ 起点 b 被封禁。 */
    const candidates = [acct('a', 100, 0), acct('c', 100, 0), acct('e', 100, 0)]
    const out = rotateFromPreferred(candidates, {
      rotationStartId: 'b',
      enabledAccountIds: ['a', 'b', 'c', 'd', 'e'],
      rotationStartTier: 'imminent',
    })
    expect(ids(out), 'b 之后第一个候选是 c ⇒ c e a').toEqual(['c', 'e', 'a'])
  })

  it('★ 起点连池里都没有（已删除）⇒ 原样返回', () => {
    const ranked = rowOf(4)
    const out = rotateFromPreferred(ranked, {
      allowPermanent: false,
      rotationStartId: 'ghost',
      rotationStartTier: 'imminent',
      enabledAccountIds: poolOf(4),
    })
    expect(ids(out)).toEqual(['p1', 'p2', 'p3', 'p4'])
  })

  it('★★ 全不可用 ⇒ 原样返回（交给上层报真实原因）', () => {
    const allNone = Array.from({ length: 4 }, (_, i) => acct(`p${i + 1}`, 0, 0))
    const out = rotateFromPreferred(allNone, {
      allowPermanent: false,
      rotationStartId: 'p2',
      rotationStartTier: 'imminent',
      enabledAccountIds: poolOf(4),
    })
    expect(ids(out)).toEqual(['p1', 'p2', 'p3', 'p4'])
  })

  it('★★ 档位仍然生效：不可用的沉底（哪怕它被环切到了前面）', () => {
    /** p5 不可用，但它在池里排名靠后 ⇒ 环切后仍沉底。 */
    const ranked = rowOf(8)
    const out = rotateFromPreferred(ranked, {
      allowPermanent: false,
      rotationStartId: 'p5',
      rotationStartTier: 'imminent',
      enabledAccountIds: poolOf(8),
    })
    expect(out[out.length - 1].id, '不可用的起点必须沉底').toBe('p5')
  })
})

describe('前后端对拍：同一份输入必须给出同一结果', () => {
  it('★★★ 起点不可用的三种位置，两端逐字节同构', async () => {
    const fe = await import('../../plugin-src/client/badge-model.js')
    const NOW = Date.now()

    /**
     * ⚠️ 两端吃不同形状：后端 `{imminentBalance,...}`，前端 `{packages}`。
     *   造同一个语义的两份输入。
     */
    const mkRow = (id: string, imm: number, lt: number) => ({
      accountId: id,
      balance: {
        total: imm + lt,
        packages: [
          ...(imm > 0 ? [{
            name: 'I', unit: 'credits', remaining: imm, total: imm, used: 0, active: true,
            cycleStartTime: '', cycleEndTime: '', expiredTime: '',
            deductionEndTime: NOW + 0.5 * DAY,
          }] : []),
          ...(lt > 0 ? [{
            name: 'L', unit: 'credits', remaining: lt, total: lt, used: 0, active: true,
            cycleStartTime: '', cycleEndTime: '', expiredTime: '',
            deductionEndTime: NOW + 100 * DAY,
          }] : []),
        ],
        expiredTotal: 0,
      },
    })

    for (const unusable of ['p1', 'p5', 'p8']) {
      const beRows = rowOf(8, unusable)
      const feRows = beRows.map((r) => mkRow(r.id, r.imminentBalance, r.longTermBalance))

      const be = rotateFromPreferred(beRows, {
        allowPermanent: false,
        rotationStartId: unusable,
        rotationStartTier: 'imminent',
        enabledAccountIds: poolOf(8),
      })

      const feOut = fe.orderCreditRows(feRows, {
        limit: 99, expanded: true, strictManualOrder: false, locked: false,
        windowDays: 2, imminentDays: 1,
        imminentFloor: 0, expiringFloor: 0, longTermFloor: 0,
        now: NOW,
        rotationStartId: unusable,
        tierAtSelection: 'imminent',
        enabledAccountIds: poolOf(8),
      })

      expect(
        feOut.shown.map((r: { accountId: string }) => r.accountId),
        `起点 ${unusable}：前端必须与后端逐字节同构`,
      ).toEqual(ids(be))
    }
  })
})

describe('前置：档位判定口径', () => {
  it('★ 空余额 ⇒ none 档（不可用判据的基准）', () => {
    const empty = { expiringBalance: 0, imminentBalance: 0, longTermBalance: 0, permanentBalance: 0 }
    expect(buddyTierRank(empty, { allowPermanent: true })[0]).toBe(BUDDY_BALANCE_TIER.none)
  })

  it('★ 有临期 ⇒ imminent 档', () => {
    const has = { expiringBalance: 100, imminentBalance: 100, longTermBalance: 0, permanentBalance: 0 }
    expect(buddyTierRank(has, { allowPermanent: true })[0]).toBe(BUDDY_BALANCE_TIER.imminent)
  })

  it('★ split 与 rank 口径一致（临期包 ⇒ imminent）', () => {
    const balance = {
      total: 100,
      packages: [{
        name: 'I', unit: 'credits', remaining: 100, total: 100, used: 0, active: true,
        cycleStartTime: '', cycleEndTime: '', expiredTime: '',
        deductionEndTime: Date.now() + 0.5 * DAY,
      }],
      expiredTotal: 0,
    }
    const sp = splitBuddyCreditsByExpiry(balance, Date.now(), 15 * DAY, 5 * DAY)
    expect(sp?.imminent, '临期包必须落 imminent').toBe(100)
  })
})
