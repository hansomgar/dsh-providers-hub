/**
 * Loomy 微信扫码登录流程（本地服务器承载弹窗页）。
 *
 * ## 为什么需要本地服务器
 *
 * 官方客户端用 Electron `BrowserWindow` 的 `will-redirect` 截获微信 code，
 * 而那个回调页（`loomy.xunfei.cn/oauth/wechat/callback`）实测 **404**。
 * 本插件没有 `will-redirect`，故**不用回调页收 code** —— 改为：
 *
 * ```
 * 本地服务器（127.0.0.1:随机端口）
 *   GET /wechat/qr       → 弹窗页：内联二维码（data URL）+ 前端轮询 + 绑定手机号表单
 *   GET /wechat/poll     → 前端轮询：长轮询微信，返回状态（待扫码/已扫码/已确认）
 *   POST /wechat/complete→ 提交微信 code（或手机号+验证码）完成登录
 * ```
 *
 * 微信 `code` 由**长轮询**（`loomy-wechat.ts`）直接拿到，完全绕开那个 404 回调页。
 *
 * ## 与其余 provider 的契约一致性
 *
 * 对外仍返回 `loginUrl`（指向本地 `/wechat/qr`），前端照常 `window.open` ——
 * 与 codearts / lobsterai / qoder / trae / cline 的「两步式」体验完全一致。
 *
 * ## ⚠️ redirect_uri 必须是官方地址
 *
 * 微信校验域名白名单（实测换本地地址会得到「redirect_uri 参数错误」），
 * 故 `buildLoomyWechatAuthUrl` 里写死官方地址 —— 它只用于**取 uuid**，
 * 不参与回调（我们从长轮询拿 code）。
 */

import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import type { LoomyProduct } from './loomy-product.js'
import {
  LOOMY_WECHAT_POLL_STATUS,
  fetchLoomyWechatQrImage,
  fetchLoomyWechatUuid,
  pollLoomyWechatOnce,
} from './loomy-wechat.js'
import {
  bindLoomyCheckCode,
  bindLoomySendMsg,
  bindLoomySkip,
  bindLoomyThirdAccount,
  fetchLoomyUserInfo,
  loginLoomyBySmsCode,
  sendLoomySmsCode,
  type LoomyLoginResult,
} from './loomy-oauth.js'

/**
 * 按平台决定「用哪个命令打开 URL」。
 *
 * ⚠️ **本模块不使用它，也不应该使用** —— Loomy 走**两步式**：返回
 * `loginUrl` 由**前端** `window.open` 打开（与 codearts / lobsterai /
 * qoder / trae / cline 一致）。宿主侧主动开浏览器会**破坏两步式的意义**
 * （`window.open` 只在用户手势窗口内有效，等流程跑完再开必被拦截）。
 *
 * 保留这个纯函数是为了让「平台分派」有**可离线单测**的落点 ——
 * 早期这里有个会真的 spawn 浏览器的 `defaultOpenBrowser`，单测一调它
 * 就弹出 `http://127.0.0.1:1/never`（真实缺陷，用户报障）。
 * 现在只测这个纯函数，**永不 spawn**。
 */
export function resolveOpenCommand(
  platform: string,
): { command: string; args: string[] } {
  if (platform === 'win32') return { command: 'cmd', args: ['/c', 'start', ''] }
  if (platform === 'darwin') return { command: 'open', args: [] }
  return { command: 'xdg-open', args: [] }
}

/** 整个扫码 + 绑定的超时（毫秒）。 */
export const LOOMY_WECHAT_LOGIN_TIMEOUT_MS = 5 * 60 * 1000

/** 本地弹窗页的路径。 */
export const LOOMY_WECHAT_QR_PATH = '/wechat/qr'
/** 前端轮询端点。 */
export const LOOMY_WECHAT_POLL_PATH = '/wechat/poll'
/** 提交端点（微信 code 或手机号验证码）。 */
export const LOOMY_WECHAT_COMPLETE_PATH = '/wechat/complete'

