/**
 * ★★★ **Loomy 短信登录弹窗**（2026-12-04，用户要求）。
 *
 * ## 用户原话
 *
 * > 「加上客户端入口，点击新建帐号后直接弹出短信登录的弹窗可以填写手机号跟发验证码，
 * >   然后这个弹窗右上角有一个按钮，点击后才是现在的新建帐号按钮作用，
 * >   也就是说，现在加一层默认为手机号登录弹窗在中间」
 *
 * ## 交互设计
 *
 * ```
 * 点「+ 新建账号」
 *   ↓
 * 【短信登录弹窗】（默认）
 *   ├─ 手机号 + 获取验证码 + 登录   ← 主路径，内联完成，不开浏览器
 *   └─ 右上角「其他方式」→ 走原来的微信扫码流程（载体页）
 * ```
 *
 * ## ⚠️ 为什么用「两步 RPC」而不是 `account.create` 带 phone
 *
 * 老实现曾要求 `account.create` **必须带 phone**，而表单要等它返回才渲染
 * ⇒ **顺序死锁**（用户报障「Loomy 短信登录需要手机号」）。
 *
 * 现在的顺序**没有死锁**：
 * ```
 * ① account.create({mode:'sms'})   → 建占位条目，loginUrl 为空串
 * ② login.sendSms({accountId,phone})
 * ③ login.submitSms({accountId, code})
 * ```
 * 手机号由 ② 自己接收，① 不要求它。
 *
 * ## ⚠️ 「其他方式」按钮的语义
 *
 * 它**不是**取消，而是「切到微信扫码」—— 所以文案用「其他方式」而不是「取消」。
 * 点击后由调用方关掉本弹窗并走原 `createAccount` 流程（那条会开载体页）。
 */

import * as React from 'react';

/**
 * @param {{
 *   error?: string,
 *   busy?: boolean,
 *   onSendCode: (phone: string) => Promise<{ ok: boolean, message?: string }>,
 *   onSubmit: (phone: string, code: string) => Promise<{ ok: boolean, message?: string }>,
 *   onUseOtherMethod: () => void,
 *   onClose: () => void,
 * }} props
 */
