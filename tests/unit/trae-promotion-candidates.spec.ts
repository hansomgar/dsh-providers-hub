import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { TraeAdapter } from '../../src/trae-adapter.js'
import { TRAE } from '../../src/trae-product.js'
import { isTraeMemberOnly } from '../../src/trae.js'

/**
 * ★★★ **`promotionCandidates()` 让徽标真正上色**（2026-12-03 用户报障）。
 *
 * ## 用户报障
 *
 * > 「图二是对话框模型选择列表，现在有闲时微标了，但是还是灰色的，
 * >   workbuddy 的微标可以是红色的有颜色的，而且不会跑到模型名字左边」
 *
 * ## 根因：trae 走的是「腿 2」（宿主 `<Tag>`），不是「腿 1」（插件直接 hex 上色）
 *
 * 宿主选择器的徽标有**两条**渲染路径（`plugin-src/client/model-label.js`）：
 *
 * | 路径 | 触发条件 | 上色方式 | 结果 |
 * |---|---|---|---|
 * | **腿 1**（本插件有候选）| `adapter.promotionCandidates()` 返回非空 | `style: { color, borderColor }` 直接 hex | **workbuddy 走这条，有颜色** |
 * | **腿 2**（外来渠道）| 没有候选 | `data-tone` 靠宿主 CSS | **trae 走这条，灰色** |
 *
 * `promotion.candidates` RPC 逐个问适配器要这个方法。**没有它 ⇒ 腿 2 ⇒ 灰**。
 *
 * ⇒ 给 trae 实现 `promotionCandidates()`，让它走腿 1。
 */

/** 造一个带远端目录的 adapter（`fetchRemoteModels` 注入，异步返回）。 */
function makeAdapter(models: readonly unknown[]) {
  return new TraeAdapter({
    credentialRef: 'probe',
    resolveCredential: async () => ({} as never),
    fetchImpl: fetch,
    fetchRemoteModels: async () => models as never,
    product: TRAE,
  })
}

/**
 * ⚠️ **必须构造「已解析」的 TraeRemoteModel**，不能传上游原始条目。
 *
 * `fetchRemoteModels` 的契约是返回**解析后**的 `TraeRemoteModel[]`
 *（`parseTraeBatchModelList` 的产物），不是 `config_info_list` 里的原始条目。
 * 我第一版直接传原始条目 ⇒ `offPeakDiscount` / `identityList` 都是 undefined
 * ⇒ 候选表恒空（三个用例全红，正好复现了真机现象）。
 */

/** 一个带闲时折扣的**已解析**模型。 */
function offPeakModel(id: string): Record<string, unknown> {
  return {
    id,
    name: id,
    usage: 'chat_completion',
    offPeakDiscount: {
      beforeRate: 0.12,
      rate: 0.06,
      discountPercent: 50,
      timeZone: 'Asia/Shanghai',
      windows: [{ startMinute: 1080, endMinute: 1440, weekdays: [1, 2, 3, 4, 5] }],
      windowsDeclared: true,
    },
  }
}

/** 一个**已解析**的会员专属模型。 */
function memberOnlyModel(id: string): Record<string, unknown> {
  return { id, name: id, usage: 'chat_completion', identityList: [5, 1, 2, 3, 100] }
}

describe('★★★ promotionCandidates 让徽标上色（腿 1）', () => {
  it('★★★ 有闲时折扣的模型必须进候选表', async () => {
    const adapter = makeAdapter([offPeakModel('deepseek-v4.1-flash')])
    await adapter.listModels('trae')
    /** 等异步目录落地 */
    await new Promise((r) => setTimeout(r, 50))
    const rows = adapter.promotionCandidates()
    expect(rows.length, '★★★ 必须有候选（否则走腿 2 ⇒ 灰色）').toBeGreaterThan(0)
    const row = rows.find((r) => r.modelId === 'deepseek-v4.1-flash')
    expect(row, '★★★ 该模型必须在候选表里').toBeDefined()
    expect(row!.promotion.badge.label, '★★ 文案是「闲时 5 折」').toBe('闲时 5 折')
    expect(
      row!.promotion.badge.color,
      '★★★ 必须有 color（腿 1 用 promotionChipColor 直接上色）',
    ).toBe('#1E90FF')
  })

  it('★★★ 会员专属的模型也必须进候选表', async () => {
    const adapter = makeAdapter([memberOnlyModel('kimi-k3.1-pro')])
    await adapter.listModels('trae')
    await new Promise((r) => setTimeout(r, 50))
    const rows = adapter.promotionCandidates()
    const row = rows.find((r) => r.modelId === 'kimi-k3.1-pro')
    expect(row, '★★★ 会员专属必须进候选表').toBeDefined()
    expect(row!.promotion.badge.label).toBe('会员专属')
    expect(row!.promotion.badge.color, '★★★ 会员专属 = 绿').toBe('#009273')
  })

  it('★★★ 同一模型的**两类**候选都要返回（不按优先级裁剪）', async () => {
    /**
     * ⚠️ 与 `rebuildPromotionIndex` 的关键差别：后者**每个模型只放一条**
     * （闲时折扣优先、会员专属让位），而本方法**两类都列**，
     * 让 `ModelLabel` 的 `selectPromotionAt` **按此刻的窗口**自己挑。
     */
    const both = {
      ...offPeakModel('both'),
      identityList: [5, 1, 2, 3, 100],
    }
    const adapter = makeAdapter([both])
    await adapter.listModels('trae')
    await new Promise((r) => setTimeout(r, 50))
    const rows = adapter.promotionCandidates().filter((r) => r.modelId === 'both')
    const labels = rows.map((r) => r.promotion.badge.label).sort()
    expect(
      labels,
      '★★★ 同一模型必须有两条候选（闲时 + 会员专属），让 selectPromotionAt 按窗口挑',
    ).toEqual(['会员专属', '闲时 5 折'])
  })

  it('★★ 没有徽标数据的模型不进候选表', async () => {
    const adapter = makeAdapter([{ config_name: 'plain' }])
    await adapter.listModels('trae')
    await new Promise((r) => setTimeout(r, 50))
    expect(adapter.promotionCandidates().length, '★ 无数据 ⇒ 无候选').toBe(0)
  })
})

describe('★★★ 接线守卫（源码级）', () => {
  const SRC = readFileSync(resolve(process.cwd(), 'src/trae-adapter.ts'), 'utf8')
  const RPC = readFileSync(resolve(process.cwd(), 'src/jet-hub-rpc.ts'), 'utf8')

  it('★★★ promotionCandidates 必须在 TraeAdapter 上实现', () => {
    expect(SRC, '★★★ 没有它 ⇒ 走腿 2 ⇒ 灰（正是本次报障）').toMatch(/promotionCandidates\(\)/)
  })

  it('★★★ 必须遍历 remoteMeta（目录落地后才有值）', () => {
    expect(SRC, '★★ 取数源必须是 remoteMeta').toMatch(/for \(const model of this\.remoteMeta\.values\(\)/)
  })

  it('★★★ promotion.candidates RPC 必须调 adapter.promotionCandidates', () => {
    expect(RPC, '★★★ RPC 必须问适配器要这个方法').toContain('adapter.promotionCandidates')
  })
})
