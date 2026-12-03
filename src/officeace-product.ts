/**
 * OfficeAce（华为 ModelArts MaaS 办公助手）产品配置。
 *
 * ## 架构：与 AutoClaw 相反，**直连云端可行**
 *
 * AutoClaw 的上游被阿里云 WAF 锁死（拦 `X-Authorization`），必须经本机网关。
 * OfficeAce 相反：它本地 `127.0.0.1:3004` 的 API 是**明文 JS**（`packages/api/dist`），
 * 鉴权逻辑白纸黑字，云端端点接受标准 HTTP 鉴权 ⇒ **纯 Node 直连即可**。
 *
 * ## 鉴权（2026-10-12 实测打通）
 *
 * ```
 * Authorization: Basic base64(model_app_key + ":" + model_app_secret)
 * ```
 *
 * 凭据存放链（全部本机可读，无需 OfficeAce 运行）：
 *
 * 1. **Redis 6399**（OfficeAce 内置，密码在 Windows 凭据管理器
 *    `OfficeClaw/redis/password`，同一 Windows 用户可直接 `CredRead`）；
 * 2. 键 `office-claw:oc:session:user:<userId>` 的 JSON 里
 *    `providerState.modelInfo.model_auth_info.model_app_key|model_app_secret`；
 * 3. 华为 OAuth `refresh_token` 也在同一 JSON（`providerState.credential`，
 *    实测有效期 30 天），到期可静默续期。
 *
 * ## 模型
 *
 * `/v2/models` 返回 11 个：GLM-5.1/5.2/5.3、DeepSeek-V4(.1)、Qwen3(30B/32B)、
 * Kimi-K2.6、盘古 2.0（pro/flash）。实测 `toolCallingSupported: true`。
 *
 * ⚠️ 端点返回 **`reasoning_content`**（思考链独立字段），流式解析需兼容。
 */

/** 华为 MaaS 端点（OfficeAce 预置账号走这个代理域）。 */
const DEFAULT_BASE_URL = 'https://officeace.cn-southwest-2.huaweicloud-agentarts.com'

/** 官方 MaaS 直连域（`/v2/models` 同样可用）。 */
export const OFFICIAL_MAAK_BASE_URL = 'https://api.modelarts-maas.com'

export interface OfficeAceProduct {
  readonly id: 'officeace'
  readonly displayName: string
  /** 面板上显示的额度单位（华为云按 token 计费）。 */
  readonly quotaUnit: string
  readonly defaultBaseUrl: string
  readonly chatPath: string
  readonly modelsPath: string
  /** 会话级超时（毫秒）。推理含思考链，给足。 */
  readonly requestTimeoutMs: number
  /** 首字节超时。 */
  readonly headerTimeoutMs: number
  /** SSE 帧间空闲超时。 */
  readonly chunkTimeoutMs: number
}

export const OFFICEACE: OfficeAceProduct = {
  id: 'officeace',
  displayName: 'OfficeAce',
  quotaUnit: 'Token',
  defaultBaseUrl: DEFAULT_BASE_URL,
  chatPath: '/v2/chat/completions',
  modelsPath: '/v2/models',
  requestTimeoutMs: 600_000,
  headerTimeoutMs: 180_000,
  chunkTimeoutMs: 300_000,
}

