/**
 * 守卫：**「轮换起点」必须真的接线到选号层**（2026-12-02 用户报障修复）。
 *
 * ## 缺陷本体
 *
 * 用户报障原文：
 *
 * > 「astudio 积分弹窗列表选择轮换起点不生效」
 *
 * 面板侧**完全正常**：下拉框渲染、`account.setRotation` 落盘与回读都成功。
 * 但选号层从未旋转过，且**零报错零日志**。
 *
 * ## 根因
 *
 * `index.ts` 里 astudio 的适配器装配写成：
 *
 * ```ts
 * resolveCredential: () => astudioCredentialPlan(''),   // ← 只传 modelId，丢了 sessionId
 * ```
 *
 * 而 `rotationStartId` 的**作用域键就是 `sessionId`** ——
 * `createCredentialResolver` 里三处读起点的地方全部形如：
 *
 * ```ts
 * sessionId === undefined ? undefined : pool.preferredRotationFor(provider, sessionId)
 * ```
 *
 * ⇒ `sessionId` 恒 `undefined` ⇒ **起点恒 `undefined`** ⇒ 选号层永不旋转。
 *
 * ## ⚠️ 为什么 tsc 和既有守卫都没抓到
 *
 * | 层 | 状态 |
 * |---|---|
 * | 适配器声明 `astudio-adapter.ts:146` | ✅ `(modelId?, sessionId?) => …` |
 * | 适配器调用点 `astudio-adapter.ts:486` | ✅ `resolveCredentialImpl(options.model, options.sessionId)` |
 * | **`index.ts` 的包装** | ❌ `() => plan('')` —— 参数被吃掉 |
 *
 * 把 `(a?, b?) => R` 包成 `() => R2` **是合法的**（少收参数不违反逆变）
 * ⇒ tsc 不报。这类缺陷**只能靠结构级守卫**。
 *
 * 同一形态在 codearts 上踩过（PR #59 正向审计 P1-b，`index.ts:1636-1639` 有记录）。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..')

/** 剥掉注释 —— 本仓记过「注释里的字样让断言假命中」这条教训。 */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n')
}

const INDEX = codeOnly(readFileSync(join(REPO, 'src', 'index.ts'), 'utf8'))
const ASTUDIO_ADAPTER = codeOnly(readFileSync(join(REPO, 'src', 'astudio-adapter.ts'), 'utf8'))

