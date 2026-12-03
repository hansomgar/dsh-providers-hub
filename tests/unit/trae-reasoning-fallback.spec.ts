import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { TraeAdapter } from '../../src/trae-adapter.js'
import { TRAE } from '../../src/trae-product.js'

/**
 * ★★★ **TRAE 思考强度静态兜底表**（2026-12-03 用户要求）。
 *
 * ## 用户要求
 *
 * > 「把 trae 的思考强度按照现有的上游返回做一个静态表用于兜底」
 *
 * ## 改前的缺口
 *
 * `reasoningFor()` 只查 `remoteMeta`：
 *
 * ```ts
 * const config = this.remoteMeta.get(model)?.reasoningConfig
 * if (config === undefined) return undefined   // ← 冷启动/离线时档位全没了
 * ```
 *
 * ⇒ **冷缓存（首屏还没拉到目录）或离线**时，所有模型的思考强度选择器**消失**，
 *   用户会以为「这家不支持思考」。这与 `contextWindow` / `maxTokens` 早已走
 *   兜底表是同一个缺口。
 *
 * ## 数据来源（真机快照，2026-12-03 20:55）
 *
 * 拉 `batch_get_detail_param` 全量目录（609 条），`parseTraeBatchModelList`
 * 产物里带 `reasoningConfig` 的 **22 个模型**逐条落表；
 * 同时把整张 `fallbackModels` 从旧快照（32 条，与上游大面积不匹配）
 * **重建为上游真实 38 条**。
 */

/** 冷启动 adapter（不给 `fetchRemoteModels` ⇒ 远端永不可用）。 */
function coldAdapter() {
  return new TraeAdapter({
    credentialRef: 'probe',
    resolveCredential: async () => ({} as never),
    fetchImpl: fetch,
    product: TRAE,
  })
}

describe('★★★ 静态表必须与上游快照一致', () => {
  it('★★★ fallbackModels 必须是重建后的 38 条', () => {
    expect(
      TRAE.fallbackModels.length,
      '★★★ 旧快照 32 条与上游大面积不匹配（18 个上游模型不在表里），已重建为 38 条',
    ).toBe(38)
  })

  it('★★★ 上游有档位的 22 个模型必须都带 reasoning', () => {
    const withReasoning = TRAE.fallbackModels.filter((m) => m.reasoning !== undefined)
    expect(withReasoning.length, '★★★ 上游 22 个模型有 reasoning_effort_config').toBe(22)
  })

  it('★★★ 关键新模型必须在表里（旧快照缺它们）', () => {
    /**
     * ⚠️ 旧 `fallbackModels` 停留在更早的版本：实测上游 38 个模型里
     *   **18 个不在旧表里**（含下方这几个主力模型）。
     */
    const ids = new Set(TRAE.fallbackModels.map((m) => m.id))
    for (const id of ['glm-5.4', 'glm-5.3', 'glm-5.3-flash', 'glm-5.3-flashx', 'deepseek-v4.1-flash', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'qwen4-max', 'qwen3.8-max', 'minimax-m3.1-flash', 'step-5-preview']) {
      expect(ids.has(id), `★★★ ${id} 是上游现役模型，旧快照缺它`).toBe(true)
    }
  })

  it('★★★ 档位内容必须与上游快照逐字一致（抽样）', () => {
    const byId = new Map(TRAE.fallbackModels.map((m) => [m.id, m]))
    /** glm 系默认 extra_high */
    expect(byId.get('glm-5.4')!.reasoning).toEqual({
      options: ['light', 'high', 'extra_high'],
      defaultLevel: 'extra_high',
      supportThinking: true,
    })
    /** deepseek / qwen / step 系默认 high */
    expect(byId.get('deepseek-v4.1-flash')!.reasoning).toEqual({
      options: ['light', 'high', 'extra_high'],
      defaultLevel: 'high',
      supportThinking: true,
    })
    expect(byId.get('qwen4-max')!.reasoning).toEqual({
      options: ['light', 'high', 'extra_high'],
      defaultLevel: 'high',
      supportThinking: true,
    })
    /** Doubao 系只有两档 */
    expect(byId.get('Doubao-Seed-2.1-Pro')!.reasoning).toEqual({
      options: ['light', 'high'],
      defaultLevel: 'high',
      supportThinking: true,
    })
  })

  it('★★★ 上游明确「不支持思考」的模型也必须落表（supportThinking: false）', () => {
    /**
     * ⚠️ 「不知道 ≠ 明确没有」：这 5 个模型上游下发的是
     *   `{options: [], supportThinking: false}` = **明确说不支持**。
     *   落表后 `reasoningFor` 正确返回 undefined（不画选择器），
     *   与「我们没这个模型的资料」在数据层可区分。
     */
    const byId = new Map(TRAE.fallbackModels.map((m) => [m.id, m]))
    for (const id of ['Doubao-Seed-Evolving', 'mimo-v2.6-flash', 'mimo-v2.6-pro', 'minimax-m3', 'multimodal_image_kimi-k2.5']) {
      const cfg = byId.get(id)!.reasoning
      expect(cfg, `★★★ ${id} 必须落表`).toBeDefined()
      expect(cfg!.supportThinking, `★★ ${id} 上游明确说不支持`).toBe(false)
    }
  })

  it('★★ 顺序必须是强度序（弱 → 强），不得重排', () => {
    const byId = new Map(TRAE.fallbackModels.map((m) => [m.id, m]))
    for (const id of ['glm-5.4', 'deepseek-v4.1-flash', 'qwen4-max', 'kimi-k3']) {
      expect(
        byId.get(id)!.reasoning!.options,
        `★★ ${id} 的档位顺序 = 强度序（上游原样）`,
      ).toEqual(['light', 'high', 'extra_high'])
    }
  })
})

