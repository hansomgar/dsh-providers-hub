/**
 * 探针：验证 `ctx.llm.adapters` 是否可读/可重排（**只读**，不改顺序）。
 *
 * ## 目的
 *
 * 用户需求：Jet Hub 设置页拖动供应商顺序后，**模型选择器里的 provider 分组
 * 也跟着换序**。
 *
 * 已确认的机制（读宿主 `app.asar` 的 `dsh-llm/lib/index.js` 源码）：
 *
 * ```js
 * // L1872
 * return class LlmRuntime extends _classSuper {
 *   // L1918 —— ⚠️ 普通属性，**不是** # 私有字段
 *   adapters = (__runInitializers(this, _instanceInitializers), new Map())
 *
 *   // L2014
 *   listProviders() { return [...this.adapters.values()].map(...) }   // ← Map 插入序
 * }
 * ```
 *
 * 而宿主 `buildModelCatalog`（`dsh-api-session-controller`）：
 *
 * ```js
 * const providers = ctx.llm.listProviders()        // ← 顺序来自上面
 * const groups = ...                               // 保持该顺序
 * ```
 *
 * ⇒ 只要能重排 `adapters` 这个 Map，模型选择器的分组顺序就会跟着变。
 *
 * ## 本探针做什么
 *
 * **只读**：拿到 Map、打印当前顺序、确认能否操作。**不改任何东西**。
 * 结果写 `$DSH_HOME/jet-hub/llm-adapters-probe.json`，供后续决策。
 *
 * ⚠️ 探针失败**绝不 throw**：它跑在插件 `apply()` 里，抛错会让整个 Jet Hub 起不来。
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir, tmpdir } from 'node:os'

/** 探针结果（写盘供检查）。 */
export interface LlmAdaptersProbeResult {
  /** `ctx.llm` 是否存在。 */
  hasLlm: boolean
  /** `ctx.llm.adapters` 是否拿到、是不是 Map。 */
  isMap: boolean
  /** 能否读到条目（Map.size）。 */
  size: number
  /** 当前 order（= `listProviders()` 的 id 序列，也就是模型选择器的分组顺序）。 */
  listProviders: string[]
  /** Map 里的 key 序列（应与 listProviders 一致）。 */
  mapKeys: string[]
  /** 探测时间。 */
  at: number
  /** 失败原因（`undefined` = 成功）。 */
  error?: string
}

/**
 * 探测 `ctx.llm.adapters` 的可操作性。
 *
 * @param ctx 插件上下文（**任意形状**，内部按需取字段 —— 探针不能依赖精确类型）
 * @returns 探测结果（**永不抛错**）
 */
export function probeLlmAdapters(ctx: unknown): LlmAdaptersProbeResult {
  const result: LlmAdaptersProbeResult = {
    hasLlm: false,
    isMap: false,
    size: 0,
    listProviders: [],
    mapKeys: [],
    at: Date.now(),
  }
  try {
    const llm = (ctx as { llm?: Record<string, unknown> } | null | undefined)?.llm
    if (llm === undefined || llm === null) {
      result.error = 'ctx.llm 不存在'
      return result
    }
    result.hasLlm = true

    // ① listProviders 是否可调（这是宿主 buildModelCatalog 用的那条）
    const listProviders = llm.listProviders
    if (typeof listProviders === 'function') {
      try {
        const list = (listProviders as () => unknown).call(llm)
        if (Array.isArray(list)) {
          result.listProviders = list
            .map((p) => (typeof p === 'object' && p !== null ? (p as { id?: unknown }).id : undefined))
            .filter((id): id is string => typeof id === 'string')
        }
      } catch (error) {
        result.error = 'listProviders 调用失败: ' + String(error)
      }
    }

    // ② adapters 是不是一个可读的 Map
    const adapters = llm.adapters
    if (adapters instanceof Map) {
      result.isMap = true
      result.size = adapters.size
      result.mapKeys = [...adapters.keys()].filter((k): k is string => typeof k === 'string')
    } else if (adapters !== undefined) {
      result.error = 'adapters 存在但不是 Map（类型: ' + Object.prototype.toString.call(adapters) + '）'
    } else {
      result.error = 'ctx.llm.adapters 不存在（可能是 # 私有字段，需换方案）'
    }
  } catch (error) {
    result.error = String(error)
  }
  return result
}

