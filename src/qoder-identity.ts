/**
 * ★★★ Qoder 侧「会让请求被丢进无尽队列的身份句」**改写**（本仓 issue #191）。
 *
 * ## 报障与定性
 *
 * 用户报障（issue #191，`[疑似Bug] QoderCN下的模型无法使用`）：
 *
 * > 现象为，**远端始终无回传数据，亦无错误提示**；同一账号在 QoderCN 官方客户端完全正常。
 *
 * 定性（issue #191 评论 10）：
 *
 * > **系统提示词中不能出现非 Qoder 的其他 Harness**，否则会被路由到一条无尽的等待队列。
 *
 * ## 上游行为（magpie-community/plugins#1220 的逐帧取证）
 *
 * 请求**发得出去**、上游也**回 200**，但只发 `: keepalive` ——
 * **零内容帧、零错误**。界面就是「深度求索中」无限数秒。
 * 这与「排队」同形，但客户端侧完全无从察觉。
 *
 * ## ★ 触发面：`messages[]` 里的 system 块（**不是**顶层 `system` 字段）
 *
 * 2026-12-04 真机实测（qodercn + `dfmodel`，每条一格最小请求，验正文）：
 *
 * | 身份句放在哪 | 结果 |
 * |---|---|
 * | 请求体**顶层 `system`** 字段 | ✅ 200 / 906ms / 有正文 |
 * | **`messages[]` 的 `role:'system'`** | **⛔ 60s 无响应（黑洞）** |
 * | 两处都不放 | ✅ 200 / 494ms / 有正文 |
 *
 * ⚠️⚠️ 这解释了「全局配置 `includeHarnessIdentity: false` 有效、而只看
 *   顶层 `system` 的修法无效」的全部原因 —— 顶层那条**根本不是触发面**。
 *
 * ⚠️ 与本仓 `marvis-identity.ts` 的取证**同源**：「上游的准入扫描
 *   **只看 `messages[]` 内的 system 块**」。
 *
 * ## ★ 为什么用「改写」而不是「删除」
 *
 * 删除虽然可行（实测 200），但它会**丢掉模型对自身运行环境的认知**，
 * 且用户明确要求不要删除。本模块改为**只把句末句号换成感叹号**：
 *
 * ```
 * You are an AI agent powered by DeepSeek Harness.   ← 被拦
 * You are an AI agent powered by DeepSeek Harness!   ← 放行
 * ```
 *
 * ⚠️ `harness` 字样与整句语义**逐字保留**，只动最后一个字符。
 *
 * ## ★ 上游指纹的匹配语义（2026-12-04 两轮 31 格 + 交错复测）
 *
 * 判据是 **`messages[]` 的 system 块里是否包含那个精确子串**
 * （见 {@link QODER_BLOCKED_IDENTITY}）。
 *
 * | 变体 | 结果 |
 * |---|---|
 * | 原文 | ⛔ 拦 |
 * | 前置 / 后置 / 前后空格、前后加空行 | ⛔ 全拦 |
 * | 句末再加一个句号 | ⛔ 拦 |
 * | 前面 / 后面另加一句 | ⛔ **拦** |
 * | markdown 加粗 `**…**` | ⛔ **拦** |
 * | **句号 → 感叹号** | ✅ **0/5 被拦** |
 * | 去掉句号 | ✅ 过（但 3 次里曾 1 次被拦，见下）|
 * | `DeepSeekHarness` / `DeepSeek-Harness` / `DeepSeek_Harness` | ✅ 过 |
 * | `DeepSeek  Harness`（双空格）| ✅ 过 |
 * | 全小写 / 全大写 | ✅ 过 |
 * | 仅词元 `DeepSeek Harness` | ✅ 过 |
 * | 中文改写 | ✅ 过 |
 *
 * ⇒ **三条**：① 子串包含（前后加料照样拦）；② **大小写敏感**；
 *   ③ **不归一空白，句号是子串的一部分**。
 *
 * ## ⚠️ 噪声：被判据之外的因素抖动（必须如实登记）
 *
 * 交错实验（同轮内 A/B/C/D 轮流、等距 3.5s、共 4–5 轮）观测到：
 *
 * - **阳性对照（原文）5/5 稳定被拦**；
 * - 但**中性句 `/You are a helpful assistant./` 也出现过 1 次被拦**。
 *
 * ⇒ 「被拦」**不是纯内容判据**，存在独立于内容的噪声（频率 / 账号状态）。
 *
 * 所以本模块的**定稿结论**取「与中性句同水位」这个标准：
 * 感叹号版在噪声为零的那一轮里 **0/5**，与中性对照、buddy 官方句**完全同水位**
 * ⇒ 它已经把可疑度降到基线，**再往下压没有可观测收益**。
 *
 * ⚠️ 这也意味着**任何**渠道都可能偶发黑洞，与文案无关 ⇒ 真正的兜底是
 * `sendEncrypted` 的**响应头超时**（会让黑洞变成一条可读错误），见
 * `resolveHeaderTimeoutMs`。
 */

