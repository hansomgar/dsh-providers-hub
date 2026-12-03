import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { OFFICEACE_MODELS } from '../../src/officeace-product.js'

/**
 * ★★★ **OfficeAce `deepseek-v4.1-flash` 的思考档位**（2026-12-03 真机实测）。
 *
 * ## 权威枚举来自上游自己的错误消息
 *
 * 发非法值 `BOGUS` 触发 400，上游原样吐出合法列表：
 *
 * ```
 * {"error":{"code":"ModelArts.81001",
 *   "message":"parameter check failed, reasoning_effort must be
 *              none or low or medium or high or xhigh or max"}}
 * ```
 *
 * ## 校验行为（实测）
 *
 * | 输入 | 结果 |
 * |---|---|
 * | 6 个合法值 | ✅ 200 |
 * | 非法值 / 空串 / 大写 `HIGH` / 带空格 | ❌ **400** `ModelArts.81001` |
 *
 * ## ⚠️ `minimal` 必须**不**声明
 *
 * 它在枚举外却回 200（静默降级到默认档）。实测均值：
 * `minimal` 100.0 vs 不传 120.5（差 17%）⇒ 选了等于没选。
 */

const SRC = readFileSync(resolve(process.cwd(), 'src/officeace-product.ts'), 'utf8')
const ADAPTER = readFileSync(resolve(process.cwd(), 'src/officeace-adapter.ts'), 'utf8')

describe('★★★ OfficeAce deepseek-v4.1-flash 思考档位', () => {
  it('★★★ 必须声明这 6 档（上游权威枚举）', () => {
    const entry = OFFICEACE_MODELS.find((m) => m.id === 'deepseek-v4.1-flash')
    expect(entry, 'deepseek-v4.1-flash 不在目录里').toBeDefined()
    const efforts = (entry as { efforts?: readonly string[] }).efforts
    expect(
      efforts,
      '★★★ 必须声明 efforts —— 不声明则界面上没有档位选择器',
    ).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max'])
  })

  it('★★★ 不得声明 minimal（会被静默降级）', () => {
    const entry = OFFICEACE_MODELS.find((m) => m.id === 'deepseek-v4.1-flash')
    const efforts = (entry as { efforts?: readonly string[] }).efforts ?? []
    expect(
      efforts,
      '★★★ minimal 不在上游枚举里、且会被静默降级 ⇒ 声明它等于骗用户',
    ).not.toContain('minimal')
  })

  it('★★★ 未实测的模型不得声明 efforts（不猜）', () => {
    /**
     * 声明错的档位 ⇒ 用户选中后收到 400，比「没有选择器」糟糕得多。
     *
     * ★ 2026-12-03 更新：`deepseek-v4.1-flash-1017` 也进了这份名单 ——
     *   用户要求「给 1017 也加上思考强度」，我**逐格实测过**它与正牌完全一致
     *   （6 档全 200、边界全 400、非法值报错文案逐字相同）才加。
     */
    const withEfforts = OFFICEACE_MODELS
      .filter((m) => Array.isArray((m as { efforts?: unknown }).efforts))
      .map((m) => m.id)
    expect(
      withEfforts,
      '★★ 只有这两款做过档位真机实测（正牌 + 1017 快照版）',
    ).toEqual(['deepseek-v4.1-flash', 'deepseek-v4.1-flash-1017'])
  })

  it('★★ defaultEffort 必须在声明的档位内', () => {
    const entry = OFFICEACE_MODELS.find((m) => m.id === 'deepseek-v4.1-flash')
    const efforts = (entry as { efforts?: readonly string[] }).efforts ?? []
    const def = (entry as { defaultEffort?: string }).defaultEffort
    expect(def, '★ 必须有 defaultEffort').toBeDefined()
    expect(efforts, '★★ defaultEffort 必须在 declared efforts 里').toContain(def)
  })

  it('★★ 档位顺序必须是上游声明的顺序（弱 → 强）', () => {
    const entry = OFFICEACE_MODELS.find((m) => m.id === 'deepseek-v4.1-flash')
    const efforts = (entry as { efforts?: readonly string[] }).efforts ?? []
    /**
     * ⚠️ **不按实测均值重排**：实测样本量（每组 4 次）不足以推翻上游枚举顺序
     *（`none` 125.5 > `high` 113.5 是采样噪声）。上游的枚举顺序才是权威。
     */
    expect(efforts).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max'])
  })
})

