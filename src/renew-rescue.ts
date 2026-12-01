/**
 * ★★★ **续期响应抢救**（2026-12-01）—— 通用工具，所有 provider 共用。
 *
 * ## 要解决的真实缺陷
 *
 * 多数 provider 的 `refresh_token` 是**一次性**的：上游只要返回 **HTTP 200**，
 * 旧 token 就被消耗、新 token 在响应体里。若代码因为「字段名变了 / 报文不是
 * JSON / 网络中断在读体时」而**丢掉响应体**，那么：
 *
 * ```
 * 旧 refresh_token 已作废  +  新 refresh_token 丢失  ⇒  账号永久报废
 * ```
 *
 * 这不是理论推演 —— 2026-12-01 qwenworkintl 上**一次杀死 5 个健康账号**。
 *
 * ## 本模块做什么
 *
 * 在「已经拿到 200、但无法解析出可用凭据」的那一刻，把响应体原文落盘：
 *
 * ```
 * ~/.dsh/jet-hub/renew-rescue/<provider>-<accountId>-<ts>.json
 * ```
 *
 * 之后可人工核对、捞回令牌、或用于诊断上游协议漂移。
 *
 * ## ⚠️ 三条硬约束
 *
 * 1. **含令牌** ⇒ 目录与凭据同级敏感：不进日志正文、不进备份、不进会话历史；
 *    日志只写**文件路径**与「含令牌，请勿外传」的提示。
 * 2. **不得成为单点故障** ⇒ 任何 IO 失败都静默吞掉（续期本身的结果更重要）。
 * 3. **只在 200 后失败时调用** ⇒ 401/403/5xx 不落盘（那些情况响应体不含
 *    可用令牌，落盘只会堆积敏感垃圾）。
 *
 * ## 为什么不复用 `qwenwork-auth.ts` 里的私有实现
 *
 * 那个是 `private` 方法、且绑定到 `QwenworkIntlAuth` 实例。抽到这里后
 * 所有 provider 共用**同一份**实现（本仓红线：同义实现不得分叉）。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 抢救文件的目录名（相对 `~/.dsh/jet-hub/`）。 */
const RESCUE_DIR = 'renew-rescue'

/** 同一账号最多保留几份抢救文件（防无限增长）。 */
const MAX_FILES_PER_ACCOUNT = 3

/** 落盘结果，供调用方决定是否在日志里提一句。 */
export interface RenewRescueResult {
  /** 是否成功落盘。 */
  readonly saved: boolean
  /** 落盘路径（`saved === false` 时为 `undefined`）。 */
  readonly path?: string
}

/**
 * ★★★ **是否允许写真实目录**（2026-12-01，测试污染事故后新增）。
 *
 * ## 事故
 *
 * 本模块第一版直接 `homedir()` 落盘。跑 `vitest` 时，
 * `qwenwork-renewal.spec.ts` / `cline-auth.spec.ts` 等用例会真的走到
 * 「200 但解析失败」分支 ⇒ **在用户的真实 `~/.dsh/jet-hub/renew-rescue/`
 * 里写进了 10 个测试替身文件**（accountId 是 `unknown` / `qwenworkintl-t1`）。
 *
 * 危害：① 污染用户目录；② 抢救文件**含令牌**，测试假数据混进去会干扰
 * 真正需要人工核对的现场；③ 每个跑测试的开发者都会留下垃圾。
 *
 * ## 修法
 *
 * 判据取 `NODE_ENV === 'test'` 与 `VITEST`（vitest 会自动设后者）。
 * 命中时**默认不落盘**，但允许调用方用 `home` 显式指定临时目录
 * （`renew-rescue.spec.ts` 就是这么测的）。
 *
 * ⚠️ 这条守卫**不得**放宽成「生产也跳过」—— 生产环境抢救是唯一救命通道。
 */
function isTestEnvironment(): boolean {
  return process.env.NODE_ENV === 'test'
    || process.env.VITEST !== undefined
    || process.env.VITEST_WORKER_ID !== undefined
}

/**
 * 把「200 但无法解析」的续期响应原文落盘。
 *
 * @param params.provider provider id（如 `'cline'`），用于文件名前缀。
 * @param params.accountId 账号 id；缺失时用 `'unknown'`（仍落盘，便于排查）。
 * @param params.rawText 响应体原文。
 * @param params.reason 为什么解析失败（写进 `.meta.json`，便于排查）。
 * @param params.home 覆盖 home 目录（**单测必须传**，否则测试环境下不落盘）。
 * @returns 落盘结果；**任何异常都被吞掉**并返回 `{ saved: false }`。
 */
export async function rescueRenewResponse(params: {
  provider: string
  accountId?: string
  rawText: string
  reason: string
  home?: string
}): Promise<RenewRescueResult> {
  /**
   * ⚠️ **测试环境且未显式给 `home` ⇒ 不落盘**（见 `isTestEnvironment`）。
   *   显式给了 `home`（临时目录）就照常写 —— 那是用例自己的沙箱。
   */
  if (params.home === undefined && isTestEnvironment()) return { saved: false }

  try {
    const dir = join(params.home ?? homedir(), '.dsh', 'jet-hub', RESCUE_DIR)
    await mkdir(dir, { recursive: true })

    /** 文件名只保留安全字符（provider/accountId 都来自代码常量，但仍防一手）。 */
    const safe = (s: string): string => s.replace(/[^A-Za-z0-9_-]/g, '_')
    const base = `${safe(params.provider)}-${safe(params.accountId ?? 'unknown')}-${Date.now()}`
    const file = join(dir, `${base}.json`)

    /**
     * ⚠️ 落盘内容是**原文**（可能是 JSON，也可能是 HTML），
     *   再加一层包装会破坏「原样可读」这个唯一价值。
     *   失败原因另存一个 `.meta.json`，避免污染原文。
     */
    await writeFile(file, params.rawText, 'utf8')
    await writeFile(
      join(dir, `${base}.meta.json`),
      JSON.stringify({ provider: params.provider, accountId: params.accountId ?? null, reason: params.reason, savedAt: new Date().toISOString() }, null, 2),
      'utf8',
    )

    await pruneOldFiles(dir, safe(params.provider), safe(params.accountId ?? 'unknown'))
    return { saved: true, path: file }
  } catch {
    /** ⚠️ 抢救是「尽力而为」，绝不能因为它失败而影响续期结论。 */
    return { saved: false }
  }
}

/**
 * 每个 (provider, accountId) 只保留最近 N 份，防目录无限增长。
 *
 * ⚠️ 失败静默：清理是维护性动作，不该抛错。
 */
async function pruneOldFiles(dir: string, provider: string, accountId: string): Promise<void> {
  try {
    const { readdir, unlink } = await import('node:fs/promises')
    const prefix = `${provider}-${accountId}-`
    const entries = (await readdir(dir))
      .filter((f) => f.startsWith(prefix) && f.endsWith('.json') && !f.endsWith('.meta.json'))
      .sort()
    /** 时间戳在文件名里 ⇒ 字典序即时间序。 */
    const stale = entries.slice(0, Math.max(0, entries.length - MAX_FILES_PER_ACCOUNT))
    for (const f of stale) {
      await unlink(join(dir, f)).catch(() => undefined)
      /** 连带删掉同名 meta。 */
      await unlink(join(dir, f.replace(/\.json$/, '.meta.json'))).catch(() => undefined)
    }
  } catch {
    /* 清理失败不影响主流程 */
  }
}