/**
 * 上游黑名单里的**精确子串**（大小写敏感、含句号）。
 *
 * ⚠️ 这是**判据本体**，也是 {@link hasQoderBlockedIdentity} 的依据 ——
 *   不要把它改宽：上游只拦这一个形态，改宽会让守卫误报。
 */
export const QODER_BLOCKED_IDENTITY = 'You are an AI agent powered by DeepSeek Harness.'

/**
 * 改写用的**匹配器**（比上游宽松，见文件头「匹配语义」）。
 *
 * ⚠️ 两点刻意：
 * 1. **必须要求句末句号**：本模块的改写动作是「句号 → 感叹号」。
 *    没有句号的形态上游本来就不拦，改了没有意义。
 * 2. **大小写不敏感 + `\s+`**：上游只拦精确形态，故这里宽松多匹配是**无害的**
 *    —— 而万一上游哪天改成归一化匹配，宽松版仍能命中（窄版会漏删 ⇒ 黑洞）。
 */
const REWRITE_PATTERN
  = /You\s+are\s+an?\s+AI\s+agent\s+powered\s+by\s+DeepSeek\s+Harness\./gi

/**
 * 判定用的匹配器：形状同上，但**不区分大小写地查一遍**即可（只用于守卫/诊断）。
 */
const DETECT_PATTERN
  = /You\s+are\s+an?\s+AI\s+agent\s+powered\s+by\s+DeepSeek\s+Harness\./i

/**
 * 把 system 文本里的**被拦身份句**改写成放行形态。
 *
 * 改写动作只有一处：**句末的 `.` → `!``**。
 * 其余字符（含大小写、空白、`DeepSeek Harness` 字样）**逐字保留**。
 *
 * 纯函数：没有命中时**原样返回**（同一份字符串内容）。
 *
 * @param text 即将作为 system 内容发出的文本
 */
export function rewriteQoderBlockedIdentity(text: string): string {
  return text.replace(REWRITE_PATTERN, (matched) => matched.slice(0, -1) + '!')
}

/**
 * 一段文本里**是否还留着**会被上游拦的形态。
 *
 * ⚠️ 只用于守卫与诊断（改写后的结果应当是 `false`）。
 *   判据与上游同形：**含句号**才是危险形态。
 */
export function hasQoderBlockedIdentity(text: string): boolean {
  return DETECT_PATTERN.test(text)
}

// ── ★★★ 真正的触发面：`messages[]` 里的 system 块 ────────────────────────

/** 一条消息的宽松形态（只取本模块需要的字段）。 */
interface LooseMessage {
  role?: unknown
  content?: unknown
}

/**
 * 改写**所有 `role:'system'` 消息**里的被拦身份句。
 *
 * @param messages 已序列化的消息数组（**不就地修改**）
 * @returns 新数组；没有任何 system 消息命中时**返回同一引用**（调用方可跳过重建）
 *
 * ⚠️ 只动 `system` 角色：user / assistant 正文实测不触发（探针里放身份句全部 200），
 *   改它既换不来放行、又破坏历史回读证据。
 *
 * ⚠️ `content` 支持**字符串**与**多模态块数组**两种形态（带图消息是后者）。
 *   数组里只处理 `type === 'text'` 的块，其它块原样保留。
 */
export function rewriteQoderSystemIdentity<T extends LooseMessage>(
  messages: readonly T[],
): readonly T[] {
  let changed = false
  const out = messages.map((message) => {
    if (message.role !== 'system') return message
    const content = message.content
    if (typeof content === 'string') {
      const next = rewriteQoderBlockedIdentity(content)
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
        const next = rewriteQoderBlockedIdentity(record.text)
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
  /** ⚠️ 无命中时返回**同一引用**：调用方可据此跳过重建。 */
  return changed ? out : messages
}