/**
 * ★★★ **短信登录路径**（2026-12-04 新增，用户要求）。
 *
 * ## 为什么要加这条
 *
 * 用户原话：
 * > 「这个供应商支持哪些方式登录，现在本插件只有微信扫码，这不行」
 *
 * 实测上游支持**三种**（GitHub 逆向项目 `Practice019/magpie-loomy` 的
 * `docs/CLIENT-PROTOCOL.md` 逐个端点取证）：
 *
 * | 方式 | 端点 |
 * |---|---|
 * | 手机短信 | `/login/phone/sendMsgCode` + `/login/phone/checkCode` |
 * | 账号密码 | `/login/account/getPuKey` + `/login/account/byPwd` |
 * | 微信扫码 | `/login/thirdAccount/bind/*` |
 *
 * 本模块先补**短信**（密码登录需要 RSA 加密链路，另行实现）。
 *
 * ## ⚠️ 为什么复用同一个本地服务器而不是单开一个
 *
 * 载体页已经有「绑手机号」表单，短信登录**复用它的两个输入框语义**。
 * 单开一个服务器要多一套端口/生命周期/超时管理，而两者本就互斥
 * （一次登录只会走一条路）。
 *
 * ## ⚠️ 与「绑定手机号」的区别
 *
 * - **绑定**（微信路径）：先扫码拿 `rcode`，再用手机号验证码**绑定到该微信身份**；
 * - **短信登录**（本路径）：**没有** `rcode`，直接用手机号验证码换 session。
 *
 * 两者调用不同的上游端点（`/login/thirdAccount/bind/*` vs `/login/phone/*`），
 * 不能合并 —— 合并会让「扫码后绑手机」走到不需要 rcode 的分支而失败。
 */
export const LOOMY_SMS_PATH = '/sms'
/** 短信登录的发送验证码端点。 */
export const LOOMY_SMS_SEND_PATH = '/sms/send'
/** 短信登录的提交验证码端点。 */
export const LOOMY_SMS_LOGIN_PATH = '/sms/login'
/**
 * 账号密码登录端点（**占位，2026-12-04**）。
 *
 * 用户要求「账号密码登录先留空，完善微信和短信先」。
 *
 * 上游确实有这条链（GitHub `Practice019/magpie-loomy` 的
 * `docs/CLIENT-PROTOCOL.md` 逐端点取证）：
 * ```
 * POST /login/account/getPuKey  → {}   → RSA 公钥
 * POST /login/account/byPwd     → {loginid, password(密文), rcode, type, expire:14d}
 * ```
 * ⚠️ 密码要先用 `getPuKey` 拿到的**公钥加密**，而填充方式（PKCS#1 v1.5 / OAEP）
 *   与 `rcode` 的来源都**尚未取证** —— 照猜会得到一个恒失败的登录按钮。
 *   故本版路由**明确返回「暂不支持」**，而不是静默转圈。
 */
export const LOOMY_PASSWORD_LOGIN_PATH = '/pwd/login'

/** 微信登录流程的选项。 */
export interface LoomyWechatLoginOptions {
  product: LoomyProduct
  /** 注入的 fetch（测试用）。 */
  fetcher?: typeof fetch
  /** 超时（毫秒）。 */
  timeoutMs?: number
}

/** `startLoomyWechatLoginFlow` 的返回值（与其余 provider 的 `StartedXxxLoginFlow` 同形）。 */
export interface StartedLoomyWechatLoginFlow {
  /** 弹窗地址（本地服务器）。 */
  loginUrl: string
  /** 登录结果（凭据 + 手机号）。 */
  result: Promise<LoomyLoginResult & { phone: string; nickname?: string }>
  /** 主动关闭本地服务器。 */
  close: () => Promise<void>
}

/** 服务器内部状态。 */
interface FlowState {
  uuid: string
  /** 最近一次长轮询的 errcode（作为下次的 `last` 参数）。 */
  lastErrcode: string
  /** 微信确认后拿到的 code（一次性）。 */
  wechatCode: string
  /** bindAuth 返回的上下文（拿 code 后填充）。 */
  rcode: string
  /** `bindAuthThirdAccount` 的 bind 值。 */
  bind: 0 | 1
  /** 微信昵称（展示用）。 */
  nickname: string
  /** 绑手机号流程里 `bindSendMsg` 返回的 msgid。 */
  bindMsgid: string
  /**
   * ★ **短信直接登录**的目标手机号（`LOOMY_SMS_SEND_PATH` 填充）。
   *
   * ⚠️ 与 `bindMsgid` 是**两条独立的腿**：
   * - `bindMsgid` 属于「扫码后绑手机」（上游 `/login/thirdAccount/bind/sendMsg`）；
   * - 本字段属于「短信直接登录」（上游 `/login/phone/sendMsgCode`）。
   * 混用会让「没扫码的人」调到需要 `rcode` 的接口而必然失败。
   */
  smsPhone: string
  /** ★ 短信直接登录的 msgid（`/login/phone/sendMsgCode` 的返回值）。 */
  smsMsgid: string
}

/**
 * 启动微信扫码登录流程。
 *
 * 立即返回 `loginUrl`（本地弹窗页）与 `result` promise，**不阻塞** ——
 * 与其余 provider 的「两步式」约束一致（`window.open` 只在用户手势窗口内有效）。
 */
