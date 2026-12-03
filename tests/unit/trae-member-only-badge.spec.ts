import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isTraeMemberOnly, readIdentityList, TRAE_FREE_IDENTITY } from '../../src/trae.js'
import { traeMemberOnlyCandidate } from '../../src/model-promotions.js'

/**
 * ★★★ **TRAE「会员专属」徽标**（2026-12-03）。
 *
 * ## 判据来源（真机取证，双向成立）
 *
 * 上游 `display_contact_config.access.data.identity_list` 是「哪些身份能用」。
 * 实测本机目录 609 条 / 114 个不同 `config_name`，只有三种取值：
 *
 * | `identity_list` | 条目数 | 官方客户端表现 |
 * |---|---|---|
 * | `[0,5,1,2,3,100]` | **582** | 普通，无锁 |
 * | `[5,1,2,3,100]` | **26** | **带🔒「会员专属」** |
 * | `[1,2,3,100]` | 1 | （样本不足）|
 *
 * `0` = 免费/普通用户 ⇒ **缺 `0` 即会员专属**。
 *
 * 用户提供的官方桌面端截图里带🔒的模型：
 * `kimi-k3.1-pro-highspeed` / `kimi-k3.1-pro` / `qwen4-max` / `glm-5.4`
 * —— 与实测判据**完全吻合**（这 4 个全部是 `[5,1,2,3,100]`）。
 *
 * ## ⚠️ 刻意不编造会员等级
 *
 * 官网确认付费档是 Lite ¥39 / Pro ¥69 / Pro+ ¥219 / Ultra ¥629，
 * 但 `1/2/3/5/100` 到这几档的**映射未取证**（3 个同源 GitHub 项目都没解析该字段）。
 * ⇒ 徽标只写「会员专属」，hover 只陈述判据，**不写具体等级名**。
 */

/** 造一个带 identity_list 的条目。 */
function entryWith(identityList: unknown): Record<string, unknown> {
  return {
    config_name: 'test-model',
    display_contact_config: JSON.stringify({
      access: { data: { identity_list: identityList } },
      cost: { enable: true, data: { manual_usage: 1 } },
    }),
  }
}

describe('★★★ readIdentityList 解析', () => {
  it('★★★ 解析普通模型的六项列表', () => {
    expect(readIdentityList(entryWith([0, 5, 1, 2, 3, 100]))).toEqual([0, 5, 1, 2, 3, 100])
  })

  it('★★★ 解析会员专属的五项列表（缺 0）', () => {
    expect(readIdentityList(entryWith([5, 1, 2, 3, 100]))).toEqual([5, 1, 2, 3, 100])
  })

  it('★★ 剔除非法元素（非整数 / 字符串 / NaN）', () => {
    expect(readIdentityList(entryWith([0, 1.5, 'x', null, 2, Number.NaN]))).toEqual([0, 2])
  })

  it('★★ 去重', () => {
    expect(readIdentityList(entryWith([0, 0, 1, 1, 2]))).toEqual([0, 1, 2])
  })

  it('★★★ 缺失 / 非数组 ⇒ undefined（「没声明」与「声明为空」是两件事）', () => {
    expect(readIdentityList({})).toBeUndefined()
    expect(readIdentityList({ display_contact_config: '{}' })).toBeUndefined()
    expect(readIdentityList({ display_contact_config: 'not json' })).toBeUndefined()
    expect(readIdentityList(entryWith(undefined))).toBeUndefined()
    expect(readIdentityList(entryWith('oops'))).toBeUndefined()
  })

  it('★★ 空数组 ⇒ [] （不是 undefined）', () => {
    expect(readIdentityList(entryWith([]))).toEqual([])
  })
})

