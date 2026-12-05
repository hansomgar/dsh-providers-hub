/**
 * ★★★ **续期审计日志**（2026-12-05）。
 *
 * ## 为什么需要
 *
 * 2026-12-05 那次「buddy 账号集体掉线」排查时，**查不到任何本地的续期记录**：
 *
 * - 账号池的 `state.json` 只有 `createdAt` / `expiresAt`，没有「上次续期时刻」；
 * - 余额缓存只记「读取时刻」，与续期无关；
 * - 日志里没有任何 `refresh` 的痕迹。
 *
 * ⇒ 只能靠 `balance-readings.json` 的「最后成功读数时间」侧面推断，
 *   无法回答「它最后一次续期成功是什么时候」「那次是哪条路径触发的」
 *   「HTTP 状态是什么」「耗时多少」。
 *
 * `workbuddy-shift` v0.8.2 加 `refresh-audit.jsonl` 的理由与我们**逐字相同**
 * （其发布说明：「空候选也写 —— 上一版正是『静默返回』导致这次排查失明」）。
 *
 * ## 记录什么
 *
 * 每行一条 JSON（JSONL，便于 `jq` / grep / 流式写）：
 *
 * ```json
 * {"at":1796448751900,"provider":"buddy","account":"buddy-53b8288f",
 *  "trigger":"scheduler","outcome":"ok","status":200,"elapsedMs":278,"jti":"91ff961e"}
 * ```
 *
 * ⚠️ **绝不写任何令牌明文、邮箱、昵称**（与 `workbuddy-shift` 同一条纪律）。
 *    `jti` 只取 `refresh_token` 的 JWT `jti` **前 8 位**，用于配对「哪一代」，
 *    不可逆、也不能用来伪造。
 *
 * ## 环形上限
 *
 * 文件超过 {@link REFRESH_AUDIT_MAX_BYTES} 时**整体重写**为最近
 * {@link REFRESH_AUDIT_KEEP_LINES} 行（不建多份轮转文件：排查时只看一份最简单）。
 *
 * ## ⚠️ 写入失败**绝不**影响续期
 *
 * 每次写入都包 `try/catch` 并静默 —— 审计是**诊断设施**，不是功能路径。
 * 磁盘满 / 权限不足时宁可没有审计，也不能让续期失败。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 审计文件名（落在 `<DSH_HOME>/jet-hub/` 下）。 */
export const REFRESH_AUDIT_FILE = 'refresh-audit.jsonl'

/** 超过这个大小就环形裁剪（512 KB ≈ 3000+ 行，足够回溯数周）。 */
export const REFRESH_AUDIT_MAX_BYTES = 512 * 1024

/** 裁剪后保留的行数。 */
export const REFRESH_AUDIT_KEEP_LINES = 2000

/** 触发来源。 */
export type RefreshTrigger =
  /** 定时保活（`RefreshScheduler`，含闲置续期与到期临近两支）。 */
  | 'scheduler'
  /** 发消息途中撞 401/403 触发的刷新。 */
  | 'auth-401'
  /** 用户手动点「刷新/重测」。 */
  | 'manual'
  /** 其它（登录后首次武装等）。 */
  | 'other'

/** 结果分类。 */
export type RefreshOutcome =
  /** 成功换到新 token。 */
  | 'ok'
  /** 凭据真失效（`12153` / `RefreshTokenExpiredError`）⇒ 需重新登录。 */
  | 'revoked'
  /** 传输层/网关临时失败 ⇒ 可重试。 */
  | 'transient'
  /** 其它失败。 */
  | 'failed'

/** 一条审计记录。 */
export interface RefreshAuditRecord {
  /** 写入时刻（epoch 毫秒）。 */
  at: number
  /** provider id（`buddy` / `workbuddy` / …）。 */
  provider: string
  /** 账号 id（**内部 id**，不含手机号/邮箱）。 */
  account: string
  /** 触发来源。 */
  trigger: RefreshTrigger
  /** 结果。 */
  outcome: RefreshOutcome
  /** HTTP 状态码（拿不到就不写）。 */
  status?: number
  /** 耗时（毫秒）。 */
  elapsedMs?: number
  /** refresh_token 的 `jti` 前 8 位（不可逆，仅用于配对代次）。 */
  jti?: string
  /** 失败原因（**已脱敏的短句**，不含令牌）。 */
  reason?: string
}