describe('★★★ 冷启动（远端不可用）必须有档位', () => {
  const adapter = coldAdapter()

  it('★★★ 冷启动时改前的主缺口：主力模型档位必须存在', () => {
    /**
     * ⚠️ 这是本次改动的**唯一目的**：改前 `reasoningFor` 只查 `remoteMeta`
     *   ⇒ 冷启动恒 undefined ⇒ 用户看不到任何思考强度选择器。
     */
    for (const id of ['glm-5.4', 'deepseek-v4.1-flash', 'kimi-k3.1-pro', 'qwen4-max', 'glm-5.3']) {
      const info = (adapter as unknown as { reasoningFor(m: string): unknown }).reasoningFor(id)
      expect(info, `★★★ ${id} 冷启动必须也有档位（静态表兜底）`).toBeDefined()
    }
  })

  it('★★★ 冷启动的档位与默认档必须正确', () => {
    const r = (id: string) => (adapter as unknown as {
      reasoningFor(m: string): { efforts: readonly { id: string; name: string }[]; defaultEffort?: string } | undefined
    }).reasoningFor(id)
    const glm = r('glm-5.4')!
    expect(glm.efforts.map((e) => e.id), '★ 档位 id').toEqual(['light', 'high', 'extra_high'])
    expect(glm.defaultEffort, '★ glm-5.4 上游默认 extra_high').toBe('extra_high')
    const ds = r('deepseek-v4.1-flash')!
    expect(ds.defaultEffort, '★ deepseek 上游默认 high').toBe('high')
  })

  it('★★★ supportThinking:false 的模型冷启动也必须无档位', () => {
    const r = (id: string) => (adapter as unknown as { reasoningFor(m: string): unknown }).reasoningFor(id)
    for (const id of ['Doubao-Seed-Evolving', 'mimo-v2.6-flash', 'minimax-m3']) {
      expect(r(id), `★★★ ${id} 上游明确不支持思考 ⇒ 不画选择器`).toBeUndefined()
    }
  })

  it('★★★ `supportThinking:false` 但**带非空 options** 时也必须无档位', () => {
    /**
     * ⚠️ 变异 M4 第一版无牙（如实登记）：把 `if (config.supportThinking === false) return undefined`
     *   整行删掉后**没有任何用例变红** —— 因为我在上面那条用的模型都是
     *   `{options: [], supportThinking: false}`，被**下一行**的
     *   `options.length === 0` 提前挡住了，`supportThinking` 那行根本没被走到。
     *
     * ⇒ 必须构造「声明了档位、但又说不支持思考」这种**只有 supportThinking 能拦**的形状。
     *   上游真实存在这种形态（`support_thinking` 与 `options` 是两个独立字段，
     *   上游改一半完全做得到）；本用例锁的就是那条独立的判据。
     */
    const odd = new TraeAdapter({
      credentialRef: 'probe',
      resolveCredential: async () => ({} as never),
      fetchImpl: fetch,
      product: TRAE,
      fetchRemoteModels: async () => ([{
        id: 'odd-model',
        name: 'Odd',
        usage: 'chat_completion',
        /** 有档位，但明确说不支持思考 —— 只有 supportThinking 那一行能拦住 */
        reasoningConfig: { options: ['light', 'high'], supportThinking: false },
      }] as never),
    })
    return odd.listModels('trae').then(async () => {
      await new Promise((r) => setTimeout(r, 50))
      const info = (odd as unknown as { reasoningFor(m: string): unknown }).reasoningFor('odd-model')
      expect(
        info,
        '★★★ supportThinking:false 必须优先于「有 options」—— 上游说不支持就别画选择器',
      ).toBeUndefined()
    })
  })

  it('★★ 表里没有的模型仍然返回 undefined（不编造）', () => {
    const r = (id: string) => (adapter as unknown as { reasoningFor(m: string): unknown }).reasoningFor(id)
    expect(r('glm-5'), '★ glm-5 上游没下发档位').toBeUndefined()
    expect(r('nonexistent-model'), '★ 完全未知的模型').toBeUndefined()
  })
})