export async function startLoomyWechatLoginFlow(
  options: LoomyWechatLoginOptions,
): Promise<StartedLoomyWechatLoginFlow> {
  const fetcher = options.fetcher ?? fetch
  const product = options.product
  const state: FlowState = {
    uuid: '',
    lastErrcode: '',
    wechatCode: '',
    rcode: '',
    bind: 0,
    nickname: '',
    bindMsgid: '',
    smsPhone: '',
    smsMsgid: '',
  }

  let resolveResult!: (value: LoomyLoginResult & { phone: string; nickname?: string }) => void
  let rejectResult!: (reason: unknown) => void
  const result = new Promise<LoomyLoginResult & { phone: string; nickname?: string }>((resolve, reject) => {
    resolveResult = resolve
    rejectResult = reject
  })
  // 先挂空处理器：这个 promise 可能在被消费前就 reject（用户极快完成或立刻失败），
  // 那一段窗口里 Node 会报 unhandled rejection（与 lobsterai-oauth 同因）。
  result.catch(() => {})

  let settled = false
  const settleOk = (value: LoomyLoginResult & { phone: string; nickname?: string }): void => {
    if (settled) return
    settled = true
    resolveResult(value)
  }
  const settleErr = (error: unknown): void => {
    if (settled) return
    settled = true
    rejectResult(error)
  }

  /**
   * ★ **懒取微信 uuid**（2026-12-04 改，短信登录上线后必须如此）。
   *
   * ## 改前为什么是「启动时立刻取」
   *
   * 只有微信一条腿时，`loginUrl` 指向的页面第一件事就是渲染二维码 ——
   * 早取晚取都要取，早取还能把「取码失败」提前暴露给调用方。
   *
   * ## 为什么现在必须改成懒取
   *
   * 页面现在有**三个 Tab**，其中「短信登录」和「账号密码」**完全不需要 uuid**。
   * 而 `fetchLoomyWechatUuid` 是**真实网络请求**（打讯飞接口），它会：
   *
   * - **失败时让整个流程起不来**（本函数在 `startLoomyWechatLoginFlow` 里 `await`）
   *   ⇒ 微信接口一抖，**短信登录也跟着用不了** —— 这正是「绑在一起」的缺陷；
   * - 成功时也白花一次往返（短信用户根本用不上）。
   *
   * ⇒ 改为在 `/wechat/qr` 与 `/wechat/poll` 真正需要时才取（`ensureUuid`）。
   *   ⚠️ 失败**不再阻断**载体页：页面照常打开，二维码区显示「获取失败」，
   *   短信 Tab 仍然可用。
   */
  let uuidError = ''
  const ensureUuid = async (): Promise<boolean> => {
    if (state.uuid.length > 0) return true
    if (uuidError.length > 0) return false
    try {
      state.uuid = await fetchLoomyWechatUuid(randomUUID(), fetcher)
      return true
    } catch (error) {
      uuidError = error instanceof Error ? error.message : String(error)
      return false
    }
  }

  const server = createServer((request, response) => {
    void handleRequest(request, response, {
      state, product, fetcher, settleOk, settleErr, ensureUuid,
    }).catch((error: unknown) => {
      try {
        response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
          .end(`内部错误：${error instanceof Error ? error.message : String(error)}`)
      } catch {
        // 响应可能已发出，忽略
      }
    })
  })

  const port = await listenOnRandomPort(server)
  const loginUrl = `http://127.0.0.1:${port}${LOOMY_WECHAT_QR_PATH}`

  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  const timeoutMs = options.timeoutMs ?? LOOMY_WECHAT_LOGIN_TIMEOUT_MS
  const timer = setTimeout(() => {
    settleErr(new Error(`Loomy 微信登录超时（${Math.round(timeoutMs / 1000)} 秒内未完成）`))
  }, timeoutMs)
  timer.unref?.()

  // 结果落定即关服务器（含超时与失败路径）。
  result.catch(() => {}).finally(() => {
    clearTimeout(timer)
    void close()
  })

  return { loginUrl, result, close }
}

/** 一次请求的依赖集合。 */
interface HandleDeps {
  state: FlowState
  product: LoomyProduct
  fetcher: typeof fetch
  settleOk: (value: LoomyLoginResult & { phone: string; nickname?: string }) => void
  settleErr: (error: unknown) => void
  /**
   * ★ **懒取微信 uuid**（2026-12-04）。
   *
   * ⚠️ 返回 `false` = 取码失败（`state.uuid` 仍为空）。**不得**把它当成致命错误：
   *   载体页此时仍要能正常打开，短信 Tab 必须可用（见 `startLoomy...` 里的说明）。
   */
  ensureUuid: () => Promise<boolean>
}