/**
 * DSH 侧暴露的模型（精选常用的 8 个；全部 11 个里 2 个 test 档不暴露）。
 *
 * ⚠️ 网关 `/v2/models` 返回的是平台目录，**不保证该账号已订阅**——但预置账号
 * 实测全目录可用（2026-10-12 仅测 glm-5.2，其余按目录暴露）。
 *
 * ## `multimodal`（2026-10-13 首测，**2026-12-03 全量复测**）
 *
 * `/v2/models` **不返回任何能力元数据**（只有 id），故逐个用 PNG 以
 * 标准 OpenAI `image_url` parts 实测（`probe-image.js` / `probe-image2.js`）。
 *
 * ### 2026-12-03 复测（用户要求「不清楚的默认写成支持」时做的）
 *
 * ⚠️ 先自证探针有效：正牌 `deepseek-v4.1-flash` 回「红色」、`prompt_tokens`
 * 从 223 起跳（图片确实编进去了）⇒ 下面的否定结论不是探针坏了。
 *
 * | 模型 | 图片输入 | 证据 |
 * |---|---|---|
 * | `deepseek-v4.1-flash` | ✅ | 200，答「红色」 |
 * | `kimi-k2.6` | ✅ | 200（2026-10-13）|
 * | **`glm-5.3-flash`** | ✅ | **2026-12-03 新增实测**：200，答「红色」 |
 * | **`deepseek-v4.1-flash-1017`** | ✅ | **2026-12-03 新增实测**：200，答「红色」 |
 * | **`kimi-k3`** | ✅ | **2026-12-03 新增实测**：200，答「红色」 |
 * | `deepseek-v4-flash` | ❌ | 400 `ModelArts.81009` / `81001` |
 * | `glm-5.3` / `5.2` / `5.1` | ❌ | 400 `ModelArts.81001`（`content[1]` 字段不认）|
 * | `qwen3-32b` / `30b-a3b` | ❌ | 400「is not a multimodal model」（服务端明说）|
 * | **`openpangu-2.1-pro`** | ❌ | **2026-12-03 实测**：400 `81001`
 *   `content[1] has invalid field(s): text, type`。**`image_url` 与 `image`
 *   两种 part 形态都试过，全 400** ⇒ 确定不支持，不是形态没猜对 |
 *
 * ⚠️ 此表是 **DSH 图片准入闸门**的依据（`listModels` 的 `inputModalities`）：
 * 不声明 `image` 时附件在入库阶段就被拒。漏报只是少个功能；**误报**会让
 * 用户选了不支持图片的模型却收到含图请求 —— 上游 400，一轮对话报废。
 *
 * ⚠️⚠️ **2026-12-03 用户要求「不清楚的默认写成支持」，但这一步之后
 * 已经没有「不清楚」的了**（全量复测完毕）：原先「不清楚」的 4 个里
 * 3 个实测支持（已补声明）、1 个（`openpangu-2.1-pro`）实测两种形态都 400。
 * ⇒ 已支持的全登记，**实测不支持的仍然不登记** —— 那条红线的理由没有变。
 *   若将来出现真正「没法测」的模型（如新上线但无凭据可调），按用户意图
 *   应先测；测不了才按「默认支持」处理，并在注释里标明「未测」而不是「实测支持」。
 *
 * ## ⚠️⚠️ `contextWindow`：初版全是**估值**，2026-10-15 真机取证后逐项改正
 *
 * 初版这一列没有任何实测依据：GLM 三行的 `202_752` 与 CodeArts 表里的 `GLM-5.2`
 * **逐字相同**（见 `llm-adapter.ts` 的 `CONTEXT_WINDOWS`），`deepseek-v4.1-flash`
 * 的 `196_608` 则查无出处。实测它**比真实上限小 5.3 倍** —— 后果不是报错而是
 * **静默降级**：DSH 的自动压缩阈值是 `0.8 × contextWindow ≈ 157K`
 * （`dsh-compaction-basic`），于是上下文一涨到 157K 就被压缩，
 * **1M 的能力永远吃不到**（用户报障「上下文窗口是不是设错了」的根因）。
 *
 * 取证**不必穷举**：故意发一个远超上限的 prompt，上游在**推理前**就拒绝，
 * 并在报文里**自报上限**（被拒请求不产生生成费用）。另用**针尖试验**交叉验证：
 * 密码放最**头部**、提问放最**尾部**，`prompt_tokens = 1_020_054` 时模型仍
 * **准确答出**密码 ⇒ 不只是「请求被接受」，也**不是**网关静默截断头部。
 *
 * | 模型 | 上游原话（`POST {maasBaseUrl}/v2/chat/completions`） | 取值 |
 * |---|---|---|
 * | `deepseek-v4.1-flash` | `input token limit is 1048576` | `1_048_576` |
 * | `deepseek-v4-flash` | `… must less than the maximum input length 1044480` | `1_044_480` |
 * | `glm-5.2` | 同上句式，`1044480` | `1_044_480` |
 * | `glm-5.1` | 同上句式，`196608` | `196_608` |
 * | `kimi-k2.6` | 同上句式，`262144` | `262_144` |
 * | `qwen3-32b` / `qwen3-30b-a3b` | `maximum context length is 131072 tokens` | `131_072`（**原值即正确**）|
 * | `glm-5.3` | 只回 `Prompt exceeds max length`，**不给数** ⇒ 改走**夹逼**（见下）| `1_048_576` |
 *
 * ⚠️ `glm-5.3` 是唯一**不给数**的模型，故用**夹逼**取证（2026-10-15 实测）：
 * `1_200_004` 拒、`1_050_038` 拒、**`1_048_025` 接受（200）**
 * ⇒ 上限落在 `(1_048_025, 1_050_038]`，区间宽 2_013 且**只含一个整数兆**
 * （1 MiB = `1_048_576`）⇒ 取值确定。
 * ⚠️ 它的**针尖问句没判成**：`glm-5.3` 是思考型模型，`max_tokens` 被
 * `reasoning_content` 吃满后 `content` 恒为空 —— 那是**判分口径**问题不是截断
 * （探针的输出预算已从 128 提到 2048），窗口结论**不依赖**针尖。
 *
 * ⚠️ 填的是**输入上限**（上游措辞就是 `input token limit`），而 DSH 的
 * `contextWindow` 是「输入 + 输出」的总容量 ⇒ 这样填是**偏保守**的：
 * 压缩阈值稳稳落在上游硬限之下。
 * ⚠️ `/v2/models` **不返回任何窗口元数据**，故上表是这一列**唯一**的依据；
 * 上游改值只能靠重跑探针发现（脚本见 `docs/agent-notes/providers-officeace.md`）。
 *
 * ⚠️ `maxTokens` 同样能自报：`deepseek-v4.1-flash` / `deepseek-v4-flash` 是
 * `max_tokens range is [1, 393216]`，GLM 三兄弟是 `[0, 131072]`，
 * `kimi-k2.6` 连 `2_000_000` 都不拒（**未取到上限**，故留保守值）。
 * 但 ⚠️ **目前没有任何代码读 `maxTokens`**（`resolveModel` 只下发 `contextWindow`
 * 与模态）⇒ 它是**死字段**，填了不生效；要用得先接 `defaultMaxTokens`。
 */