/**
 * ★★★ **解析插件状态目录**（探针用）。
 *
 * ## ⚠️⚠️ 为什么不能用 `process.env.DSH_HOME`（实测踩坑）
 *
 * 探针第一版直接读 `process.env.DSH_HOME` 拼路径，**连续三轮重启都没产出文件**。
 * 最后靠写在 `TEMP` 的存活标记才看清真相：
 *
 * ```json
 * { "env": { "DSH_HOME": null, "cwd": "C:\\Users\\HSG\\.dsh\\profiles\\desktop" } }
 * ```
 *
 * ⇒ **`DSH_HOME` 在插件运行时进程里根本不存在**（它是 shell/CLI 层的变量，
 *   不是宿主进程的环境）。而 `state.json` 一直能正常读写，因为它走的是
 *   `jet-hub-store.ts` 的 `resolveJetHubHome(ctx)`。
 *
 * ⇒ 本函数**必须**与 `resolveJetHubHome` 同序，否则探针落到错误目录：
 *
 * | 优先级 | 来源 |
 * |---|---|
 * | 1 | `DSH_JET_HUB_STATE_DIR`（单测隔离）|
 * | 2 | **`profileContext.home`**（真实生效的那个）|
 * | 3 | `$DSH_HOME` |
 * | 4 | `~/.dsh` |
 *
 * ⚠️ 刻意**不 import `resolveJetHubHome`** —— 它要 `Context` 类型，而探针接受
 *   `unknown`（避免与 store 模块循环依赖）。这里复刻同一套判据；
 *   `llm-adapters-order.spec.ts` 有一条用例锁「两者对同一 ctx 结果一致」。
 *
 * @returns 目录路径（**永不 undefined**，最后兜底 `~/.dsh`）
 */
export function resolveProbeHome(ctx: unknown): string {
  const override = process.env.DSH_JET_HUB_STATE_DIR
  if (typeof override === 'string' && override.trim().length > 0) return override.trim()

  /** 从 ctx 里按需取 `profileContext.home`（与 store 的 `readService` 同判据）。 */
  const readService = (service: string): unknown => {
    try {
      const c = ctx as { get?: (name: string) => unknown } | null | undefined
      if (typeof c?.get !== 'function') return undefined
      return c.get(service)
    } catch {
      return undefined
    }
  }
  const profileHome = (readService('profileContext') as { home?: unknown } | undefined)?.home
  if (typeof profileHome === 'string' && profileHome.length > 0) return profileHome

  const envHome = process.env.DSH_HOME
  if (typeof envHome === 'string' && envHome.trim().length > 0) return envHome.trim()

  return join(homedir(), '.dsh')
}

/**
 * 写一个**无条件的存活标记**（在 `apply()` 第一行调用）。
 *
 * ## 它已经完成使命（保留作回归探针）
 *
 * 第一版探针连续三轮没产出文件，靠这个标记才定位到真因：
 * **`process.env.DSH_HOME` 在插件进程里是 `null`**（见
 * {@link resolveProbeHome} 的长注释）。现在路径已修正，标记仍保留 ——
 * 它是「`apply()` 到底跑没跑」的零成本证明。
 *
 * ⚠️ 同时写 TEMP 别名一份：即使 home 目录不可写，也能拿到诊断。
 */
export function writeApplyAliveMarker(ctx: unknown, tag: string): string | undefined {
  const payload = JSON.stringify({
    tag,
    at: Date.now(),
    atLocal: new Date().toLocaleString('zh-CN', { hour12: false }),
    home: resolveProbeHome(ctx),
    envDshHome: process.env.DSH_HOME ?? null,
    cwd: process.cwd(),
    pid: process.pid,
  }, null, 2) + '\n'

  const candidates = [
    join(resolveProbeHome(ctx), 'jet-hub', 'apply-alive-marker.json'),
    join(tmpdir(), 'dsh-jet-hub-apply-alive-marker.json'),
  ]
  for (const target of candidates) {
    try {
      /** ⚠️ 必须自建父目录：真机上 `profile/home/jet-hub` 首次启动时不存在。 */
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, payload, 'utf8')
      return target
    } catch { /* 试下一个 */ }
  }
  return undefined
}

/**
 * ★★★ **按用户自定义顺序重排 `ctx.llm.adapters`**（让模型选择器的 provider 分组跟着换序）。
 *
 * ## 为什么这样就能生效（探针实测 + 宿主源码）
 *
 * | 环节 | 事实 |
 * |---|---|
 * | 宿主 `dsh-llm` L1918 | `adapters = new Map()` —— **普通属性**，非 `#` 私有 |
 * | 宿主 `dsh-llm` L2014 | `listProviders() { return [...this.adapters.values()] }` |
 * | 宿主 `buildModelCatalog` | `const providers = ctx.llm.listProviders()` → 按该顺序建 `groups` |
 * | 客户端 `provider-order.ts` | 只强制 `deepseek-account`/`deepseek-official` 排最前，其余**保持原序** |
 *
 * ⇒ **Map 的插入顺序就是模型选择器的分组顺序**，重排它即可。
 *
 * ### 实测证据（`llm-adapters-probe.json`）
 *
 * ```json
 * { "isMap": true, "size": 3,
 *   "listProviders": ["deepseek-official","deepseek-account","capi"],
 *   "mapKeys":       ["deepseek-official","deepseek-account","capi"] }
 * ```
 *
 * `listProviders` 与 `mapKeys` **逐项相同** —— 证实两者同源。
 *
 * ## ⚠️ 何时调用才有意义
 *
 * 必须在本插件的 adapter **全部注册完成之后**。探针在 `apply()` 开头只看到
 * 3 个系统 provider（我们的 30 个还没注册），那时重排等于没做。
 *
 * ## ⚠️ 依赖内部实现的风险（如实登记）
 *
 * 宿主哪天把 `adapters` 改成 `#adapters`，本函数会**静默失效**（拿不到 Map）——
 * 不会报错，只是顺序不变。⇒ 返回值用于让调用方记日志，别静默吞掉。
 *
 * @param ctx 插件上下文
 * @param order 期望的 provider id 顺序（`providerOrder`）；缺省/空 ⇒ 不做任何事
 * @returns 重排结果；`changed === false` 时 `reason` 说明原因
 */
