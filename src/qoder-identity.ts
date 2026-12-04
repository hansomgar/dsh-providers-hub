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
 * ## 为什么是「删除」而不是「换成另一句」
 *
 * 报障者验证过的 workaround 是 `includeHarnessIdentity: false` ——
 * 那是**不注入该 section**，语义上等价于**整句不存在**。
 *
 * ⚠️ 本仓 `marvis-identity.ts` 那套是「换成实测放行的另一句」，因为 Marvis
 * 是把请求**拦成 403**、换措辞能过。**Qoder 这边不照抄**：它的判据是
 * 「这段文本像不像别的 harness 的自述」，换任何一句「You are …」都仍在
 * 同一个判定面上 ⇒ **删掉**才是不触发路由的形态，且与已验证的 workaround 同义。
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