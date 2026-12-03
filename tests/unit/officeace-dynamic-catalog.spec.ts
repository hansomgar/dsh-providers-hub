import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  OfficeAceAdapter,
  parseOfficeAceModelIds,
  type OfficeAceRemoteCatalog,
} from '../../src/officeace-adapter.js'
import { OFFICEACE_MODELS } from '../../src/officeace-product.js'

/**
 * ★★★ **OfficeAce 两段式目录：静态垫底 + 动态拉取**（2026-12-03 用户要求）。
 *
 * 用户原话：
 * > 「补上动态拉呀，跟其他供应商一样，平时用静态垫底，点击刷新模型时就动态拉，
 * >   你先加上几个有价值的静态，然后再加上动态拉」
 *
 * ## 改前的真缺陷（不是「没做」，是「做了但白做」）
 *
 * `probe()` 每 20 分钟真打一次 `/v2/models`，**然后把 27 个模型的名字整份丢掉**
 *（只看 `r.ok && content-type`）。目录端点就在眼前却从没被解析过。
 *
 * ## 现在
 *
 * - **静态表**（`OFFICEACE_MODELS`）垫底：冷启动 / 离线 / 上游故障时列表永不为空；
 * - **远端表**（`/v2/models`）：20 分钟 TTL + 点「刷新模型」强制重拉；
 * - 两者**并集**输出，静态条目优先（它带 `contextWindow` / `efforts` 等上游不下发的元数据）。
 */

const SRC = readFileSync(resolve(process.cwd(), 'src/officeace-adapter.ts'), 'utf8')

/** 造一个假的凭据（不触网）。 */
const FAKE_CREDENTIAL = {
  modelAppKey: 'k',
  modelAppSecret: 's',
  maasBaseUrl: 'https://example.invalid',
  access: 'a',
  secret: 'b',
  securityToken: 't',
  projectId: '',
  expiresAt: '2099-01-01T00:00:00Z',
  refreshToken: '',
  dpopPrivateJwk: { kty: 'EC', crv: 'P-256', x: '', y: '' },
}

/** 造一个 `/v2/models` 的响应体。 */
function modelsResponse(ids: readonly string[], statusOf?: (id: string) => string): string {
  return JSON.stringify({
    object: 'list',
    data: ids.map((id) => ({
      id,
      object: 'model',
      status: statusOf?.(id) ?? 'active',
      owned_by: 'system',
      context_length: null,
      max_input_tokens: null,
      max_output_tokens: null,
    })),
  })
}

/**
 * 造一个适配器，`fetchImpl` 只应答 `/v2/models`（其余端点回空 JSON）。
 *
 * ⚠️ 不注 `accountPool` 的真池时骨架的 `disabledModelsFor` / `providerClosedFor`
 *   必须各给一个**形状正确**的桩（`Set` 不是数组 —— 第一版我用数组，
 *   `disabled.has is not a function`）。
 */
function makeAdapter(fetchImpl: typeof fetch): OfficeAceAdapter {
  return new OfficeAceAdapter({
    credentialProvider: async () => FAKE_CREDENTIAL as never,
    probeCredential: async () => FAKE_CREDENTIAL as never,
    accountPool: {
      disabledModelsFor: () => new Set<string>(),
      providerClosedFor: () => false,
    } as never,
    fetchImpl,
  })
}