describe('★★★ isTraeMemberOnly 判据', () => {
  it('★★★ 含 0 ⇒ 不是会员专属（582 条的形态）', () => {
    expect(isTraeMemberOnly([0, 5, 1, 2, 3, 100])).toBe(false)
  })

  it('★★★ 缺 0 ⇒ 是会员专属（26 条的形态）', () => {
    expect(isTraeMemberOnly([5, 1, 2, 3, 100])).toBe(true)
    expect(isTraeMemberOnly([1, 2, 3, 100])).toBe(true)
  })

  it('★★★ undefined（上游没声明）⇒ false，不画徽标', () => {
    /**
     * ⚠️ 缺字段是「不知道」。把未知画成「会员专属」会误导免费用户
     * 放弃一个本来能用的模型 —— 这是本仓「不知道就不要说」的既有纪律。
     */
    expect(isTraeMemberOnly(undefined)).toBe(false)
  })

  it('★★ 空数组（上游说谁都不给）⇒ true', () => {
    expect(isTraeMemberOnly([])).toBe(true)
  })

  it('★★ 判据锚的是 0 这个常量，不是硬编码字面量', () => {
    expect(TRAE_FREE_IDENTITY).toBe(0)
    expect(isTraeMemberOnly([TRAE_FREE_IDENTITY])).toBe(false)
  })
})

describe('★★★ traeMemberOnlyCandidate 徽标', () => {
  it('★★★ 会员专属产出 warning 味徽标', () => {
    const p = traeMemberOnlyCandidate([5, 1, 2, 3, 100], 'kimi-k3.1-pro', isTraeMemberOnly)
    expect(p).toBeDefined()
    expect(p!.badge.label).toBe('会员专属')
    expect(p!.modelIds).toEqual(['kimi-k3.1-pro'])
  })

  it('★★★ hover 不得出现具体会员等级名（映射未取证）', () => {
    const p = traeMemberOnlyCandidate([5, 1, 2, 3, 100], 'x', isTraeMemberOnly)
    const hover = JSON.stringify(p!.hover ?? {})
    for (const tier of ['Lite', 'Pro', 'Ultra', 'Pro+', 'Express']) {
      expect(
        hover,
        `★★★ hover 不得写「${tier}」—— identity 数字到等级的映射未取证，编了会误导用户升级错档`,
      ).not.toContain(tier)
    }
  })

  it('★★ 含 0 的模型不产候选', () => {
    expect(traeMemberOnlyCandidate([0, 5, 1, 2, 3, 100], 'x', isTraeMemberOnly)).toBeUndefined()
  })

  it('★★ undefined / 空 modelId 不产候选', () => {
    expect(traeMemberOnlyCandidate(undefined, 'x', isTraeMemberOnly)).toBeUndefined()
    expect(traeMemberOnlyCandidate([5], '', isTraeMemberOnly)).toBeUndefined()
  })

  it('★★ 是常驻属性，不是时间窗口活动', () => {
    const p = traeMemberOnlyCandidate([5], 'x', isTraeMemberOnly)
    expect(p!.timeDeclared).toBe(false)
    expect(p!.standingEligible).toBe(true)
  })
})

describe('★★★ 接线守卫（源码级）', () => {
  const SRC = readFileSync(resolve(process.cwd(), 'src/trae-adapter.ts'), 'utf8')
  const TRAE_SRC = readFileSync(resolve(process.cwd(), 'src/trae.ts'), 'utf8')

  it('★★★ 目录解析必须把 identityList 带进 TraeRemoteModel', () => {
    expect(TRAE_SRC, '★★★ readIdentityList 必须被调用并落进模型条目').toMatch(
      /identityList\s*=\s*readIdentityList\(entry\)/,
    )
    expect(TRAE_SRC, '★★ 必须以可选字段形式挂上').toMatch(/identityList === undefined \? \{\} : \{ identityList \}/)
  })

  it('★★★ 候选索引必须同时处理两类徽标', () => {
    expect(SRC, '★★★ traeMemberOnlyCandidate 必须接线').toContain('traeMemberOnlyCandidate(')
    expect(SRC, '★★ 必须传 isTraeMemberOnly 判据').toContain('isTraeMemberOnly')
  })

  it('★★★ 解除 member/subsidy 屏蔽（官方客户端会显示这类折扣）', () => {
    /**
     * ⚠️ 改前这里 `return undefined`，把 `off_peak_member_discount_18_9`（6 条）
     * 整支丢掉。而用户截图里 `DeepSeek-V4.1-Flash 闲时折扣 0.06x` **正常显示**，
     * 该模型正是这一支 ⇒ 屏蔽导致确定的信息缺失。
     */
    expect(
      TRAE_SRC,
      '★★★ 不得再把 member/subsidy 子键直接 return undefined',
    ).not.toMatch(/if \(subKey !== undefined && \/member\|subsidy\/i\.test\(subKey\)\) return undefined/)
  })
})