describe('★★★ deepseek-v4.1-flash-1017 的档位必须与正牌一致', () => {
  /**
   * ★ 2026-12-03 用户要求：「给 1017 也加上思考强度」。
   *
   * ## 加它的依据：逐格实测两者完全一致
   *
   * | 输入 | 正牌 | `-1017` |
   * |---|---|---|
   * | `none` / `low` / `medium` / `high` / `xhigh` / `max` | ✅ 200 | ✅ 200 |
   * | 不传 | ✅ 200 | ✅ 200 |
   * | 空串 / `HIGH` / `"high "` | ❌ 400 | ❌ 400 |
   *
   * **最硬的证据**是非法值的报错文案**逐字相同**（枚举由上游同一份代码校验）：
   * `reasoning_effort must be none or low or medium or high or xhigh or max`
   */
  it('★★★ 1017 必须在静态表里且声明了 efforts', () => {
    const entry = OFFICEACE_MODELS.find((m) => m.id === 'deepseek-v4.1-flash-1017')
    expect(entry, '★★★ 1017 必须在静态垫底表里').toBeDefined()
    expect(
      (entry as { efforts?: readonly string[] }).efforts,
      '★★★ 1017 必须声明 6 档（实测与正牌逐格一致）',
    ).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max'])
  })

  it('★★★ 1017 与正牌必须共用同一份 efforts（不新造第二份）', () => {
    const base = OFFICEACE_MODELS.find((m) => m.id === 'deepseek-v4.1-flash')
    const v1017 = OFFICEACE_MODELS.find((m) => m.id === 'deepseek-v4.1-flash-1017')
    const a = (base as { efforts?: readonly string[] }).efforts
    const b = (v1017 as { efforts?: readonly string[] }).efforts
    /**
     * ⚠️ 必须是**同一个数组引用**（`toBe` 不是 `toEqual`）：
     *   上游枚举只有一份，本仓「一份语义两处实现」是红线。
     *   写成两份一模一样的字面量 ⇒ 将来上游改枚举必然只改一处。
     */
    expect(b, '★★★ 必须复用 `DEEPSEEK_V41_FLASH_EFFORTS` 同一个常量').toBe(a)
  })

  it('★★ 1017 的 defaultEffort 也必须在声明的档位内', () => {
    const entry = OFFICEACE_MODELS.find((m) => m.id === 'deepseek-v4.1-flash-1017')
    const efforts = (entry as { efforts?: readonly string[] }).efforts ?? []
    const def = (entry as { defaultEffort?: string }).defaultEffort
    expect(def, '★ 1017 必须有 defaultEffort').toBeDefined()
    expect(efforts, '★★ defaultEffort 必须在 declared efforts 里').toContain(def)
  })

  it('★★ 1017 不得声明 multimodal（没做过图片实测）', () => {
    const entry = OFFICEACE_MODELS.find((m) => m.id === 'deepseek-v4.1-flash-1017')
    /**
     * ⚠️ 正牌声明了 `multimodal: true`（实测能收图），但 `-1017`
     *   **我没有做过图片实测** ⇒ 不复制该能力。
     *   声明错会让图片在入库阶段被静默替换/拒绝，症状极难诊断。
     */
    expect(
      Object.hasOwn(entry as object, 'multimodal'),
      '★★ 1017 未实测图片能力 ⇒ 不得声明 multimodal',
    ).toBe(false)
  })

  it('★★ 1017 的窗口用上游实测值 1000000', () => {
    const entry = OFFICEACE_MODELS.find((m) => m.id === 'deepseek-v4.1-flash-1017')
    /**
     * ⚠️ 与正牌的 `1_048_576`（1 MiB，人工校准值）**不同** —— 这里用上游
     *   `/v2/models` 的 `context_length` 原始值 `1000000`。两者都不编造。
     */
    expect(
      (entry as { contextWindow?: number }).contextWindow,
      '★ 1017 窗口 = 上游 context_length',
    ).toBe(1_000_000)
  })
})

describe('★★★ 声明必须与「真的发出去」成对', () => {
  /**
   * ★★★ 本仓库反复记录「声明了但从不发送」这类分叉。
   *
   * 我第一版就只补了目录声明，请求体里**没有** `reasoning_effort`
   * ⇒ 用户选了 `max` 仍按默认档跑 ⇒ 选择器是个摆设。
   */
  it('★★★ adapter 必须把 reasoning_effort 发进请求体', () => {
    /**
     * ⚠️⚠️ **不能只查整个文件里有没有 `reasoning_effort` 字样**
     *（变异 M5 第一版无牙：注释里有这个词，把请求体那一行删掉照样全绿）。
     *
     * ⇒ 必须锚定到**请求体构造的那段**：`JSON.stringify({` 之后、
     *   到 `effectiveEffort` 那一行为止的片段。
     */
    const at = ADAPTER.indexOf('const payload = JSON.stringify({')
    expect(at, '找不到 payload 构造').toBeGreaterThan(0)
    const payloadBlock = ADAPTER.slice(at, at + 1200)
    expect(
      payloadBlock,
      '★★★ payload 里必须有 `reasoning_effort` —— 只声明不发送 ⇒ 档位选择器是摆设',
    ).toContain('reasoning_effort: effectiveEffort')
  })

  it('★★★ 只发「该模型声明过」的档位（第二道闸门）', () => {
    /**
     * ⚠️ 跨进程字段形状不受 TS 保护 ⇒ 必须运行时校验。
     * 非法值原样透传会让上游 400 把整条请求打死。
     */
    expect(ADAPTER, '★ 必须有 effortsOfModel 白名单').toContain('effortsOfModel')
    expect(ADAPTER, '★ 必须 includes 校验').toMatch(/effortsOfModel\.includes\(/)
  })

  it('★★ listModels 与 resolveModel 都必须声明 reasoning（两处同源）', () => {
    const occurrences = (ADAPTER.match(/ReasoningEffortId\(/g) ?? []).length
    expect(
      occurrences,
      '★★ 两处（toCatalogEntry / resolveModel）都要声明——只补一处会让选择器与实际能力分叉',
    ).toBeGreaterThanOrEqual(4) // 每处至少 2 次（efforts + defaultEffort）
  })
})