function modelsFetch(ids: readonly string[]): { fetchImpl: typeof fetch; calls: () => number } {
  let n = 0
  const fetchImpl = (async (url: string) => {
    const u = String(url)
    if (u.includes('/v2/models')) {
      n += 1
      return new Response(modelsResponse(ids), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    /** 倍率端点：返回空表（本用例不关心）。 */
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return { fetchImpl, calls: () => n }
}

describe('★★★ parseOfficeAceModelIds（远端目录解析）', () => {
  /**
   * ⚠️ 返回结构是 `{ ids, contextWindows }`（2026-12-03 改：顺带收上游真窗口）。
   *   第一版返回裸数组，改结构后这几条断言必须跟着改。
   */
  it('★★★ 解析正常响应并去重', () => {
    const text = modelsResponse(['a', 'b', 'a'])
    expect(parseOfficeAceModelIds(text).ids).toEqual(['a', 'b'])
  })

  it('★★ 剔除 status 非 active 的条目（省略 status 仍收）', () => {
    const text = JSON.stringify({
      data: [
        { id: 'active-1', status: 'active' },
        { id: 'dead', status: 'inactive' },
        { id: 'disabled-1', status: 'disabled' },
        { id: 'no-status' },
        { id: 'blank-status', status: '  ' },
      ],
    })
    const ids = parseOfficeAceModelIds(text).ids
    expect(ids, '★ inactive 必须剔除').not.toContain('dead')
    /**
     * ★★★ **`status: "disabled"` 必须剔除**（2026-12-03 真机验证）：
     *   上游这 3 条 `disabled` 恰好就是实测回 `403 ModelArts.81004`
     *   （「服务未开通」）的那 3 个盘古/arkts 模型 —— `status` 是**唯一可靠的**
     *   上游权威信号（对比「元数据三连 null」那套已被证伪的启发式）。
     */
    expect(ids, '★★★ disabled 必须剔除（实测 403 的那三个）').not.toContain('disabled-1')
    expect(ids, '★ 省略 status 视为 active').toContain('no-status')
    expect(ids, '★ 空白 status 视为省略').toContain('blank-status')
  })

  it('★★ 去空白 + 剔除空 id', () => {
    const text = JSON.stringify({ data: [{ id: '  padded  ' }, { id: '   ' }, { noId: 1 }] })
    expect(parseOfficeAceModelIds(text).ids).toEqual(['padded'])
  })

  it('★★★ 畸形输入一律回空目录（不抛）', () => {
    for (const bad of ['', 'not json', '{}', '{"data":null}', '{"data":{}}', 'null', '[]']) {
      const parsed = parseOfficeAceModelIds(bad)
      expect(parsed.ids, `★★★ ${JSON.stringify(bad)} 不得抛错`).toEqual([])
      expect(parsed.contextWindows.size, '★ 畸形输入不得产出窗口').toBe(0)
    }
  })

  /**
   * ★★★ **不得按「元数据三连 null」过滤**（2026-12-03 实测证伪，别再加回来）。
   *
   * | | 数量 |
   * |---|---|
   * | 真实可调通 | **10** |
   * | 真 404（`81009`）| 14 |
   * | 真 403（`81004`，`status: disabled`）| 3 |
   *
   * 「`ctx===null` ∧ `version===id`」这套判据会**误杀 5 个能用的**
   *（`kimi-k3` / `glm-5.2` / `glm-5.3` / `-0930` / `glm-5.3-flash` 实测 200）
   * 同时**放行 5 个真 404 的**（`qwen3-32b` 等）。
   *
   * ⚠️⚠️ **总数恰好都是 17**，只比数量会以为判据有效 —— 必须逐条比集合。
   */
  it('★★★ 元数据全 null 的模型必须保留（不得当下线）', () => {
    const text = JSON.stringify({
      data: [
        /** 实测 200，但元数据全 null —— 不许被过滤。 */
        { id: 'kimi-k3', status: 'active', version: 'kimi-k3', context_length: null, max_input_tokens: null, max_output_tokens: null },
        { id: 'glm-5.2', status: 'active', version: 'glm-5.2', context_length: null, max_input_tokens: null, max_output_tokens: null },
        { id: 'deepseek-v4.1-flash-0930', status: 'active', version: 'deepseek-v4.1-flash-0930', context_length: null, max_input_tokens: null, max_output_tokens: null },
        /** 实测 200，且带真窗口。 */
        { id: 'deepseek-v4.1-flash', status: 'active', version: '20260910', context_length: 1000000, max_input_tokens: 1000000, max_output_tokens: 393216 },
      ],
    })
    const ids = parseOfficeAceModelIds(text).ids
    for (const mustKeep of ['kimi-k3', 'glm-5.2', 'deepseek-v4.1-flash-0930', 'deepseek-v4.1-flash']) {
      expect(
        ids,
        `★★★ ${mustKeep} 实测 200 可用 —— 元数据为 null 不代表下线，不得过滤`,
      ).toContain(mustKeep)
    }
  })

  it('★★ 收上游真窗口（只认正有限数）', () => {
    const text = JSON.stringify({
      data: [
        { id: 'with-window', status: 'active', context_length: 1000000 },
        { id: 'null-window', status: 'active', context_length: null },
        { id: 'zero-window', status: 'active', context_length: 0 },
        { id: 'neg-window', status: 'active', context_length: -5 },
        { id: 'str-window', status: 'active', context_length: '1048576' },
        { id: 'inf-window', status: 'active', context_length: null },
      ],
    })
    const { contextWindows } = parseOfficeAceModelIds(text)
    expect(contextWindows.get('with-window'), '★ 真窗口要收').toBe(1000000)
    for (const bad of ['null-window', 'zero-window', 'neg-window', 'str-window', 'inf-window']) {
      expect(
        contextWindows.has(bad),
        `★★ ${bad} 不得产出窗口（不编造：null / 0 / 负数 / 字符串一律不填）`,
      ).toBe(false)
    }
  })
})

describe('★★★ 静态垫底 ∪ 动态拉取', () => {
  it('★★★ 远端独有的模型必须出现在目录里', async () => {
    const { fetchImpl } = modelsFetch(['brand-new-model'])
    const adapter = makeAdapter(fetchImpl)
    const models = await adapter.listModels('officeace')
    const ids = models.map((m) => m.id)
    expect(
      ids,
      '★★★ 远端独有的模型必须出现 —— 改前 probe() 把整份列表丢掉了',
    ).toContain('brand-new-model')
  })

  it('★★★ 静态表必须全部保留（垫底不许被远端顶掉）', async () => {
    /** 远端**故意**少报：只回一条。 */
    const { fetchImpl } = modelsFetch(['only-one'])
    const adapter = makeAdapter(fetchImpl)
    const ids = (await adapter.listModels('officeace')).map((m) => m.id)
    for (const m of OFFICEACE_MODELS) {
      expect(ids, `★★★ 静态条目 ${m.id} 不许因远端没报而消失`).toContain(m.id)
    }
  })

  it('★★★ 远端也报的模型 ⇒ 用静态条目（保住元数据）', async () => {
    const { fetchImpl } = modelsFetch(['deepseek-v4.1-flash'])
    const adapter = makeAdapter(fetchImpl)
    const models = await adapter.listModels('officeace')
    const hit = models.find((m) => m.id === 'deepseek-v4.1-flash')
    expect(hit, '静态条目必须存在且不重复').toBeDefined()
    expect(
      models.filter((m) => m.id === 'deepseek-v4.1-flash').length,
      '★★ 不得出现重复行（静态 ∪ 远端必须去重）',
    ).toBe(1)

    /**
     * ⚠️ **`listModels` 的返回类型是 `LlmModelInfo`，它没有 `reasoning` 字段**
     *   （档位只在 `LlmResolvedModelInfo` 上，那要问 `resolveModel`）。
     *   第一版我在 `listModels` 的返回值上断言 `reasoning` ⇒ 假红。
     *   ⇒ 改为两步：`listModels` 断「静态条目优先 + 不重复」，
     *     `resolveModel` 断「档位声明仍在」。
     */
    const resolved = await adapter.resolveModel('officeace', 'deepseek-v4.1-flash')
    const reasoning = (resolved as { reasoning?: { efforts?: readonly { id: string }[] } }).reasoning
    expect(
      reasoning?.efforts?.map((e) => String(e.id)),
      '★★ 静态条目优先 ⇒ 实测过的 6 档声明必须保住（远端条目不带任何元数据）',
    ).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max'])
  })

  it('★★ listAllModels（同步）也必须含远端', async () => {
    const { fetchImpl } = modelsFetch(['sync-only-model'])
    const adapter = makeAdapter(fetchImpl)
    await adapter.listModels('officeace')
    const all = adapter.listAllModels().map((m) => m.id)
    /**
     * ⚠️ 改前 `listAllModels` 直接 map 静态表 ⇒ 动态模型在这一处**永远看不到**
     *    ⇒ `listModels` 与 `listAllModels` 两份集合打架（本仓 Issue IKJW33）。
     */
    expect(all, '★★ listModels 与 listAllModels 必须同源').toContain('sync-only-model')
  })

  it('★★★ 远端读到「空数组」不等于探测失败（必须仍走静态垫底）', async () => {
    const { fetchImpl } = modelsFetch([])
    const adapter = makeAdapter(fetchImpl)
    const ids = (await adapter.listModels('officeace')).map((m) => m.id)
    /**
     * ⚠️ 上游回 `{"data":[]}` 是「读到但为空」。改前判据是 `probed: boolean`，
     *    改成对象后**必须**判 `probed !== undefined` 而不是 `ids.length > 0`
     *    —— 否则「读到但为空」会被误判成「读不到」⇒ 冷启动直接隐藏整组。
     */
    expect(ids.length, '★★★ 空远端 + 静态垫底 ⇒ 仍有模型').toBe(OFFICEACE_MODELS.length)
  })
})

describe('★★★ 静态垫底表（2026-12-03 补充的有价值条目）', () => {
  /**
   * ⚠️ **这条用例锁的是「补了哪些」这个决定本身**（变异 M11 第一版无牙：
   *   删掉 `kimi-k3` 那条静态后 12 条用例全绿 —— 因为没有任何断言点名它）。
   *
   * 依据：2026-12-03 真机 `/v2/models` 实测上游有 27 个模型，
   * 而本表原先只有 8 个。本次补的是**明确有价值**的几个（用户要求
   * 「先加上几个有价值的静态」）。
   */
  it('★★★ 必须包含这几个有价值的静态条目（且必须实测 200）', () => {
    const ids = new Set(OFFICEACE_MODELS.map((m) => m.id))
    /**
     * ★ 2026-12-03 逐条实测后修正：原来这份清单里的 `deepseek-v4-pro` /
     *   `openpangu-2.0-pro` / `openpangu-2.0-flash` **实测全是 404**
     *   （`ModelArts.81009` / `81004`），不该出现在推荐表里。
     *   ⇒ 换成实测 200 的那几个，并加上 `-1017`。
     */
    const required = [
      'glm-5.3-flash', // GLM flash 档（实测 200）
      'kimi-k3', // Kimi 最新代（实测 200）
      'deepseek-v4.1-flash-1017', // ★ 1017 快照版（实测 200，档位与正牌一致）
      'openpangu-2.1-pro', // 盘古系列（实测 200）
    ]
    for (const id of required) {
      expect(ids, `★★★ 静态垫底必须含 ${id}（逐条实测 200 的才有资格进表）`).toContain(id)
    }
  })

  it('★★★ 实测 404 的模型不得进静态推荐表', () => {
    const ids = new Set(OFFICEACE_MODELS.map((m) => m.id))
    /**
     * ⚠️⚠️ 这份清单是**逐条调用实测**得出的（不是看目录元数据猜的）：
     *   它们都回 `ModelArts.81009`「模型不存在」，选中只会让会话直接失败。
     *
     * 教训：上一版我按「三连 null ∧ version===id」猜死活，判死 17 条、
     *   真 404 也恰好 17 条 —— **数字对、集合错**，误杀 5 个能用的。
     *   ⇒ 「能不能用」只能靠**真发一个请求**确认。
     */
    const must404 = [
      'deepseek-v4-pro',
      'openpangu-2.0-pro',
      'openpangu-2.0-flash',
      'qwen3-32b',
      'deepseek-v4.1-flash-qianfan',
      'deepseek-v4.1-flash-bnt',
      'deepseek-v4.1-flash-1017-host',
      'glm-5.2-router',
      'glm-5.3-router',
      'kimi-k3-test-1009',
      'kimi-k3.1-pro',
    ]
    for (const id of must404) {
      expect(
        ids,
        `★★★ ${id} 实测 404（ModelArts.81009）—— 不得进静态推荐表`,
      ).not.toContain(id)
    }
  })

  it('★★ 未实测过窗口的条目不得编造 contextWindow', () => {
    /**
     * ⚠️ 红线：上游 `context_length` 为 `null` 时**不填**（不编造）。
     *   已实测有窗口的那几个照填（`1017` = 1000000、`openpangu-2.1-pro` = 524288）。
     *
     * ⚠️ 上一版这条写的是「上游全 null」—— **已证伪**：
     *   `deepseek-v4.1-flash` / `-1017` 实测给 `1000000`。
     */
    const noWindow = [
      'glm-5.3-flash', // 实测 ctx=null
      'kimi-k3', // 实测 ctx=null
    ]
    for (const id of noWindow) {
      const entry = OFFICEACE_MODELS.find((m) => m.id === id)
      expect(entry, `${id} 必须在表里`).toBeDefined()
      expect(
        Object.hasOwn(entry as object, 'contextWindow'),
        `★★ ${id} 上游没给窗口，不得编造`,
      ).toBe(false)
    }
    /** 反向对照：实测有窗口的必须填上。 */
    const withWindows: Array<[string, number]> = [
      ['deepseek-v4.1-flash-1017', 1_000_000],
      ['openpangu-2.1-pro', 524_288],
    ]
    for (const [id, win] of withWindows) {
      const entry = OFFICEACE_MODELS.find((m) => m.id === id)
      expect(
        (entry as { contextWindow?: number } | undefined)?.contextWindow,
        `★★ ${id} 上游实测给了 ${win}，必须照填`,
      ).toBe(win)
    }
  })

  it('★★ 不得收录内部版本别名', () => {
    const ids = new Set(OFFICEACE_MODELS.map((m) => m.id))
    /**
     * ⚠️ `-router` / `-test-*` / `-qianfan` / `-bnt` / `-1017-host` 等是
     * **内部版本别名**，用户不该直接选（且实测全是 404）。
     * 它们仍会经动态拉取出现 —— 那是诚实的：上游确实报了它们，但静态垫底表
     * 不该主动推荐。
     */
    const banned = ['glm-5.2-router', 'glm-5.3-router', 'kimi-k3-test-1009',
      'deepseek-v4.1-flash-0930', 'deepseek-v4.1-flash-qianfan', 'deepseek-v4.1-flash-bnt',
      'deepseek-v4.1-flash-1017-host']
    for (const id of banned) {
      expect(ids, `★★ 内部别名 ${id} 不该进静态推荐表`).not.toContain(id)
    }
  })
})

describe('★★★ 刷新链路（「刷新模型」必须真的重拉）', () => {
  it('★★★ adapter 必须暴露 refresh（否则刷新器对这家空转且零日志）', () => {
    const adapter = makeAdapter(modelsFetch([]).fetchImpl)
    expect(
      typeof adapter.refresh,
      '★★★ 骨架的 refresh 不会自动变成适配器成员 —— 必须显式转发',
    ).toBe('function')
  })

  it('★★★ refresh() 之后必须真的重打上游（无视 20 分钟 TTL）', async () => {
    const { fetchImpl, calls } = modelsFetch(['x'])
    const adapter = makeAdapter(fetchImpl)
    await adapter.listModels('officeace')
    const afterFirst = calls()
    /** 20 分钟内第二次：走缓存，不该再打。 */
    await adapter.listModels('officeace')
    expect(calls(), '★ TTL 内不该重复打上游').toBe(afterFirst)
    /** 刷新后必须重打。 */
    await adapter.refresh()
    expect(
      calls(),
      '★★★ 点「刷新模型」必须真的重拉 —— 只清 catalogAt 由骨架触发 loadCatalog',
    ).toBeGreaterThan(afterFirst)
  })

  it('★★ 骨架 refresh 的接线必须在（否则 adapter.refresh 是空转）', () => {
    expect(
      SRC,
      '★★ 必须给 createModelCatalog 传 config.refresh',
    ).toMatch(/refresh:\s*async\s*\(\)\s*=>\s*\{/)
    expect(
      SRC,
      '★★ adapter.refresh 必须转发 skeletonCatalog.refresh',
    ).toContain('this.skeletonCatalog.refresh?.()')
  })
})