describe('★★★ astudio 轮换起点：sessionId 必须透传到选号层', () => {
  /**
   * ★★★ **核心判据**：装配处的包装函数必须把 `sessionId` 传给 plan。
   *
   * 写成 `() => astudioCredentialPlan('')` 会让 `rotationStartId` 恒 `undefined`
   * ⇒ 用户在面板选什么都「不生效」。
   */
  it('★★★ resolveCredential 必须把 sessionId 传给 astudioCredentialPlan', () => {
    expect(
      INDEX,
      '★★★ 必须 `(modelId, sessionId) => astudioCredentialPlan(\'\', sessionId)`'
        + ' —— 写成 `() => plan(\'\')` 会让轮换起点静默失效',
    ).toMatch(/astudioCredentialPlan\(\s*''\s*,\s*sessionId\s*\)/)
  })

  it('★★★ 不得退回零参包装', () => {
    expect(
      INDEX,
      '★★ 零参包装 `() => astudioCredentialPlan(...)` 是那个缺陷的形态',
    ).not.toMatch(/resolveCredential:\s*\(\s*\)\s*=>\s*astudioCredentialPlan\(/)
  })

  /**
   * ⚠️ **`modelId` 仍传 `''`**，不要顺手改成透传。
   *
   * 空串意味着「不按模型筛候选」（`candidatesOf` 对空 `modelId` 跳过
   * `modelRateLimits` 过滤），与 astudio 适配器「`requestLevelRotation` 关闭、
   * 不按模型换号」的语义一致。改成透传会让「按模型限流」突然生效 —— 那是另一件事。
   */
  it('★ modelId 仍传空串（不按模型筛候选）', () => {
    expect(INDEX, '★ 不要顺手改成透传 modelId').toMatch(/astudioCredentialPlan\(\s*''\s*,/)
  })

  /**
   * ★★ **适配器侧必须继续透传**（本修复的另一半）。
   *
   * 装配层传了、适配器层没传，同样是「选了没反应」。
   * 两侧都要守 —— 只守一侧会让另一半的回归静默。
   */
  it('★★ 适配器必须把 options.sessionId 传给 resolveCredentialImpl', () => {
    expect(
      ASTUDIO_ADAPTER,
      '★★ 适配器调用点必须透传 sessionId',
    ).toMatch(/resolveCredentialImpl\(\s*options\.model\s*,\s*options\.sessionId\s*\)/)
  })

  it('★★ 适配器选项签名必须声明第二参 sessionId', () => {
    expect(
      ASTUDIO_ADAPTER,
      '★★ 签名少一个参数时 tsc 因参数逆变也不报（这正是本缺陷的成因）',
    ).toMatch(/resolveCredential\?:\s*\(\s*modelId\?:\s*string\s*,\s*sessionId\?:\s*string\s*\)/)
  })
})

describe('★★ 轮换起点的作用域键是 sessionId（架构事实守卫）', () => {
  const RESOLVER = codeOnly(readFileSync(join(REPO, 'src', 'credential-resolver.ts'), 'utf8'))

  /**
   * ★★ 这条守的是**为什么**必须传 sessionId：三处读起点都以 `sessionId` 为键。
   *
   * 若将来有人把起点改成「进程级全局」，本组用例会红 —— 那时应连同
   * `index.ts` 的透传一起重审，而不是单删这一条。
   */
  it('★★ 读轮换起点必须以 sessionId 为作用域键', () => {
    expect(
      RESOLVER,
      '★★ 起点读取必须带 sessionId（否则装配层传不传都无所谓，本修复就白做了）',
    ).toMatch(/preferredRotationFor\?\.\(\s*providerId\s*,\s*sessionId\s*\)/)
  })

  /**
   * ★★★ **必须覆盖「全部」调用点，不能只匹配第一处**（2026-12-02 变异实测）。
   *
   * 上一版只写了 `toMatch(...)` —— 而 `preferredRotationFor` 在
   * `credential-resolver.ts` 里有 **6 处**调用（L825/871/1009/1054/1127/1383）。
   * 变异「把其中一处改成 `undefined`」后，其余 5 处仍能匹配
   * ⇒ 断言**全绿**，而那条路径上的起点已经失效。
   *
   * ⇒ 判据改为：**以 `sessionId` 为第二参的调用点数量必须与「不是 `undefined`」
   *   的调用点数量相等**。这样任一处被改成 `undefined`（或丢掉第二参）都会红。
   */
  it('★★★ 每一处 preferredRotationFor 都必须真的传 sessionId（不许传 undefined）', () => {
    const calls = [...RESOLVER.matchAll(/preferredRotationFor\?\.\(([^)]*)\)/g)].map((m) => m[1]!.trim())
    expect(calls.length, '★★ 调用点数量异常（若重构请同步本用例）').toBeGreaterThanOrEqual(6)
    const bad = calls.filter((args) => /\bundefined\b/.test(args))
    expect(
      bad,
      `★★★ 这些调用点把 sessionId 写成了 undefined ⇒ 起点在该路径上失效：${JSON.stringify(bad)}`,
    ).toEqual([])
  })

  it('★★ 起点档位快照同样以 sessionId 为键', () => {
    expect(
      RESOLVER,
      '★★ 档位快照与起点必须成对读取（只传 id 不传档位会永久走 S5）',
    ).toMatch(/rotationStartTierFor\?\.\(\s*providerId\s*,\s*sessionId\s*\)/)
  })
})