/**
 * ★★★ **思考档位（`reasoning_effort`）** —— 2026-12-03 真机实测（`deepseek-v4.1-flash`）。
 *
 * ## 权威枚举来自**上游自己的错误消息**
 *
 * 发一个非法值 `BOGUS` 触发 400，上游原样吐出合法列表：
 *
 * ```
 * {"error":{"code":"ModelArts.81001",
 *   "message":"parameter check failed, reasoning_effort must be
 *              none or low or medium or high or xhigh or max"}}
 * ```
 *
 * ⇒ **6 档，没有 `minimal`**。
 *
 * ## 校验行为（实测）
 *
 * | 输入 | 结果 |
 * |---|---|
 * | `none` / `low` / `medium` / `high` / `xhigh` / `max` | ✅ 200 |
 * | 非法值 / 空串 / 大写 `HIGH` / 带空格 `"high "` | ❌ **400** `ModelArts.81001` |
 *
 * ⇒ **严格白名单 + 大小写敏感 + 不容忍空白**。
 *
 * ## ⚠️ `minimal` 会「静默降级」（不要声明它）
 *
 * `minimal` 不在枚举里，但**返回 200 而非 400**（陷阱）。分布实测（每组 4 次）：
 *
 * | 值 | reasoning_tokens 均值 |
 * |---|---|
 * | `minimal` | **100.0** |
 * | 不传 | **120.5** |
 * | `high` | 113.5 |
 * | **`max`** | **240.3** |
 *
 * ⇒ `minimal` 与「不传」几乎重合（差 17%）⇒ **被静默降级到默认档**。
 * 声明它会骗用户「选了最小思考」，实际没用。
 *
 * ## ⚠️ 档位间的思考量差异**不单调**（如实登记）
 *
 * 实测均值：`none` 125.5 > 不传 120.5 > `high` 113.5。
 * **中间档位的排序被采样噪声淹没**（`none` 出现过 182 的离群值）。
 *
 * 唯一**确定**的是 `max` 显著更高（240.3，约为其他档 2 倍）。
 * ⇒ 本表按**上游声明的官方顺序**（弱 → 强）排列，不按实测均值重排
 *   —— 上游的枚举顺序才是权威，实测样本量不足以推翻它。
 *
 * ## 为什么排在 `none` 之前（而不是按强度升序从 none 开始）
 *
 * 与 `astudio-product.ts` 的既有做法一致：`none`（关闭思考）在最前，
 * 之后才是强度递增。这是本仓库既有的展示约定。
 */
