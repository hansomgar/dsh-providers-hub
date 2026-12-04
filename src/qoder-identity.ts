/**
 * ★★★ Qoder 侧「会让请求被丢进无尽队列的身份串」剥离（本仓 issue #191）。
 *
 * ## 报障与定性
 *
 * 用户报障（issue #191，`[疑似Bug] QoderCN下的模型无法使用`）：
 *
 * > 现象为，**远端始终无回传数据，亦无错误提示**；同一账号在 QoderCN 官方客户端完全正常。
 *
 * 最终由报障者自己定位（issue #191 评论 10）：
 *
 * > **系统提示词中不能出现非 Qoder 的其他 Harness，否则就会被路由到一条无尽的等待
 * > 队列中去。**
 *
 * 关掉 DSH 的身份注入后（评论 12）：
 *
 * > **所有模型都可用了，包括但不限于 qwen 家族、step 5 等。**
 *
 * ## 上游行为（magpie-community/plugins#1220 的逐帧取证）
 *
 * 请求**发得出去**，上游也**回 200**，但回的是一个 `10605` 排队帧：
 *
 * ```
 * {"code":"10605","isQueued":true,"modelKey":"dfmodel","queueCount":1,
 *  "queueType":"p4","retryAfterSeconds":60,"subCode":"RESOURCE_LIMIT",...}
 * ```
 *
 * 此后**队列状态逐字节不变**（60 秒内轮询 5 次全同），agent 只收到 `: keepalive`
 * —— **零内容帧、零错误**。这就是「无限转圈但没有任何报错」的来源。
 *
 * ⚠️ 与「队列在推进」必须区分：`queueCount` 会降的那种排队是**正常**的，
 * 上游要求等完（magpie #807 已按「与官方客户端一致」结案）。
 *
 * ## 为什么本家选「删除」，而同族 buddy / workbuddy 选「改写」
 *
 * ⚠️ **先更正一条我写错的推理（如实登记）**：
 *   本节初稿声称「换任何 `You are …` 仍落在同一判定面上」。
 *   2026-12-04 实测**证伪**了它 ——
 *
 * | `messages[]`-system 里放什么 | 结果 |
 * |---|---|
 * | 原句（DSH 身份句） | ⛔ 35s 超时 |
 * | **删除** | ✅ 200 / 1148ms |
 * | **腾讯式改写**（`You are an AI coding assistant, powered by a large language model`）| ✅ **200 / 1519ms** |
 * | 中性句「你是一个用于编码工作的 AI 智能体。」 | ✅ 200 / 1882ms |
 * | 自述 Qoder（`You are Qoder, an AI coding assistant.`）| ✅ 200 / 1915ms |
 *
 * ⇒ **被拦的是「这一句具体文本」，不是「任何身份自述」**。改写**也**能过。
 *
 * ## 那为什么仍然选删除
 *
 * ⚠️ **为了避免「措辞跑步机」**。本仓 `marvis-identity.ts` 记着同一形态的代价：
 *
 * > 这是**第三代**：原句 → 官方同形句 → 本表的替换值。每换一次措辞都可能被上游
 * > 再次登记。
 *
 * ⇒ 改写策略必须长期维护「哪句是放行措辞」的清单，而上游随时可能把新措辞
 *   加进黑名单（marvis 已经发生过一次）。**不存在的句子不会被登记** ——
 *   删除是唯一**没有这个跑步机**的形态。
 *
 * ⚠️ 删除的副作用可接受：那句是**纯身份声明**，而 persona
 *   （`You are a coding agent powered by the {{model}} model.`）**完全保留**，
 *   模型仍知道自己是什么、在做什么。
 *
 * ⚠️ 结论：**两家的差异是策略选择，不是能力差异**。若哪天删除策略也失效
 *   （上游改成「system 块里不许有任何 You are…」），改走 buddies 的改写表
 *   是可用的退路 —— 已实测有效。
 *
 * ## 作用面（**只允许**作用于 system 文本）
 *
 * 判据是 system prompt。用户正文里出现这句话**不在**本函数范围内 ——
 * 改用户正文既换不来放行，又会破坏历史回读证据（与 marvis 那条纪律同因）。
 */

