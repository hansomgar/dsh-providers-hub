import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★ **Loomy 客户端短信登录入口**（2026-12-04，用户要求）。
 *
 * ## 用户原话
 *
 * > 「加上客户端入口，点击新建帐号后直接弹出短信登录的弹窗可以填写手机号跟发验证码，
 * >   然后这个弹窗右上角有一个按钮，点击后才是现在的新建帐号按钮作用，
 * >   也就是说，现在加一层默认为手机号登录弹窗在中间」
 *
 * ## 交互
 *
 * ```
 * 点「+ 新建账号」
 *   ↓
 * 【短信登录弹窗】← 默认（内联，不开浏览器）
 *   ├─ 手机号 + 获取验证码 + 登录
 *   └─ 右上角「其他方式」→ 原来的微信扫码（载体页）
 * ```
 *
 * ## ⚠️ 关键设计：为什么「其他方式」必须带 `skipSmsModal: true`
 *
 * `createAccount()` 开头就有：
 * ```js
 * if (provider === 'loomy' && options.skipSmsModal !== true) {
 *   setLoomySmsModal(...); return
 * }
 * ```
 * ⇒ 直接 `createAccount()` 会**又弹回本弹窗**，用户看到「点了没反应」。
 *
 * ## ⚠️ 为什么 `account.create` 推迟到「获取验证码」
 *
 * 用户只打开弹窗又关掉时，池里**不该**多一条永远登录不上的幽灵卡。
 * 而 `login.submitSms` 内部要 `pool.findAccount(accountId)` ⇒ 必须先建占位条目，
 * 故推迟到**真正要发码**的那一刻。
 */

const MODAL = readFileSync(resolve(process.cwd(), 'plugin-src/client/loomy-sms-modal.js'), 'utf8')
const HUB = readFileSync(resolve(process.cwd(), 'plugin-src/client/jet-hub.js'), 'utf8')

describe('★★★ 短信登录弹窗组件', () => {
  it('★★★ 必须有手机号 + 验证码 + 获取验证码 + 登录', () => {
    expect(MODAL, '★★ 手机号输入').toMatch(/placeholder: '11 位手机号'/u)
    expect(MODAL, '★★ 验证码输入').toMatch(/placeholder: '6 位验证码'/u)
    expect(MODAL, '★★ 获取验证码按钮').toContain('获取验证码')
    expect(MODAL, '★★ 登录按钮').toMatch(/'登录'/u)
  })

  it('★★★ 右上角必须有「其他方式」按钮（用户明确要求）', () => {
    /**
     * ⚠️ 变异 M1 第一版无牙（如实登记）：把按钮**文字**从「其他方式」改成
     *   「取消」后用例仍绿 —— 因为 `其他方式` 还留在 `title` 属性里，
     *   `expect(...).toContain('其他方式')` 命中的是 tooltip 而非按钮文案。
     *
     * ⇒ 判据必须锚到**按钮的 children**（`}, '其他方式'),` 这个收尾），
     *   那才是用户真正看到的字。
     */
    const head = MODAL.slice(MODAL.indexOf('dim-jh-modalHead'), MODAL.indexOf('dim-jh-modalBody'))
    expect(head, '★★ 按钮必须在 head 区（= 右上角）').toContain('onClick: onUseOtherMethod')
    expect(
      head,
      '★★★ 按钮文案必须是「其他方式」（锚 children 收尾，不是 title）',
    ).toMatch(/\}, '其他方式'\),/u)
    expect(
      head,
      '★★ 不写「取消」—— 它是切到微信，不是放弃添加',
    ).not.toMatch(/\}, '取消'\),/u)
  })

  it('★★★ 手机号格式校验：11 位才能发码', () => {
    expect(MODAL, '★★ 只留数字').toMatch(/replace\(\/\\D\/gu, ''\)/u)
    expect(MODAL, '★★ 11 位判定').toMatch(/length === 11/u)
  })

  it('★★ 发码后必须有倒计时（防连点）', () => {
    expect(MODAL, '★★ 倒计时状态').toMatch(/const \[countdown, setCountdown\]/u)
    expect(MODAL, '★★ 按钮显示秒数').toMatch(/countdown > 0 \? countdown \+ 's'/u)
    expect(
      MODAL,
      '★★ effect 依赖必须含 countdown（否则永远不减）',
    ).toMatch(/\}, \[countdown\]\)/u)
  })

  it('★★★ 失败必须就地提示，不抛错', () => {
    /**
     * ⚠️ 弹窗里抛错会冒到 React 错误边界 ⇒ 整页白屏（本仓记录过多次）。
     */
    expect(MODAL, '★★ onSendCode 有 try/catch').toMatch(/const handleSend = async[\s\S]{0,1400}catch/u)
    expect(MODAL, '★★ onSubmit 有 try/catch').toMatch(/const handleSubmit = async[\s\S]{0,1400}catch/u)
  })
})

