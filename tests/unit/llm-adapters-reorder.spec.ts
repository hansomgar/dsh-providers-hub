/**
 * `reorderLlmAdapters`：按用户自定义顺序重排 `ctx.llm.adapters`。
 *
 * ## 它为什么必须存在（用户需求）
 *
 * > 「jet hub 的设置界面，providers 的列表，支持上下拖动排序，
 * >   然后模型列表就按照我拖动的顺序来展示」
 *
 * ## 生效链路的实证（读宿主 `app.asar` 源码 + 探针实测）
 *
 * | 环节 | 事实 |
 * |---|---|
 * | `dsh-llm/lib/index.js:1918` | `adapters = new Map()` —— **普通属性**，非 `#` 私有 |
 * | `dsh-llm/lib/index.js:2014` | `listProviders() { return [...this.adapters.values()] }` |
 * | `dsh-api-session-controller` 的 `buildModelCatalog` | `const providers = ctx.llm.listProviders()`，按该顺序建 `groups` |
 * | 客户端 `provider-order.ts` | 只把 `deepseek-account`/`deepseek-official` 顶前，**其余保持原序** |
 *
 * 探针实测（`llm-adapters-probe.json`）：
 * `{"isMap":true,"listProviders":["deepseek-official","deepseek-account","capi"],
 *   "mapKeys":["deepseek-official","deepseek-account","capi"]}` —— 两者逐项相同。
 */
import { describe, expect, it, vi } from 'vitest'
import { reorderLlmAdapters } from '../../src/llm-adapters-order.js'

/** 造一个带 `adapters` Map 与 `emit` 的假 ctx。 */
function makeCtx(ids: readonly string[]): { ctx: unknown; adapters: Map<string, unknown>; emit: ReturnType<typeof vi.fn> } {
  const adapters = new Map<string, unknown>(ids.map((id) => [id, { provider: { id } }]))
  const emit = vi.fn()
  return { ctx: { llm: { adapters }, emit }, adapters, emit }
}

describe('reorderLlmAdapters：核心行为', () => {
  it('★★★ 按自定义顺序重排 Map（这就是模型选择器分组序的真源）', () => {
    const { ctx, adapters, emit } = makeCtx(['codearts', 'buddy', 'trae', 'qwenwork'])
    const r = reorderLlmAdapters(ctx, ['trae', 'codearts', 'qwenwork', 'buddy'])

    expect(r.changed).toBe(true)
    expect([...adapters.keys()]).toEqual(['trae', 'codearts', 'qwenwork', 'buddy'])
    expect(r.before).toEqual(['codearts', 'buddy', 'trae', 'qwenwork'])
    expect(r.after).toEqual(['trae', 'codearts', 'qwenwork', 'buddy'])
  })

  it('★★★ 重排后必须广播 llm/adapters-updated（否则客户端缓存不刷新）', () => {
    const { ctx, emit } = makeCtx(['a', 'b', 'c'])
    reorderLlmAdapters(ctx, ['c', 'a', 'b'])
    expect(emit, '必须 emit llm/adapters-updated').toHaveBeenCalledWith('llm/adapters-updated')
  })

  it('★★ 顺序已符合期望 ⇒ 不重排、不广播（幂等）', () => {
    const { ctx, adapters, emit } = makeCtx(['a', 'b', 'c'])
    const r1 = reorderLlmAdapters(ctx, ['a', 'b', 'c'])
    expect(r1.changed).toBe(false)
    expect([...adapters.keys()]).toEqual(['a', 'b', 'c'])
    /** 第一次调用后 emit 应有一次；再调一次不应增加。 */
    const n = emit.mock.calls.length
    reorderLlmAdapters(ctx, ['a', 'b', 'c'])
    expect(emit.mock.calls.length).toBe(n)
  })

  it('★★ order 里没有的 provider 保持原有相对序、排在后面（不被丢弃）', () => {
    const { ctx, adapters } = makeCtx(['a', 'b', 'c', 'd'])
    /** order 只提到 c 和 a；b、d 是「新增」的 */
    reorderLlmAdapters(ctx, ['c', 'a'])
    expect([...adapters.keys()]).toEqual(['c', 'a', 'b', 'd'])
  })

  it('★★ order 里有不存在的 id ⇒ 静默跳过（不报错、不新增）', () => {
    const { ctx, adapters } = makeCtx(['a', 'b'])
    const r = reorderLlmAdapters(ctx, ['zzz', 'b', 'a'])
    expect(r.changed).toBe(true)
    expect([...adapters.keys()]).toEqual(['b', 'a'])
    expect(adapters.size, '不得新增不存在的 provider').toBe(2)
  })

  it('★ 空/缺省 order ⇒ 完全不动（未自定义时零回归）', () => {
    for (const order of [undefined, [], null as never]) {
      const { ctx, adapters, emit } = makeCtx(['a', 'b'])
      const r = reorderLlmAdapters(ctx, order)
      expect(r.changed).toBe(false)
      expect(r.reason).toBeTruthy()
      expect([...adapters.keys()]).toEqual(['a', 'b'])
      expect(emit).not.toHaveBeenCalled()
    }
  })
})

describe('reorderLlmAdapters：防御（宿主实现漂移时不崩）', () => {
  it('★★ ctx.llm.adapters 不是 Map ⇒ 静默跳过并给出原因', () => {
    const ctx = { llm: { adapters: { notAMap: true } }, emit: vi.fn() }
    const r = reorderLlmAdapters(ctx, ['a'])
    expect(r.changed).toBe(false)
    expect(r.reason).toContain('不是 Map')
  })

  it('★★ 宿主把 adapters 改成 # 私有字段（拿不到）⇒ 静默跳过', () => {
    const ctx = { llm: {}, emit: vi.fn() }
    const r = reorderLlmAdapters(ctx, ['a'])
    expect(r.changed).toBe(false)
    expect(r.reason).toContain('不是 Map')
  })

  it('★ ctx 完全畸形 ⇒ 不抛错', () => {
    for (const bad of [undefined, null, {}, { llm: null }, { llm: 'str' }]) {
      expect(() => reorderLlmAdapters(bad, ['a'])).not.toThrow()
      expect(reorderLlmAdapters(bad, ['a']).changed).toBe(false)
    }
  })

  it('★ emit 抛错不影响已完成的重排', () => {
    const adapters = new Map([['a', 1], ['b', 2]])
    const ctx = { llm: { adapters }, emit: () => { throw new Error('boom') } }
    const r = reorderLlmAdapters(ctx, ['b', 'a'])
    expect(r.changed, '顺序仍算改成功').toBe(true)
    expect([...adapters.keys()]).toEqual(['b', 'a'])
  })
})