/**
 * 被 Qoder 路由判据命中的身份串。
 *
 * ⚠️ 与 DSH `@deepseek-ai/dsh-system-prompt` 的 `harness:identity` section
 * **逐字一致**（2026-12-04 从安装目录取证）：
 *
 * ```js
 * if (config.includeHarnessIdentity ?? true) {
 *   this.section({ name: 'harness:identity', text: 'You are an AI agent powered by DeepSeek Harness.' })
 * }
 * ```
 *
 * ## ⚠️ 前后空白各自的处理方式（两处都实测踩过）
 *
 * - **行首 `[ \t]*`**：句末可能有尾随空格（DSH 用模板拼 section）。
 * - **前置 `\n*`**：身份句通常**独占一段**（前后各一个空行）⇒ 只删句子会
 *   在原地留下 `\n` 空洞，实测变成**连续 3 个空行**。
 *   把前置换行一起吃掉，段落自然收拢（相邻两段之间仍保留一个空行）。
 * - **句末不跨行**：`[ \t]*` 而非 `\s*` —— `\s` 会把**下一段的空行**也吃掉，
 *   那会把后面整段正文「粘」到上一段末尾。
 */
/**
 * 上游指纹的**精确匹配语义**（2026-12-04 真机两轮 31 格实测）。
 *
 * ## 结论：大小写敏感的**子串匹配**，子串 = 本文件这一句（含句号）
 *
 * | 变体 | 结果 |
 * |---|---|
 * | 原文 | ⛔ 拦 |
 * | 前置 / 后置 / 前后空格 | ⛔ 全拦 |
 * | 前后各加空行 | ⛔ 拦 |
 * | 句末再加一个句号 | ⛔ 拦 |
 * | **前面 / 后面另加一句** | ⛔ **拦** |
 * | **markdown 加粗 \`**…**\`** | ⛔ **拦** |
 * | \`DeepSeekHarness\`（去空格） | ✅ 过 |
 * | \`DeepSeek-Harness\` / \`DeepSeek_Harness\` | ✅ 过 |
 * | **\`DeepSeek  Harness\`（双空格）** | ✅ **过** |
 * | 全小写 / 全大写 | ✅ 过 |
 * | 去掉句号 | ✅ 过 |
 * | 仅词元 \`DeepSeek Harness\` | ✅ 过 |
 * | \`Harnesss\`（多一个 s） | ✅ 过 |
 * | \`DeepSeek, Harness\`（逗号） | ✅ 过 |
 * | 中间换行 | ✅ 过 |
 * | 感叹号 / 全角句号替代句末句点 | ✅ 过 |
 * | 中文改写 | ✅ 过 |
 *
 * ⇒ **判据三条**：① 子串包含（前后加料照样拦）；② 大小写敏感；
 *   ③ **不归一空白、句号是子串的一部分**。
 *
 * ## 对本模块的两个含义
 *
 * 1. **正则必须比上游宽松**（本文件用 \`\\s+\` + \`i\`）：上游每改一次子串
 *    （加词/换标点），窄正则就会漏删 —— 而漏删的后果是**黑洞**（见上）。
 *    宽松多删几个字符是无害的。
 * 2. **删除策略天然免疫**：删掉的句子不可能再「包含」任何子串。
 *    这也正是本家不选「改一个字符」（buddy 那套）的底气 ——
 *    改字符虽然实测有效，但要依赖「改到哪个字符刚好不在名单里」。
 */
const BLOCKED_IDENTITY_PATTERNS: readonly RegExp[] = [
  /\n*[ \t]*You\s+are\s+an?\s+AI\s+agent\s+powered\s+by\s+DeepSeek\s+Harness\.?[ \t]*/gi,
]

/**
 * 把 system 文本里**会让 Qoder 排进无尽队列**的身份串删掉。
 *
 * 纯函数：没有命中时**原样返回**（引用相同，调用方可据此跳过重建）。
 *
 * ⚠️ 调用点只有一处（`qoder-adapter.ts` 构造 `systemText` 时）。
 *   **不要**把它挂到别的 provider 上 —— 上游名单各家不同源。
 *
 * @param text 即将作为请求体 `system` 字段发出的文本
 */