describe('★★★ 远端优先（静态表只在远端缺席时生效）', () => {
  it('★★★ 远端给了 reasoningConfig ⇒ 完全不看静态表', async () => {
    /**
     * ⚠️ 静态表必然腐坏（上游随时改档位）⇒ 远端可用时**逐字节以远端为准**。
     * 构造一个远端声明「只有 medium 一档」的模型，静态表里它是
     * `light/high/extra_high` ⇒ 必须看到远端的 medium。
     */
    const adapter = new TraeAdapter({
      credentialRef: 'probe',
      resolveCredential: async () => ({} as never),
      fetchImpl: fetch,
      product: TRAE,
      fetchRemoteModels: async () => ([{
        id: 'glm-5.4',
        name: 'GLM-5.4',
        usage: 'chat_completion',
        reasoningConfig: { options: ['medium'], defaultLevel: 'medium', supportThinking: true },
      }] as never),
    })
    await adapter.listModels('trae')
    await new Promise((r) => setTimeout(r, 50))
    const info = (adapter as unknown as {
      reasoningFor(m: string): { efforts: readonly { id: string }[]; defaultEffort?: string } | undefined
    }).reasoningFor('glm-5.4')
    expect(info, '远端优先').toBeDefined()
    expect(
      info!.efforts.map((e) => e.id),
      '★★★ 必须是远端的 medium，不是静态表的 light/high/extra_high',
    ).toEqual(['medium'])
  })

  it('★★★ 远端声明 supportThinking:false ⇒ 不得回落到静态表', async () => {
    /**
     * ⚠️ 这条锁的是「回落判据不能写成 options.length === 0」：
     * 远端对某模型说「不支持思考」时也常常给空 options，
     * 若拿「options 空」判回落，就会用静态表把它重新画成可配置。
     */
    const adapter = new TraeAdapter({
      credentialRef: 'probe',
      resolveCredential: async () => ({} as never),
      fetchImpl: fetch,
      product: TRAE,
      fetchRemoteModels: async () => ([{
        id: 'glm-5.4',
        name: 'GLM-5.4',
        usage: 'chat_completion',
        reasoningConfig: { options: [], supportThinking: false },
      }] as never),
    })
    await adapter.listModels('trae')
    await new Promise((r) => setTimeout(r, 50))
    const info = (adapter as unknown as { reasoningFor(m: string): unknown }).reasoningFor('glm-5.4')
    expect(
      info,
      '★★★ 远端明确说不支持 ⇒ 必须 undefined，不得被静态表救回来',
    ).toBeUndefined()
  })
})

describe('★★★ 源码守卫', () => {
  const SRC = readFileSync(resolve(process.cwd(), 'src/trae-adapter.ts'), 'utf8')
  const PRODUCT = readFileSync(resolve(process.cwd(), 'src/trae-product.ts'), 'utf8')

  it('★★★ reasoningFor 必须走两级查找', () => {
    expect(
      SRC,
      '★★★ 缺静态兜底 ⇒ 冷启动档位全没（正是本次修的缺口）',
    ).toMatch(/remote\s*\?\?\s*this\.fallbackIndex\.get\(model\)\?\.reasoning/)
  })

  it('★★★ TraeFallbackModel 必须声明 reasoning 字段', () => {
    expect(PRODUCT, '★★ 类型必须能装档位').toMatch(/reasoning\?:\s*TraeFallbackReasoning/)
  })

  it('★★ 不得在回落判据里写 options.length（会把「明确不支持」误判为「没说」）', () => {
    expect(
      SRC,
      '★ 回落判据只能是「remote 为 undefined」',
    ).not.toMatch(/remote\?\.options\.length === 0/)
  })

  it('★★★ 静态表条目数必须与上游快照一致（38 条）', () => {
    /**
     * ⚠️ 这条是**漂移守卫**：故意写死数字，上游增删模型时它会红 ——
     * 提醒我们「该重新拉一次快照了」，而不是让表静默腐坏。
     */
    const count = (PRODUCT.match(/^  \{ id: '/gm) ?? []).length
    expect(count, '★★★ fallbackModels 必须 38 条（2026-12-03 上游快照）').toBe(38)
  })
})