export function reorderLlmAdapters(
  ctx: unknown,
  order: readonly string[] | undefined,
): { changed: boolean; reason?: string; before: string[]; after: string[] } {
  const empty = { changed: false, before: [], after: [] }
  try {
    if (!Array.isArray(order) || order.length === 0) {
      return { ...empty, reason: '未设置 providerOrder（保持注册顺序）' }
    }
    const llm = (ctx as { llm?: Record<string, unknown> } | null | undefined)?.llm
    const adapters = llm?.adapters
    if (!(adapters instanceof Map)) {
      return { ...empty, reason: 'ctx.llm.adapters 不是 Map（宿主可能改为私有字段）' }
    }

    const entries = [...adapters.entries()]
    const before = entries.map(([k]) => String(k))

    /** 排名表：`order` 里没有的 id 排在后面（保持它们之间的原相对序 = 稳定排序）。 */
    const rank = new Map<string, number>()
    order.forEach((id, index) => { if (!rank.has(id)) rank.set(id, index) })
    const rankOf = (id: string): number => rank.get(id) ?? Number.MAX_SAFE_INTEGER

    const sorted = entries.slice().sort((a, b) => rankOf(String(a[0])) - rankOf(String(b[0])))
    const after = sorted.map(([k]) => String(k))

    if (before.length === after.length && before.every((id, i) => id === after[i])) {
      return { changed: false, after, before, reason: '顺序已符合期望' }
    }

    /**
     * ⚠️ **清空再按新序写回**：Map 无法原地重排，这是唯一可行方式。
     *   同一 tick 内完成 ⇒ 期间不会有观察者看到中间态
     *   （与宿主 `commitRoutes` 的写法同构）。
     */
    adapters.clear()
    for (const [key, value] of sorted) adapters.set(key, value)

    /**
     * ⚠️ **必须广播**：客户端 `ModelCatalogDirectory` 把 catalog 缓存进
     *   `status === 'ready'` 即短路返回的 store，只在
     *   `llm/adapters-updated` 等事件上 `refresh()`。
     *   不广播 ⇒ 数据变了但下拉框仍是旧顺序（`catalog-broadcast.ts` 文件头有详尽说明）。
     */
    try {
      ;(ctx as { emit?: (event: string) => void }).emit?.('llm/adapters-updated')
    } catch { /* 广播失败不影响已完成的顺序 */ }

    return { changed: true, before, after }
  } catch (error) {
    return { ...empty, reason: '重排异常: ' + String(error) }
  }
}

/**
 * 把探针结果写到 `<plugin home>/jet-hub/llm-adapters-probe.json`。
 *
 * ⚠️ 路径走 {@link resolveProbeHome}（**不是** `process.env.DSH_HOME`）——
 *   后者在插件进程里是 `null`，见那里的长注释。
 * ⚠️ **必须自己建父目录**：真机上 `profileContext.home` 下的 `jet-hub/`
 *   在首次启动时**不存在**（`state.json` 那套由 store 自己建）。实测如果
 *   直接 `writeFileSync` 会 `ENOENT`。
 * ⚠️ **同步写**：探针跑在 `apply()` 里，异步写可能在进程退出前来不及落盘。
 * ⚠️ 写盘失败**静默忽略**：探针的诊断价值不该以「写不了盘就崩」为代价。
 *
 * @returns 实际写入的路径；`undefined` = 写失败
 */
export function writeLlmAdaptersProbe(ctx: unknown, result: LlmAdaptersProbeResult): string | undefined {
  try {
    const dir = join(resolveProbeHome(ctx), 'jet-hub')
    mkdirSync(dir, { recursive: true })
    const target = join(dir, 'llm-adapters-probe.json')
    writeFileSync(target, JSON.stringify(result, null, 2) + '\n', 'utf8')
    return target
  } catch {
    return undefined
  }
}