/** 处理一次本地请求。 */
async function handleRequest(
  request: import('node:http').IncomingMessage,
  response: import('node:http').ServerResponse,
  deps: HandleDeps,
): Promise<void> {
  const url = new URL(request.url ?? '/', `http://127.0.0.1:${request.socket.localPort ?? 0}`)
  const { state } = deps

  if (url.pathname === LOOMY_WECHAT_QR_PATH) {
    /**
     * ★ **页面永远先渲染出来**（短信 Tab 必须可用）。
     *
     * ⚠️ 取 uuid / 取二维码图**任一失败都不返回错误页** —— 那会让整页打不开、
     *   连带把「短信登录」这条完全独立的路径也弄没。失败只体现为
     *   `qrError`（页面把二维码区换成一行可读原因）。
     */
    let qrDataUrl = ''
    let qrError = ''
    if (await deps.ensureUuid()) {
      try {
        qrDataUrl = await fetchLoomyWechatQrImage(state.uuid, deps.fetcher)
      } catch (error) {
        qrError = error instanceof Error ? error.message : String(error)
      }
    } else {
      qrError = '获取微信二维码失败，请改用「短信登录」'
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(renderQrPage(qrDataUrl, qrError))
    return
  }

  if (url.pathname === LOOMY_WECHAT_POLL_PATH) {
    // 前端轮询：转发一次微信长轮询，把状态回给页面。
    if (state.wechatCode.length > 0) {
      writeJson(response, { status: LOOMY_WECHAT_POLL_STATUS.confirmed })
      return
    }
    /**
     * ⚠️ 轮询时若二维码还没取到（页面初次加载失败 / 用户刚切回微信 Tab），
     *   **不要**回 `error` 终止轮询 —— 那会让「先看短信、再回来扫码」的用户
     *   永远停在失败态。回 `pending` 让页面继续轮询，下一次 `ensureUuid` 可能就成功。
     */
    if (!await deps.ensureUuid()) {
      writeJson(response, { status: 'pending' })
      return
    }
    const polled = await pollLoomyWechatOnce(state.uuid, state.lastErrcode, deps.fetcher)
    if (polled.errcode.length > 0) state.lastErrcode = polled.errcode

    if (polled.status === LOOMY_WECHAT_POLL_STATUS.confirmed && polled.code.length > 0) {
      state.wechatCode = polled.code
      // 拿到 code 后立刻换 rcode（一次网络往返），把 bind 结果一并回给页面，
      // 页面据此决定「直接成功」还是「显示绑定手机号表单」。
      try {
        const auth = await bindLoomyThirdAccount(polled.code, deps.product, deps.fetcher)
        state.rcode = auth.rcode
        state.bind = auth.bind
        state.nickname = auth.nickname ?? ''
        if (auth.bind === 1) {
          // 已绑手机号：直接 skip 换 session，整个流程结束。
          const login = await bindLoomySkip(auth.rcode, deps.product, deps.fetcher)
          deps.settleOk({ ...login, phone: '', ...state.nickname.length > 0 ? { nickname: state.nickname } : {} })
          writeJson(response, { status: 'done', message: '登录成功，可以关闭此窗口了' })
          return
        }
        writeJson(response, { status: 'need_phone' })
        return
      } catch (error) {
        deps.settleErr(error)
        writeJson(response, { status: 'error', message: error instanceof Error ? error.message : String(error) })
        return
      }
    }
    writeJson(response, { status: polled.status })
    return
  }

  /**
   * ★ **短信发码**（2026-12-04，三合一 Tab 的第二条腿）。
   *
   * ⚠️ 与 `/wechat/complete` 的 `send_sms` **不是同一件事**：
   * - 那条是「扫码后绑定手机号」（要先有 `rcode`，走 `/login/thirdAccount/bind/sendMsg`）；
   * - 本路由是「短信直接登录」（**没有** rcode，走 `/login/phone/sendMsgCode`）。
   *
   * 两者端点不同、前置条件不同，不能合并 —— 合并会让没扫码的人调到需要 rcode 的接口。
   */
  if (url.pathname === LOOMY_SMS_SEND_PATH && request.method === 'POST') {
    const body = await readJsonBody(request)
    const phone = String(body.phone ?? '').trim()
    try {
      if (!/^1[3-9]\d{9}$/u.test(phone)) throw new Error('请输入 11 位有效手机号')
      state.smsPhone = phone
      state.smsMsgid = await sendLoomySmsCode(phone, deps.product, deps.fetcher)
      writeJson(response, { ok: true })
    } catch (error) {
      // ⚠️ 发码失败**不终止**整个流程（可能是手机号格式错或频控），
      //   让用户就地改正后重试 —— 与扫码路径的失败语义刻意不同。
      writeJson(response, { ok: false, message: error instanceof Error ? error.message : String(error) })
    }
    return
  }

  /**
   * ★ **短信登录提交**（走 `/login/phone/checkCode`）。
   *
   * ⚠️ 成功后 `settleOk` 结束整个流程 —— 与扫码路径共用同一个 `result` Promise，
   *   所以 `startLoomy...LoginFlow` 的调用方**不需要知道**用户走的是哪条腿。
   */
  if (url.pathname === LOOMY_SMS_LOGIN_PATH && request.method === 'POST') {
    const body = await readJsonBody(request)
    const code = String(body.code ?? '').trim()
    try {
      if (state.smsPhone.length === 0) throw new Error('请先获取验证码')
      if (state.smsMsgid.length === 0) throw new Error('请先获取验证码')
      if (code.length === 0) throw new Error('请输入短信验证码')
      const login = await loginLoomyBySmsCode(state.smsPhone, code, state.smsMsgid, deps.product, deps.fetcher)
      /**
       * ★★★ **补查昵称**（2026-12-04，用户报障「短信登录后只有 Loomy 7896」）。
       *
       * ## 为什么必须单独查一次
       *
       * `loginLoomyBySmsCode` 的响应**只有 `{session, userid}`** —— 上游
       * `/login/phone/checkCode` 根本不回昵称。而官方桌面端显示的是「枫电7896」。
       *
       * ## ⚠️ 尽力而为，失败绝不阻断登录
       *
       * `fetchLoomyUserInfo` **永不抛错**（内部 try/catch 返回 `{}`）⇒
       * 取不到昵称时 `nickname` 为空，调用方回退到手机号尾号
       * （`Loomy 7896` 仍比 `loomy-acb7a25c` 有用）。
       * ⚠️ **不能**把「查昵称失败」升级成登录失败 —— 用户刚刚输对了验证码。
       */
      const info = await fetchLoomyUserInfo(login.session, deps.product, deps.fetcher)
      /**
       * ⚠️ `LoomyLoginResult` **只有** `{session, userid}` —— 手机号是**入参**，
       * 不在返回值里（见 `loomy-oauth.ts` 的类型定义）。故这里用 `state.smsPhone`，
       * 不能用 `login.phone`（那个字段不存在）。
       *
       * ★ 手机号优先用**上游回填的**（`info.phone`），它才是账号真实绑定的那个；
       *   `state.smsPhone` 是用户手输的，两者理应相同，但以服务端为准更稳。
       */
      deps.settleOk({
        session: login.session,
        userid: login.userid,
        phone: info.phone !== undefined && info.phone.length > 0 ? info.phone : state.smsPhone,
        ...info.nickname !== undefined && info.nickname.length > 0
          ? { nickname: info.nickname }
          : {},
      })
      writeJson(response, { ok: true, done: true })
    } catch (error) {
      // ⚠️ 验证码错误**不终止**（用户会重输）；只有 settleOk 才算结束。
      writeJson(response, { ok: false, message: error instanceof Error ? error.message : String(error) })
    }
    return
  }

  /**
   * ★ **账号密码登录**（占位，2026-12-04）。
   *
   * 用户要求「账号密码登录先留空，完善微信和短信先」。
   *
   * 上游确实有这条链（GitHub `Practice019/magpie-loomy` 的 CLIENT-PROTOCOL.md）：
   * ```
   * POST /login/account/getPuKey  → {}                    → RSA 公钥
   * POST /login/account/byPwd     → {loginid, password(密文), rcode, type, expire:14d}
   * ```
   * ⚠️ 密码要先用 `getPuKey` 拿到的**公钥加密**，填充方式与 `rcode` 来源都还没取证，
   *   故本版**明确返回「暂不支持」**而不是静默转圈 —— 用户能看到原因。
   */
  if (url.pathname === LOOMY_PASSWORD_LOGIN_PATH && request.method === 'POST') {
    writeJson(response, { ok: false, message: '账号密码登录暂未开放，请先用微信扫码或短信登录' })
    return
  }

  if (url.pathname === LOOMY_WECHAT_COMPLETE_PATH && request.method === 'POST') {
    const body = await readJsonBody(request)
    const action = typeof body.action === 'string' ? body.action : ''
    try {
      if (action === 'send_sms') {
        const phone = String(body.phone ?? '')
        state.bindMsgid = await bindLoomySendMsg(state.rcode, phone, deps.product, deps.fetcher)
        writeJson(response, { ok: true })
        return
      }
      if (action === 'verify_sms') {
        const phone = String(body.phone ?? '')
        const code = String(body.code ?? '')
        const login = await bindLoomyCheckCode(
          state.rcode, code, state.bindMsgid, deps.product, deps.fetcher,
        )
        deps.settleOk({
          session: login.session,
          userid: login.userid,
          phone: login.phone.length > 0 ? login.phone : phone,
          ...state.nickname.length > 0 ? { nickname: state.nickname } : {},
        })
        writeJson(response, { ok: true, done: true })
        return
      }
      writeJson(response, { ok: false, message: `未知 action: ${action}` })
    } catch (error) {
      // 单步失败**不终止**整个流程（用户可能只是验证码输错），
      // 把原因回给页面让它就地提示并允许重试。
      writeJson(response, { ok: false, message: error instanceof Error ? error.message : String(error) })
    }
    return
  }

  response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found')
}

/** 写一个 JSON 响应。 */
function writeJson(response: import('node:http').ServerResponse, payload: unknown): void {
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(payload))
}