const DEEPSEEK_V41_FLASH_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const

/**
 * ★ **模型目录（静态垫底）**。
 *
 * ## 两段式：静态垫底 + 动态拉取（2026-12-03 用户要求）
 *
 * 用户原话：「补上动态拉呀，跟其他供应商一样，平时用静态垫底，点击刷新模型时就动态拉，
 * 你先加上几个有价值的静态，然后再加上动态拉」。
 *
 * - **静态表（本常量）**：冷启动 / 离线 / 上游故障时垫底，保证列表永不为空。
 * - **动态表（`/v2/models`）**：20 分钟 TTL + 「刷新模型」时强制重拉。
 *   两者**并集**输出，静态条目优先（它带 `contextWindow` / `efforts` 等元数据）。
 *
 * ## ⚠️ 静态表新增条目的依据（2026-12-03 真机 `/v2/models` + 逐条调用实测）
 *
 * 上游实际返回 **27 个模型**，而本表原先只有 8 个。补的是**逐条实测可调通、
 * 且明确有价值**的那些：
 *
 * | id | 为什么补 | 实测 |
 * |---|---|---|
 * | `glm-5.3-flash` | GLM 的 flash 档，成本最低 | ✅ 200 |
 * | `kimi-k3` | Kimi 最新代；原表只有 `kimi-k2.6` | ✅ 200 |
 * | `deepseek-v4.1-flash-1017` | 1017 快照版，**档位支持与正牌逐格一致** | ✅ 200 |
 * | `deepseek-v4-pro` | DeepSeek pro 档 | ❌ 404（**未补**，见下）|
 * | `openpangu-2.1-pro` | 盘古系列 | ✅ 200 |
 *
 * ## ⚠️⚠️ 「逐条实测」不是可选项（2026-12-03 教训）
 *
 * 我上一版按 `/v2/models` 的**元数据形状**猜死活，判据「三连 null ∧ version===id」
 * 判死 17 条、真 404 也恰好 17 条 —— **数字对、集合错**，误杀 5 个能用的、
 * 放行 5 个真 404 的。详见 `officeace-adapter.ts` 的 `parseOfficeAceModelIds`。
 *
 * ⇒ **进静态表的唯一门槛是「实测 200」**，不是目录元数据长什么样。
 *
 * 实测结论（27 条）：**可调通 10 / 404 十四条 / 403 三条**。
 * 后者（`status: "disabled"`）是「服务未开通」，不是模型不存在。
 *
 * ⚠️ **刻意不补的**（实测 404，选中只会拿到 `ModelArts.81009`）：
 *   `-qianfan` / `-bnt` / `-1017-host` / `-router`（网关别名）/
 *   `-test-1009` / `-1019` / `-a3` / `-harmony` / `deepseek-v4-pro` / `qwen3-32b`。
 *   它们**仍会经动态拉取出现**（上游确实报了），那部分不隐藏 —— 见下一条。
 *
 * ## ⚠️ `contextWindow` 的来源已修正（2026-12-03）
 *
 * 旧注释说「上游 `context_length` 全是 `null`」—— **错的**：
 * `deepseek-v4.1-flash` / `-1017` 实测给 **`1000000`**，`openpangu-2.1-pro` 给 `524288`。
 * ⇒ 下表里没填窗口的条目是「上游确实没给」，不是「我没去读」。
 *   远端独有条目现在会带上游真值（见 `remoteEntry`）。
 *
 * ⚠️ `efforts` 只在**真机实测过的模型**上声明。未实测的模型**不猜**
 *（声明错的档位会让用户选中后收到 400，比「没有档位选择器」糟糕得多）。
 */
