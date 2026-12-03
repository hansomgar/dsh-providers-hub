import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createModelCatalog, type CatalogEntry } from '../../src/model-catalog.js'

/**
 * ★★★ **`listAllModels()` 必须与 `listModels()` 字段同源**
 *（2026-12-03 用户报障）。
 *
 * ## 用户报障
 *
 * > 「图一是供应商模型开关界面，还是没有微标」
 *
 * ## 根因：骨架那一层 `.map()` 把 `badge` 丢了
 *
 * 改前 `src/model-catalog.ts` 的 `listAllModels()`：
 *
 * ```js
 * return source.map((entry) => ({
 *   id: entry.id,
 *   name: entry.name,
 *   ...(entry.isFree === undefined ? {} : { isFree: entry.isFree }),
 *   // ← badge 被静默丢弃（CatalogEntry 明明有它）
 * }))
 * ```
 *
 * 真机实测（trae，2026-12-03）：
 * ```
 * listModels()    → 38 条，带 badge 5 条  ✅
 * listAllModels() → 38 条，带 badge 0 条  ❌ ← 设置页读这条路
 * ```
 *
 * ⚠️ 这是「两个同源方法给出不同字段」的典型形态：`listAllModels` 本该只是
 *   「不套黑名单」的 `listModels`，却因为一层手写映射而分叉。
 */

/** 最小可用的 product（骨架只读 id / displayName）。 */
const PRODUCT = { id: 'probe', displayName: 'Probe' } as never

/** 造一份带徽标的目录。 */
function entryWithBadge(id: string, withBadge: boolean): CatalogEntry {
  return {
    id,
    name: id,
    ...(withBadge
      ? { badge: { text: { en: 'Off-peak 50% off', zh: '闲时 5 折' }, tone: 'info' } }
      : {}),
  } as CatalogEntry
}

function makeCatalog(entries: readonly CatalogEntry[]) {
  return createModelCatalog(
    { accountPool: undefined } as never,
    {
      product: PRODUCT,
      loadCatalog: async () => entries,
      syncCatalog: () => entries,
      unknownModelInputModalities: () => ['text'] as const,
    } as never,
  )
}

describe('★★★ listAllModels 必须透传 badge', () => {
  it('★★★ 徽标必须出现在 listAllModels 的产物里', () => {
    const catalog = makeCatalog([entryWithBadge('a', true), entryWithBadge('b', false)])
    const all = catalog.listAllModels()
    const a = all.find((m) => m.id === 'a')
    expect(a, 'a 必须在').toBeDefined()
    expect(
      (a as { badge?: unknown }).badge,
      '★★★ badge 必须透传 —— 改前这里恒 undefined，设置页因此一条徽标都看不到',
    ).toEqual({ text: { en: 'Off-peak 50% off', zh: '闲时 5 折' }, tone: 'info' })
  })

  it('★★★ 没有徽标的条目不得落 `badge: undefined` 键（三态语义）', () => {
    const catalog = makeCatalog([entryWithBadge('b', false)])
    const b = catalog.listAllModels().find((m) => m.id === 'b')
    expect(b, 'b 必须在').toBeDefined()
    expect(
      Object.hasOwn(b as object, 'badge'),
      '★★ 缺失 = 此刻没有徽标；写 `badge: undefined` 会让 `JSON.stringify` 丢键、与「明确没有」同形',
    ).toBe(false)
  })

  it('★★★ listAllModels 与 listModels 的 badge 必须一致', async () => {
    const entries = [entryWithBadge('a', true), entryWithBadge('b', false)]
    const catalog = makeCatalog(entries)
    const viaList = await catalog.listModels(PRODUCT as never)
    const viaAll = catalog.listAllModels()
    for (const id of ['a', 'b']) {
      const x = viaList.find((m) => m.id === id) as { badge?: unknown } | undefined
      const y = viaAll.find((m) => m.id === id) as { badge?: unknown } | undefined
      expect(x, id + ' 在 listModels 里').toBeDefined()
      expect(y, id + ' 在 listAllModels 里').toBeDefined()
      expect(
        y!.badge,
        `★★★ ${id} 两条路的 badge 必须逐字相同 —— 它们本该同源`,
      ).toEqual(x!.badge)
    }
  })

  it('★★ `isFree` 也必须继续透传（本次改动不得回退既有字段）', () => {
    const catalog = makeCatalog([{ id: 'f', name: 'f', isFree: true } as CatalogEntry])
    const f = catalog.listAllModels().find((m) => m.id === 'f')
    expect((f as { isFree?: boolean }).isFree, '★ isFree 是既有字段，不能因改 badge 而丢').toBe(true)
  })

  it('★★★ 没有 isFree 的条目也不得落 `isFree: undefined` 键（与 badge 同一纪律）', () => {
    /**
     * ⚠️ 变异 M3 第一版无牙（如实登记）：把 `isFree` 改成
     *   `isFree: entry.isFree`（落 undefined 键）后**没有任何用例变红** ——
     *   因为上面那条只测了「有值时要对」，没测「没值时不许落键」。
     *
     * ⇒ 三态语义**两个方向都要锁**。
     */
    const catalog = makeCatalog([{ id: 'n', name: 'n' } as CatalogEntry])
    const n = catalog.listAllModels().find((m) => m.id === 'n')
    expect(n, 'n 必须在').toBeDefined()
    expect(
      Object.hasOwn(n as object, 'isFree'),
      '★★★ 缺失 ≠ false：`isFree: undefined` 会让 JSON.stringify 丢键，与「明确收费」易混',
    ).toBe(false)
    expect(Object.hasOwn(n as object, 'badge'), '★ badge 同样不得落键').toBe(false)
  })
})

describe('★★★ 源码守卫：不得再写成内联窄类型', () => {
  const SRC = readFileSync(resolve(process.cwd(), 'src/model-catalog.ts'), 'utf8')

  it('★★★ `listAllModels` 的返回类型必须是具名的 ModelCatalogSyncEntry', () => {
    /**
     * ⚠️ **内联窄类型正是缺陷的载体**：写
     *   `readonly { id: string; name: string; isFree?: boolean }[]` 时，
     *   映射里漏掉 `badge` 编译器**不会报错**（多出的字段被静默忽略）。
     * ⇒ 抽成具名类型后，「有哪些字段」只有一处定义。
     */
    const hits = SRC.match(/listAllModels\(\): readonly ModelCatalogSyncEntry\[\]/g) ?? []
    expect(
      hits.length,
      '★★★ 接口声明与实现两处都必须用具名类型（改前是内联字面量，漏字段不报错）',
    ).toBeGreaterThanOrEqual(2)
  })

  it('★★★ 实现里必须有 badge 的透传展开', () => {
    expect(
      SRC,
      '★★★ 缺这一行 ⇒ 设置页永远没有徽标（正是本次缺陷）',
    ).toContain('...(entry.badge === undefined ? {} : { badge: entry.badge }),')
  })

  it('★★ 不得写 `badge: entry.badge`（会落 undefined 键）', () => {
    expect(
      SRC,
      '★★ 必须用「缺失不落键」的展开形式',
    ).not.toMatch(/^\s*badge: entry\.badge,/m)
  })
})