/** 读取并解析请求体（上限 64KB，避免被塞爆）。 */
async function readJsonBody(request: import('node:http').IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buf = chunk as Buffer
    total += buf.length
    if (total > 64 * 1024) throw new Error('请求体过大')
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf-8')
  if (text.length === 0) return {}
  try {
    const parsed = JSON.parse(text) as unknown
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
}

/**
 * 在 `127.0.0.1` 的随机空闲端口上启动服务器。
 *
 * 绑 `127.0.0.1` 而非 `0.0.0.0`：弹窗页只可能来自本机浏览器，不对外暴露。
 */
function listenOnRandomPort(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      if (port === 0) {
        reject(new Error('Loomy 微信登录服务器未能获得端口'))
        return
      }
      resolve(port)
    })
  })
}

/**
 * 渲染弹窗页。
 *
 * 单文件、内联二维码（data URL）、无外部资源 —— 断网也能显示（除轮询外）。
 * 页面自己负责：轮询状态 → 需要时显示绑定手机号表单 → 成功后提示关闭。
 *
 * ⚠️ 二维码是**内联**的（`data:image/jpeg;base64,…`），不走外部请求：
 * 避免弹窗页依赖网络加载图片而白屏。
 */
/**
 * 渲染登录页（三 Tab：微信扫码 / 短信登录 / 账号密码）。
 *
 * @param qrDataUrl 二维码 data URL；空串 = 取码失败。
 * @param qrError 取码失败的可读原因；非空时二维码区换成一行提示。
 *
 * ⚠️ **即使 `qrError` 非空，页面也必须完整可用** —— 短信 Tab 与它完全独立。
 *   早期版本在取码失败时直接抛错（整页 500），等于让「微信接口抖动」变成
 *   「这一家彻底登录不了」。
 */
