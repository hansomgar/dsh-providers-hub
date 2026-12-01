import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from 'vitest/config'

/**
 * 单测隔离：Jet Hub 的文件后端默认落在 `$DSH_HOME/jet-hub/state.json`，
 * 若不在测试环境里改写，用例会污染真实用户的 `~/.dsh`。
 *
 * ⚠️ **但这里的顶层 `mkdtempSync` 只跑一次** —— config 求值时执行，
 * 所有 worker 共享同一个目录，于是并行跑的 spec 会争抢同一个
 * `state.json`，造成偶发假失败（`AccountPool.addAccount` 写入竞态）。
 *
 * 真正的隔离放在 `tests/setup-isolation.ts`（`setupFiles` 对**每个测试
 * 文件**各执行一次，故每个文件独享一个目录）。这里的顶层值仅作
 * **兜底**：万一某个环境没加载 setup 文件，也仍然不会写到 `~/.dsh`。
 *
 * ★ 2026-12-02：**这个兜底目录也要清理**。它建在**主进程**（config 求值时），
 * 而 `setup-isolation.ts` 的 `afterAll` 只在 worker 里跑 ⇒ 管不到它。
 * 实测每次全量残留 1 个 `dsh-jet-hub-fallback-*`。
 */
const fallbackStateDir = mkdtempSync(join(tmpdir(), 'dsh-jet-hub-fallback-'))

/**
 * 主进程退出时删掉兜底目录。
 *
 * ⚠️ 这里**可以用** `process.on('exit')`：config 求值发生在 vitest **主进程**，
 * 那个进程是正常退出的（不像 worker 会被强杀）。
 * ⚠️ `rmSync` 包 try：清理失败绝不能影响测试结果。
 */
process.on('exit', () => {
  try {
    rmSync(fallbackStateDir, { recursive: true, force: true })
  } catch {
    // 尽力而为。
  }
})

/**
 * Qoder 设备身份：**测试里绝不能真的 spawn `runtime-info.exe`**。
 *
 * 那个可执行文件由 Qoder 桌面端分发，单次约 3.8 秒（还有 0.8 秒的暖启动）。
 * 若不禁用：① 整个套件明显变慢；② 用例结果随「开发机是否装了桌面端」而变；
 * ③ 断言会拿到**实时身份**而不是用例准备的 fixture，从而假失败。
 *
 * 指向不存在的路径即等价于「未安装」，代码会退回读 `machine_token.json`
 * （与纯插件登录用户的行为一致），用例因此可精确断言。
 */
const noSuchRuntimeInfo = join(fallbackStateDir, 'no-such-runtime-info')

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.spec.ts'],
    // （PR #64 审查 3 已撤 exclude）：`cline-icon` spec 自带 skipIf/existsSync
    // 优雅降级，依赖缺失时「通过 + 跳过」而非失败 ⇒ 无需在配置里排除——
    // 排除反而把回归价值藏掉了。
    //
    // ⚠️ **`loomy-docs.spec.ts` 已删除**（2026-10-08，用户要求）：它是纯
    // 「文档内容断言」（检查 README / AGENTS.md / agent-notes 里有没有某些词句），
    // 而这类测试**改文档就要改测试**、且极易因「文档搬家」而假失败 ——
    // 实测它在干净克隆里 7 条稳定变红（断言依赖不入库的 `docs/implementation-notes.md`）。
    // 文档的正确性由人工评审与 `docs/agent-notes/` 自身承担，不由单测守。
    environment: 'node',
    // ⚠️ 必须排在 env 之前生效：它按测试文件重设状态目录（见文件头）。
    setupFiles: ['./tests/setup-isolation.ts'],
    env: {
      DSH_JET_HUB_STATE_DIR: fallbackStateDir,
      QODER_RUNTIME_INFO: noSuchRuntimeInfo,
      // ⚠️ 单测**禁止真发网络**（2026-10-30 合并审计补）：opencode 的 Bun 指纹
      // 传输层（`wreq-js`）在本机装得上时绕过所有网络桩，对上游真发请求。
      // `bunTlsFetch` 见此 env 即抛 `BunTlsUnavailableError` ⇒ 适配器按既有
      // 回退路径走 `proxyFetch` ⇒ 旧的 `vi.stubGlobal('fetch')` /
      // `vi.mock('undici')` 桩重新生效。e2e 配置（vitest.e2e.config.ts）
      // **不注入**本 env ⇒ 真机验收路径不受影响；生产环境同样不设。
      DSH_UNIT_TEST_NO_WREQ: '1',
    },
    /**
     * ★★★ **并行度钉在 16**（2026-12-01，用户要求「跑全量别那么吃性能」）。
     *
     * ## 实测数据（733 文件 / 16149 用例 / 32 核 / 61.6 GB）
     *
     * | 配置 | 墙钟 | 峰值内存 | 累计 CPU |
     * |---|---|---|---|
     * | 默认（= 32 worker）| 69.5s | **4389 MB** | 265s |
     * | **`maxWorkers: 16`** | **69.1s** | **2834 MB** | **196s** |
     * | `maxWorkers: 8` | 77.3s | 1548 MB | 153s |
     * | `maxWorkers: 4` | 147s | 1215 MB | 136s |
     *
     * ⇒ 16 是**白捡的甜点**：耗时**持平**（69.1 vs 69.5，在噪声内），
     *   内存 **-35%**、CPU **-26%**。超过 16 个 worker 对本套件已无收益
     *   （瓶颈是每个文件的固定开销：启动 + transform + setup 的 mkdtemp，
     *   而不是并行度），却要多付一倍内存。
     *
     * ## ⚠️⚠️ **绝不能改 `--pool=threads`**
     *
     * 它看起来更省（实测 1966 MB / 3 进程），但**有 1 条用例真的失败**：
     *
     * ```
     * process.chdir(cwdSaved)   ← chdir 是**进程级**的，线程池下互相踩
     * ```
     *
     * 本仓多个用例靠 `process.chdir` 做隔离（临时目录里读相对路径 fixture），
     * 而线程池**共享同一个进程** ⇒ 并行时会串到别人的 cwd 上。
     * ⇒ 必须留在默认的 `forks` 池（每文件独立子进程）。
     *
     * ⚠️ 这条是**硬约束**，不是调优偏好：换成 threads 会让套件变成偶发假失败。
     */
    maxWorkers: 16,
  },
})