describe('★★★ 接入 createAccount（默认弹短信窗）', () => {
  it('★★★ 点新建账号必须先弹短信窗，且不发 RPC', () => {
    const at = HUB.indexOf("if (provider === 'loomy' && options !== undefined && options.skipSmsModal !== true)")
    expect(at, '★★★ Loomy 必须有专属分支').toBeGreaterThan(0)
    const block = HUB.slice(at, at + 300)
    expect(block, '★★ 必须开弹窗').toContain('setLoomySmsModal(')
    expect(
      block,
      '★★★ **不得**在此处调 rpcCall —— 只打开又关掉不该留下幽灵账号',
    ).not.toContain('rpcCall(')
  })

  it('★★★ 「其他方式」必须带 skipSmsModal（否则无限弹回）', () => {
    expect(
      HUB,
      '★★★ 不带标记 ⇒ 命中同一个短路 ⇒ 用户看到「点了没反应」',
    ).toContain('createAccount({ skipSmsModal: true })')
  })

  it('★★★ 发码走 login.sendSms，且在此之前先建占位条目', () => {
    const at = HUB.indexOf('const loomySmsSendCode')
    expect(at, '找得到发码处理').toBeGreaterThan(0)
    const block = HUB.slice(at, at + 1800)
    expect(block, '★★ 必须调 login.sendSms').toContain("rpcCall('login.sendSms'")
    expect(block, '★★ 必须先 account.create').toContain("rpcCall('account.create', { provider: 'loomy', mode: 'sms' })")
    /**
     * ⚠️ 顺序必须是 create → sendSms。反过来 `login.submitSms` 会
     *   `pool.findAccount(accountId)` 找不到而返回「账号不存在」。
     */
    expect(
      block.indexOf("account.create"),
      '★★★ 建占位条目必须在发码之前',
    ).toBeLessThan(block.indexOf("login.sendSms"))
  })

  it('★★★ 提交走 login.submitSms，且必须判 res.done 三态', () => {
    const at = HUB.indexOf('const loomySmsSubmit')
    const block = HUB.slice(at, at + 1800)
    expect(block, '★★ 必须调 login.submitSms').toContain("rpcCall('login.submitSms'")
    /**
     * ⚠️ 该 RPC 失败是 `{done:false, error}` 而**不抛错**（IKLI7J 那次
     *   「静默转圈」的修法）⇒ 必须判 `res.done === true`。
     */
    expect(block, '★★★ 必须判 done 三态').toMatch(/res\.done === true/u)
  })

  it('★★★ 登录失败**不得**关弹窗、不得删占位条目', () => {
    const at = HUB.indexOf('const loomySmsSubmit')
    const block = HUB.slice(at, at + 1800)
    /** 只有 done 分支才关弹窗 */
    const doneAt = block.indexOf('res.done === true')
    const closeAt = block.indexOf('setLoomySmsModal(null)')
    expect(closeAt, '★ 成功时才关').toBeGreaterThan(doneAt)
  })
})

describe('★★★ 弹窗渲染与导入', () => {
  it('★★★ 必须 import 并渲染 LoomySmsModal', () => {
    expect(HUB, '★★ 导入').toContain("from './loomy-sms-modal.js'")
    expect(HUB, '★★ 渲染').toContain('React.createElement(LoomySmsModal')
  })

  it('★★ 弹窗的 onUseOtherMethod 必须先关弹窗再走微信', () => {
    const at = HUB.indexOf('React.createElement(LoomySmsModal')
    const block = HUB.slice(at, at + 900)
    expect(block, '★★ 先关').toContain('setLoomySmsModal(null)')
    expect(block, '★★ 再走 skipSmsModal 路径').toContain('skipSmsModal: true')
  })

  it('★★ 取消必须只关弹窗（不建号）', () => {
    const at = HUB.indexOf('React.createElement(LoomySmsModal')
    const block = HUB.slice(at, at + 900)
    expect(block, '★★ onClose 只关弹窗').toMatch(/onClose: \(\) => setLoomySmsModal\(null\)/u)
  })
})