/** 解析 `<DSH_HOME>` 目录（与 `balance-disk-cache.ts` 同一条判据）。 */
function dshHome(): string {
  return process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
}

/** 审计文件的绝对路径。 */
export function refreshAuditPath(): string {
  return join(dshHome(), 'jet-hub', REFRESH_AUDIT_FILE)
}

/**
 * 从 JWT 取 `jti` 前 8 位（不可逆标识）。
 *
 * ⚠️ 任何异常都返回 `undefined`（审计不该因解析失败而丢整条记录）。
 */
export function auditJtiOf(token: string | undefined): string | undefined {
  if (typeof token !== 'string' || token.length === 0) return undefined
  const parts = token.split('.')
  if (parts.length < 2) return undefined
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { jti?: unknown }
    return typeof payload.jti === 'string' && payload.jti.length >= 8
      ? payload.jti.slice(0, 8)
      : undefined
  } catch {
    return undefined
  }
}

/**
 * 把失败原因压成**不含敏感信息**的短句。
 *
 * ⚠️ 只保留 `code=…` 与常见的状态词；**任何看起来像令牌的长串都截断**。
 */
export function sanitizeAuditReason(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim()
  /**
   * ⚠️ 三重保险：JWT 形态（`xxx.yyy.zzz`）、`Bearer …`、超长 base64 串。
   *
   * ⚠️ **JWT 那条必须先跑**：它由三段 `[A-Za-z0-9_-]` 组成，而第三段
   *    「超长串」规则要求 ≥60 连续字符 —— 真实 JWT 的签名段通常远超 60，
   *   若先跑长串规则会把签名段单独替换掉、留下 `header.payload.<long>`，
   *   仍是令牌残片。先整体命中 JWT 才能干净替换。
   *
   * ⚠️ **不能只依赖 `eyJ` 前缀**：JWT header 的 base64url 通常以 `eyJ` 开头
   *   （`{"` 的编码），但 payload 段不一定。故这里改用**三段结构 + 每段 ≥8**
   *   的结构判据，比前缀更稳。
   */
  const stripped = text
    .replace(/[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '<token>')
    .replace(/Bearer\s+\S+/gi, 'Bearer <token>')
    .replace(/[A-Za-z0-9_-]{60,}/g, '<long>')
  return stripped.length > 200 ? stripped.slice(0, 200) + '…' : stripped
}

/**
 * 追加一条审计记录。
 *
 * ⚠️ **永不抛错**：所有异常都吞掉（审计是诊断设施，不能影响续期）。
 */
export function appendRefreshAudit(record: RefreshAuditRecord): void {
  try {
    const path = refreshAuditPath()
    mkdirSync(join(dshHome(), 'jet-hub'), { recursive: true })
    /** 环形裁剪：超过上限就重写成最近 N 行。 */
    if (existsSync(path) && statSync(path).size > REFRESH_AUDIT_MAX_BYTES) {
      try {
        const lines = readFileSync(path, 'utf8').split('\n').filter((line) => line.trim().length > 0)
        const kept = lines.slice(-REFRESH_AUDIT_KEEP_LINES)
        writeFileSync(path, kept.join('\n') + '\n', 'utf8')
      } catch {
        /* 裁剪失败不影响本次追加 */
      }
    }
    appendFileSync(path, JSON.stringify(record) + '\n', 'utf8')
  } catch {
    /* 磁盘满 / 权限不足 ⇒ 宁可没有审计，也不能让续期失败 */
  }
}

/**
 * 由一次刷新尝试的**结果**构造并写入审计。
 *
 * 供各处调用点复用，避免每处各拼一份字段（那必然漂移）。
 */
export function logRefreshAttempt(input: {
  provider: string
  account: string
  trigger: RefreshTrigger
  outcome: RefreshOutcome
  status?: number
  elapsedMs?: number
  /** 刷新**前**的 refresh_token（用于取 jti）。 */
  refreshToken?: string
  reason?: string
}): void {
  appendRefreshAudit({
    at: Date.now(),
    provider: input.provider,
    account: input.account,
    trigger: input.trigger,
    outcome: input.outcome,
    ...input.status === undefined ? {} : { status: input.status },
    ...input.elapsedMs === undefined ? {} : { elapsedMs: input.elapsedMs },
    ...(() => {
      const jti = auditJtiOf(input.refreshToken)
      return jti === undefined ? {} : { jti }
    })(),
    ...input.reason === undefined ? {} : { reason: sanitizeAuditReason(input.reason) },
  })
}