function renderQrPage(qrDataUrl: string, qrError: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Loomy 微信登录</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
         background: #f5f6f8; color: #1f2329; }
  .card { background: #fff; border-radius: 12px; padding: 28px 32px; box-shadow: 0 4px 24px rgba(0,0,0,.08);
          text-align: center; width: 320px; }
  h1 { font-size: 17px; margin: 0 0 4px; font-weight: 600; }
  .sub { font-size: 13px; color: #8a9099; margin-bottom: 18px; }
  .qr { width: 220px; height: 220px; display: block; margin: 0 auto; border: 1px solid #eceef1; border-radius: 8px; }
  .status { margin-top: 16px; font-size: 13px; color: #4e5969; min-height: 20px; }
  .status[data-tone="ok"] { color: #0f9d58; font-weight: 600; }
  .status[data-tone="err"] { color: #d93026; }
  .form { display: none; margin-top: 18px; text-align: left; }
  .form[data-show="1"] { display: block; }
  .form label { display: block; font-size: 12px; color: #8a9099; margin-bottom: 4px; }
  input { width: 100%; box-sizing: border-box; padding: 8px 10px; font-size: 14px; margin-bottom: 10px;
          border: 1px solid #d9dde3; border-radius: 6px; }
  button { width: 100%; padding: 9px; font-size: 14px; border: 0; border-radius: 6px;
           background: #07c160; color: #fff; cursor: pointer; }
  button:disabled { background: #c9cdd4; cursor: not-allowed; }
  button.ghost { background: #f2f3f5; color: #1f2329; margin-top: 8px; }
  .row { display: flex; gap: 8px; }
  .row input { margin-bottom: 10px; }
  .row button { width: auto; white-space: nowrap; padding: 8px 12px; }
  /* ★ 三 Tab（微信 / 短信 / 账号密码）—— 与 raccoon-login-page 同形 */
  .tabs { display: flex; gap: 4px; margin-bottom: 18px; background: #f2f3f5; padding: 3px; border-radius: 8px; }
  .tabs button { flex: 1; background: transparent; color: #4e5969; font-size: 13px; padding: 7px 0; border-radius: 6px; }
  .tabs button[data-active="1"] { background: #fff; color: #1f2329; font-weight: 600; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
  .pane { display: none; }
  .pane[data-active="1"] { display: block; }
</style>
</head>
<body>
  <div class="card">
    <h1>登录 Loomy</h1>
    <div class="sub">选择一种登录方式</div>

    <div class="tabs">
      <button id="tabQr" data-active="1" type="button">微信扫码</button>
      <button id="tabSms" data-active="0" type="button">短信登录</button>
      <button id="tabPwd" data-active="0" type="button">账号密码</button>
    </div>

    <!-- ① 微信扫码 -->
    <div class="pane" id="paneQr" data-active="1">
      ${qrError.length === 0
        ? `<img class="qr" id="qr" alt="微信登录二维码" src="${qrDataUrl}">
      <div class="status" id="status">等待扫码…</div>`
        : `<div class="status" data-tone="err" style="margin-top:0">
        ${qrError.replace(/[<>&]/gu, (c) => c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&amp;')}
        <br>可改用上方的「短信登录」。
      </div>
      <div class="status" id="status"></div>`}

      <div class="form" id="phoneForm">
        <label for="bindPhone">首次使用需绑定手机号</label>
        <div class="row">
          <input id="bindPhone" type="tel" inputmode="numeric" maxlength="11" placeholder="手机号">
          <button id="sendBtn" type="button">获取验证码</button>
        </div>
        <input id="bindCode" type="text" inputmode="numeric" maxlength="6" placeholder="短信验证码">
        <button id="verifyBtn" type="button">完成绑定并登录</button>
      </div>
    </div>

    <!-- ② 短信登录（不经过扫码，直接换 session） -->
    <div class="pane" id="paneSms" data-active="0">
      <div class="form" data-show="1">
        <label for="smsPhone">手机号</label>
        <div class="row">
          <input id="smsPhone" type="tel" inputmode="numeric" maxlength="11" placeholder="手机号">
          <button id="smsSendBtn" type="button">获取验证码</button>
        </div>
        <input id="smsCode" type="text" inputmode="numeric" maxlength="6" placeholder="短信验证码">
        <button id="smsLoginBtn" type="button">登录</button>
      </div>
      <div class="status" id="smsStatus"></div>
    </div>

    <!-- ③ 账号密码（占位：上游有这条链，但 RSA 加密细节未取证） -->
    <div class="pane" id="panePwd" data-active="0">
      <div class="status" data-tone="err" style="margin-top:0">
        账号密码登录暂未开放，请先用微信扫码或短信登录。
      </div>
    </div>
  </div>

<script>
(function () {
  var statusEl = document.getElementById('status');
  var formEl = document.getElementById('phoneForm');
  var phoneEl = document.getElementById('bindPhone');
  var codeEl = document.getElementById('bindCode');
  var sendBtn = document.getElementById('sendBtn');
  var verifyBtn = document.getElementById('verifyBtn');
  var stopped = false;

  /* ── ★ 三 Tab 切换（微信 / 短信 / 账号密码）──────────────────────────
     ⚠️ 三个 Tab **共用一个** selectTab**：三份各自维护 active 的代码必然漂移
     （raccoon-login-page 的注释记过同一形态）。 */
  var TABS = [
    { btn: 'tabQr', pane: 'paneQr' },
    { btn: 'tabSms', pane: 'paneSms' },
    { btn: 'tabPwd', pane: 'panePwd' }
  ];
  function selectTab(which) {
    for (var i = 0; i < TABS.length; i++) {
      var t = TABS[i];
      var on = t.btn === which.index ? '1' : '0';
      var b = document.getElementById(t.btn);
      var p = document.getElementById(t.pane);
      if (b) b.setAttribute('data-active', on);
      if (p) p.setAttribute('data-active', on);
    }
  }
  document.getElementById('tabQr').addEventListener('click', function () { selectTab({ index: 'tabQr' }); });
  document.getElementById('tabSms').addEventListener('click', function () { selectTab({ index: 'tabSms' }); });
  document.getElementById('tabPwd').addEventListener('click', function () { selectTab({ index: 'tabPwd' }); });

  function setStatus(text, tone) {
    statusEl.textContent = text;
    if (tone) statusEl.setAttribute('data-tone', tone);
    else statusEl.removeAttribute('data-tone');
  }

  function post(payload) {
    return fetch('${LOOMY_WECHAT_COMPLETE_PATH}', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).then(function (r) { return r.json(); });
  }

  // 轮询循环：408/405 继续；need_phone 切到绑定表单；done 停止。
  function poll() {
    if (stopped) return;
    fetch('${LOOMY_WECHAT_POLL_PATH}')
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res.status === 'done') {
          stopped = true;
          setStatus(res.message || '登录成功，可以关闭此窗口了', 'ok');
          formEl.setAttribute('data-show', '0');
          return;
        }
        if (res.status === 'need_phone') {
          stopped = true;
          setStatus('已扫码，请绑定手机号');
          formEl.setAttribute('data-show', '1');
          return;
        }
        if (res.status === 'expired') {
          stopped = true;
          setStatus('二维码已失效，请关闭窗口后重试', 'err');
          return;
        }
        if (res.status === 'cancelled') {
          stopped = true;
          setStatus('你已取消授权，请关闭窗口后重试', 'err');
          return;
        }
        if (res.status === 'error') {
          setStatus(res.message || '微信授权失败', 'err');
          stopped = true;
          return;
        }
        // ⚠️ scanned（404）只是「已扫码待确认」，**必须继续轮询**等 405。
        // 早期把 404/405 读反，导致此处永远停在「已扫码，请在手机上确认」。
        if (res.status === 'scanned') setStatus('已扫码，请在手机上确认');
        else setStatus('等待扫码…');
        setTimeout(poll, 1200);
      })
      .catch(function () {
        // 网络抖动不终止轮询（长轮询偶发失败是常态）。
        setTimeout(poll, 2000);
      });
  }

  sendBtn.addEventListener('click', function () {
    var phone = (phoneEl.value || '').replace(/\\D/g, '');
    if (phone.length !== 11) { setStatus('请输入 11 位手机号', 'err'); return; }
    sendBtn.disabled = true;
    setStatus('正在发送验证码…');
    post({ action: 'send_sms', phone: phone })
      .then(function (res) {
        if (res.ok) setStatus('验证码已发送至 ' + phone);
        else setStatus(res.message || '发送失败', 'err');
      })
      .catch(function () { setStatus('发送失败，请重试', 'err'); })
      .finally(function () { sendBtn.disabled = false; });
  });

  verifyBtn.addEventListener('click', function () {
    var phone = (phoneEl.value || '').replace(/\\D/g, '');
    var code = (codeEl.value || '').replace(/\\D/g, '');
    if (phone.length !== 11) { setStatus('请输入 11 位手机号', 'err'); return; }
    if (code.length === 0) { setStatus('请输入短信验证码', 'err'); return; }
    verifyBtn.disabled = true;
    setStatus('正在完成绑定…');
    post({ action: 'verify_sms', phone: phone, code: code })
      .then(function (res) {
        if (res.ok && res.done) setStatus('登录成功，可以关闭此窗口了', 'ok');
        else setStatus(res.message || '验证码错误，请重试', 'err');
      })
      .catch(function () { setStatus('绑定失败，请重试', 'err'); })
      .finally(function () { verifyBtn.disabled = false; });
  });

  /* ── ★ 短信直接登录（第二条腿，不经过扫码）─────────────────────────
     ⚠️ 与上面「绑定手机号」调用**不同端点**：
     - 绑定走 '/wechat/complete'（内部转 /login/thirdAccount/bind/*，需要 rcode）
     - 本段走 '${LOOMY_SMS_SEND_PATH}' / '${LOOMY_SMS_LOGIN_PATH}'
       （内部转 /login/phone/*，**不需要** rcode）
     混用会让没扫码的人打到需要 rcode 的接口而必然失败。 */
  var smsPhoneEl = document.getElementById('smsPhone');
  var smsCodeEl = document.getElementById('smsCode');
  var smsSendBtn = document.getElementById('smsSendBtn');
  var smsLoginBtn = document.getElementById('smsLoginBtn');
  var smsStatusEl = document.getElementById('smsStatus');

  function setSmsStatus(text, tone) {
    smsStatusEl.textContent = text;
    if (tone) smsStatusEl.setAttribute('data-tone', tone);
    else smsStatusEl.removeAttribute('data-tone');
  }

  smsSendBtn.addEventListener('click', function () {
    var phone = (smsPhoneEl.value || '').replace(/\\D/g, '');
    if (phone.length !== 11) { setSmsStatus('请输入 11 位手机号', 'err'); return; }
    smsSendBtn.disabled = true;
    setSmsStatus('正在发送验证码…');
    fetch('${LOOMY_SMS_SEND_PATH}', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: phone }),
    }).then(function (r) { return r.json(); })
      .then(function (res) {
        if (res.ok) setSmsStatus('验证码已发送至 ' + phone, 'ok');
        else setSmsStatus(res.message || '发送失败', 'err');
      })
      .catch(function () { setSmsStatus('发送失败，请重试', 'err'); })
      .finally(function () { smsSendBtn.disabled = false; });
  });

  smsLoginBtn.addEventListener('click', function () {
    var phone = (smsPhoneEl.value || '').replace(/\\D/g, '');
    var code = (smsCodeEl.value || '').replace(/\\D/g, '');
    if (phone.length !== 11) { setSmsStatus('请输入 11 位手机号', 'err'); return; }
    if (code.length === 0) { setSmsStatus('请输入短信验证码', 'err'); return; }
    smsLoginBtn.disabled = true;
    setSmsStatus('正在登录…');
    fetch('${LOOMY_SMS_LOGIN_PATH}', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: phone, code: code }),
    }).then(function (r) { return r.json(); })
      .then(function (res) {
        if (res.ok && res.done) setSmsStatus('登录成功，可以关闭此窗口了', 'ok');
        else setSmsStatus(res.message || '验证码错误，请重试', 'err');
      })
      .catch(function () { setSmsStatus('登录失败，请重试', 'err'); })
      .finally(function () { smsLoginBtn.disabled = false; });
  });

  poll();
})();
</script>
</body>
</html>`
}