export function stripQoderBlockedIdentity(text: string): string {
  let out = text
  for (const pattern of BLOCKED_IDENTITY_PATTERNS) {
    out = out.replace(pattern, '')
  }
  if (out === text) return text
  /**
   * ⚠️ 收尾必须 `trimStart`：原句通常是 prompt 的**第一句**，删掉后
   *   开头会留下一串空行。这不影响上游判定，但会让落盘的 prompt 看起来
   *   像「配置错乱」，排查时误导人。
   */
  return out.trimStart()
}

/**
 * 判断一段文本里**是否还留着**被拦的身份串。
 *
 * 仅供守卫与诊断使用（`stripQoderBlockedIdentity` 的结果应当是 `false`）。
 */
export function hasQoderBlockedIdentity(text: string): boolean {
  return BLOCKED_IDENTITY_PATTERNS.some((pattern) => {
    /** `g` 标志的 `lastIndex` 会跨调用残留 ⇒ 每条判据都重建一次。 */
    const probe = new RegExp(pattern.source, pattern.flags.replace('g', ''))
    return probe.test(text)
  })
}

// ── ★★★ 真正的触发面：`messages[]` 里的 system 块 ────────────────────────
//
// ## 实测（2026-12-04，本机真机，qodercn + `dfmodel`，每次一条最小请求）
//
// | 把身份句放在哪 | 结果 |
// |---|---|
// | 请求体**顶层 `system`** 字段 | ✅ 200 / 906ms / 有正文 |
// | **`messages[]` 的 `role:'system'`** | **⛔ 60s 无响应（黑洞）** |
// | 两处都放 | ⛔ 超时 |
// | 两处都不放 | ✅ 200 / 494ms / 有正文 |
//
// ## 这就是「A 有效、B 无效」的全部原因
//
// - 全局配置 `includeHarnessIdentity: false`（A）**从源头不产生**那句 ⇒ 两条路都干净；
// - 第一版 B 只剥 `options.system`（→ 顶层 `system` 字段）⇒ **那条根本不是触发面**
//   ⇒ 等于没做。
//
// ## 修复验证（同一账号、同一模型）
//
// | 变体 | 结果 |
// |---|---|
// | `messages[]`-system **带**身份句 | ⛔ 超时 |
// | `messages[]`-system **剥离后** | ✅ 200 / 920ms / 有正文 |
//
// ⚠️ 与本仓 marvis 的取证**同源结论**：「上游的准入扫描**只看 `messages[]`
//   内的 system 块**」（见 `marvis-identity.ts` 的注释）。两家的扫描位置一致。

/** 一条消息的宽松形态（只取本模块需要的字段）。 */
interface LooseMessage {
  role?: unknown
  content?: unknown
}

/**
 * 剥掉**所有 `role:'system'` 消息**里的被拦身份串。
 *
 * @param messages 已序列化的消息数组（**不就地修改**）
 * @returns 新数组；没有任何 system 消息命中时**逐元素原样返回**（引用不变）
 *
 * ⚠️ 只动 `system` 角色：assistant / user 正文实测不触发（探针 ⑥⑦⑧ 全是 200），
 *   改它既换不来放行、又破坏历史回读证据。
 *
 * ⚠️ `content` 支持**字符串**与**多模态块数组**两种形态（带图消息是后者）。
 *   数组里只处理 `type === 'text'` 的块，其它块原样保留。
 */
export function stripQoderSystemIdentity<T extends LooseMessage>(messages: readonly T[]): readonly T[] {
  let changed = false
  const out = messages.map((message) => {
    if (message.role !== 'system') return message
    const content = message.content
    if (typeof content === 'string') {
      const next = stripQoderBlockedIdentity(content)
      if (next === content) return message
      changed = true
      return { ...message, content: next }
    }
    if (Array.isArray(content)) {
      let blockChanged = false
      const blocks = content.map((block) => {
        if (block === null || typeof block !== 'object') return block
        const record = block as { type?: unknown; text?: unknown }
        if (record.type !== 'text' || typeof record.text !== 'string') return block
        const next = stripQoderBlockedIdentity(record.text)
        if (next === record.text) return block
        blockChanged = true
        return { ...record, text: next }
      })
      if (!blockChanged) return message
      changed = true
      return { ...message, content: blocks }
    }
    return message
  })
  /** ⚠️ 无命中时返回**同一引用**：调用方（`serializeMessages` 之后）可据此跳过重建。 */
  return changed ? out : messages
}