export function LoomySmsModal({
  error = '',
  busy = false,
  onSendCode,
  onSubmit,
  onUseOtherMethod,
  onClose,
}) {
  const [phone, setPhone] = React.useState('');
  const [code, setCode] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [noticeTone, setNoticeTone] = React.useState('info');
  const [sending, setSending] = React.useState(false);
  /** 倒计时秒数（发码成功后禁止立刻重发）。 */
  const [countdown, setCountdown] = React.useState(0);
  /**
   * ★ 两个输入框的 ref（2026-12-04 用户要求焦点流转）。
   *
   * ⚠️ 用 ref 而不是 `document.querySelector`：本弹窗可能同时存在多个实例
   *   （虽然当前不会），查全局 DOM 会摸到别人的输入框。
   */
  const phoneRef = React.useRef(null);
  const codeRef = React.useRef(null);

  /**
   * ★★★ **弹窗打开即聚焦手机号输入框**（用户要求）。
   *
   * ⚠️ 依赖数组必须是 `[]`（只在挂载时跑一次）。写成 `[phone]` 会在用户
   *   每敲一个字符时重新聚焦 —— 光标跳到开头或选中全部，输入体验直接崩。
   * ⚠️ `?.focus()` 而不是 `ref.current.focus()`：React 的 ref 在首次 effect
   *   里可能还没挂上（受 StrictMode / 条件渲染影响），可选链避免首屏报错。
   */
  React.useEffect(() => {
    phoneRef.current?.focus();
  }, []);

  /**
   * 倒计时。
   * ⚠️ 依赖数组必须含 `countdown` —— 否则 1 秒后不会递减（变成一个死计时器）。
   */
  React.useEffect(() => {
    if (countdown <= 0) return undefined;
    const timer = setTimeout(() => setCountdown((n) => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const digits = (value) => String(value ?? '').replace(/\D/gu, '');
  const phoneOk = digits(phone).length === 11;

  const say = (text, tone) => {
    setNotice(text);
    setNoticeTone(tone ?? 'info');
  };

  const handleSend = async () => {
    if (!phoneOk || sending || countdown > 0) return;
    setSending(true);
    say('正在发送验证码…');
    try {
      const res = await onSendCode(digits(phone));
      if (res !== null && res !== undefined && res.ok) {
        say('验证码已发送，请查收短信', 'ok');
        /** 60 秒冷却：与讯飞侧 300 秒有效期相比留足重发余量。 */
        setCountdown(60);
        /**
         * ★★★ **发码成功后自动把焦点移到验证码框**（用户要求）。
         *
         * ⚠️ 放在 `await` **之后**（即确认发送成功才跳）：
         *   发送失败时用户多半要改手机号，这时把焦点抢走反而碍事。
         * ⚠️ 用 `?.` 防御：极端时序下 ref 可能已卸载（用户点了取消）。
         */
        codeRef.current?.focus();
      } else {
        say((res !== null && res !== undefined && res.message) || '发送失败，请重试', 'error');
      }
    } catch (caught) {
      say(caught instanceof Error ? caught.message : '发送失败，请重试', 'error');
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = async () => {
    if (busy || !phoneOk) return;
    if (digits(code).length === 0) {
      say('请输入短信验证码', 'error');
      return;
    }
    say('正在登录…');
    try {
      const res = await onSubmit(digits(phone), digits(code));
      if (res !== null && res !== undefined && res.ok) {
        say('登录成功', 'ok');
      } else {
        say((res !== null && res !== undefined && res.message) || '登录失败，请重试', 'error');
      }
    } catch (caught) {
      say(caught instanceof Error ? caught.message : '登录失败，请重试', 'error');
    }
  };

  const toneStyle = noticeTone === 'error'
    ? { color: '#d93026' }
    : noticeTone === 'ok'
      ? { color: '#0f9d58' }
      : undefined;

  return React.createElement('div', {
    className: 'dim-jh-modalOverlay',
    onClick: (event) => {
      /** 点遮罩关闭（与其余弹窗一致）。 */
      if (event.target === event.currentTarget) onClose();
    },
  },
    React.createElement('div', { className: 'dim-jh-modal', style: { width: '420px' } },
      React.createElement('div', { className: 'dim-jh-modalHead' },
        React.createElement('div', { className: 'dim-jh-modalTitle' }, '添加 Loomy 账号'),
        /**
         * ★ **右上角「其他方式」**（用户指定的交互）。
         *
         * ⚠️ 文案是「其他方式」而**不是**「取消」：它切到微信扫码，不是放弃添加。
         *   写成「取消」会让用户以为点了就什么都不做。
         */
        React.createElement('button', {
          type: 'button',
          /**
           * ⚠️ **不能复用 `.dim-jh-modelRestore`**：那个类是灰底的（`bg-layer-2`），
           *   而用户要求「直接做成白色」。它还被模型列表的「重新显示」复用，
           *   改它会波及那张表 ⇒ 用本弹窗专属的 `.dim-jh-modalGhostAction`。
           */
          className: 'dim-jh-modalGhostAction',
          style: { marginLeft: 'auto' },
          title: '改用微信扫码登录（会打开一个登录窗口）',
          onClick: onUseOtherMethod,
        }, '其他方式'),
      ),

      React.createElement('div', { className: 'dim-jh-modalBody', style: { textAlign: 'left' } },
        React.createElement('p', { className: 'dim-jh-modalHint' },
          '输入手机号获取短信验证码即可登录，无需打开浏览器窗口。'),

        React.createElement('label', { style: { display: 'block', fontSize: '12px', marginBottom: '4px' } }, '手机号'),
        React.createElement('div', { style: { display: 'flex', gap: '8px', marginBottom: '12px' } },
          React.createElement('input', {
            type: 'tel',
            inputMode: 'numeric',
            maxLength: 11,
            placeholder: '11 位手机号',
            value: phone,
            disabled: busy,
            style: { flex: '1 1 auto' },
            /** ★ 挂 ref：弹窗打开时自动聚焦它（见上方 effect）。 */
            ref: phoneRef,
            /**
             * ★★★ **手机号框按回车 = 发验证码**（用户要求）。
             *
             * ⚠️ 必须 `preventDefault()`：否则在 `<form>` 上下文里会触发表单提交
             *   （本弹窗没有 form，但这个习惯要保住 —— 否则将来有人包一层 form
             *   就会变成「回车刷新整页」）。
             */
            onKeyDown: (event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              void handleSend();
            },
            onChange: (event) => setPhone(event.target.value),
          }),
          React.createElement('button', {
            type: 'button',
            disabled: !phoneOk || sending || countdown > 0 || busy,
            style: { flex: '0 0 auto', whiteSpace: 'nowrap' },
            onClick: () => void handleSend(),
          }, countdown > 0 ? countdown + 's' : '获取验证码'),
        ),

        React.createElement('label', { style: { display: 'block', fontSize: '12px', marginBottom: '4px' } }, '短信验证码'),
        React.createElement('input', {
          type: 'text',
          inputMode: 'numeric',
          maxLength: 6,
          placeholder: '6 位验证码',
          value: code,
          disabled: busy,
          style: { width: '100%', boxSizing: 'border-box', marginBottom: '12px' },
          /** ★ 挂 ref：发码成功后自动聚焦它（见 handleSend）。 */
          ref: codeRef,
          /**
           * ★★★ **验证码框按回车 = 登录**（用户要求）。
           *
           * ⚠️ 同样 `preventDefault()`，理由同上。
           * ⚠️ 直接 `handleSubmit()` 而不判「验证码是否已填」——
           *   `handleSubmit` 内部已有该判据（会就地提示「请输入短信验证码」），
           *   在这里再判一次就是**两份同义判据**（本仓红线）。
           */
          onKeyDown: (event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            void handleSubmit();
          },
          onChange: (event) => setCode(event.target.value),
        }),

        notice.length > 0
          ? React.createElement('p', { className: 'dim-jh-modalHint', style: toneStyle }, notice)
          : null,
        error.length > 0
          ? React.createElement('p', { className: 'dim-jh-modalHint', style: { color: '#d93026' } }, error)
          : null,
      ),

      React.createElement('div', { className: 'dim-jh-modalActions' },
        React.createElement('button', {
          type: 'button', className: 'ghost', onClick: onClose,
        }, '取消'),
        React.createElement('button', {
          type: 'button',
          /** ⚠️ 登录按钮的可用性同时受 `busy`（全局建号中）与手机号格式约束。 */
          disabled: busy || !phoneOk,
          onClick: () => void handleSubmit(),
        }, busy ? '登录中…' : '登录'),
      ),
    ),
  );
}