export const OFFICEACE_MODELS = [
  { id: 'glm-5.3', name: 'GLM-5.3', contextWindow: 1_048_576, maxTokens: 131_072 },
  /**
   * ★ **2026-12-03 起声明 `multimodal`**（用户要求「不清楚的默认写成支持」时实测）。
   *
   * ⚠️ 注意它和同门 `glm-5.3` / `5.2` / `5.1` **不同**：那三个实测 400
   *   （`content[1]` 字段不认），而 `glm-5.3-flash` 实测 **200 且正确答出「红色」**
   *   ⇒ 这一族里只有 flash 支持图片。**不要因为「同族」就整组套用**。
   */
  { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', maxTokens: 131_072, multimodal: true },
  { id: 'glm-5.2', name: 'GLM-5.2', contextWindow: 1_044_480, maxTokens: 131_072 },
  { id: 'glm-5.1', name: 'GLM-5.1', contextWindow: 196_608, maxTokens: 131_072 },
  {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek-V4.1-Flash',
    contextWindow: 1_048_576,
    maxTokens: 393_216,
    multimodal: true,
    /** ★ 2026-12-03 真机实测（见上方 `DEEPSEEK_V41_FLASH_EFFORTS` 的长注释）。 */
    efforts: DEEPSEEK_V41_FLASH_EFFORTS,
    defaultEffort: 'high',
  },
  {
    /**
     * ★ **1017 快照版**（2026-12-03 用户要求「给 1017 也加上思考强度」）。
     *
     * ## 为什么它与正牌共享同一份 `efforts`
     *
     * 逐格实测对比（含边界），**两者完全一致**：
     *
     * | 输入 | 正牌 | `-1017` |
     * |---|---|---|
     * | `none` / `low` / `medium` / `high` / `xhigh` / `max` | ✅ 200 | ✅ 200 |
     * | 不传 | ✅ 200 | ✅ 200 |
     * | 空串 / `HIGH` / `"high "` | ❌ 400 | ❌ 400 |
     * | `minimal` | ✅ 200（静默降级）| ✅ 200（同）|
     *
     * **非法值的报错文案逐字相同**（这是最硬的证据 —— 枚举由上游同一份代码校验）：
     *
     * ```
     * parameter check failed, reasoning_effort must be
     * none or low or medium or high or xhigh or max
     * ```
     *
     * ⇒ 复用 `DEEPSEEK_V41_FLASH_EFFORTS`，**不新造一份**（「一份语义两处实现」
     *   正是本仓红线；将来上游改枚举只改一处）。
     *
     * ⚠️ **`minimal` 同样不声明**：它与正牌一样会静默降级到默认档
     *   （实测均值 100.0 vs 不传 120.5）。
     *
     * ## 窗口与模态
     *
     * - `contextWindow` 用上游实测值 **`1000000`**（`/v2/models` 的 `context_length`）。
     *   ⚠️ 与正牌的 `1_048_576`（1 MiB）**不同** —— 那是本表既有条目的人工校准值，
     *   这里是上游原始值。两者都不编造，各自有据。
     * - ★ **2026-12-03 起声明 `multimodal`**：实测 200 且正确答出「红色」
     *   （与正牌同法取证，探针已自证有效）。原先这里写「我没做过图片实测
     *   ⇒ 不复制该能力」，现在测了，结论是**支持**。
     */
    id: 'deepseek-v4.1-flash-1017',
    name: 'DeepSeek-V4.1-Flash-1017',
    contextWindow: 1_000_000,
    maxTokens: 393_216,
    multimodal: true,
    efforts: DEEPSEEK_V41_FLASH_EFFORTS,
    defaultEffort: 'high',
  },
  { id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', contextWindow: 1_044_480, maxTokens: 393_216 },
  /**
   * ★ **2026-12-03 起声明 `multimodal`**：实测 200 且正确答出「红色」。
   * ⚠️ 同门的 `kimi-k2.6` **早就声明了**（2026-10-13 实测），这里是把
   *   `kimi-k3` 这个新一代补上 —— 两者都实测支持。
   */
  { id: 'kimi-k3', name: 'Kimi-K3', maxTokens: 131_072, multimodal: true },
  { id: 'kimi-k2.6', name: 'Kimi-K2.6', contextWindow: 262_144, maxTokens: 131_072, multimodal: true },
  {
    /** ★ 盘古 2.1-pro：实测 200，上游 `context_length` 给 `524288`。 */
    id: 'openpangu-2.1-pro',
    name: 'OpenPangu-2.1-Pro',
    contextWindow: 524_288,
    maxTokens: 131_072,
  },
  { id: 'qwen3-30b-a3b', name: 'Qwen3-30B-A3B', contextWindow: 131_072, maxTokens: 65_536 },
] as const

/** 单模型上限兜底（目录未返回时用）。 */
export const FALLBACK_CONTEXT_WINDOW = 131_072
