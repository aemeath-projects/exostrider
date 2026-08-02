import { Type } from '@sinclair/typebox'
import { describe, expect, it } from 'vitest'

import {
  defineDomainEnvConfig,
  defineEnvConfig,
  EnvConfigError,
  resetEnvConfigCache,
  validateRegisteredEnvConfigs,
} from '../../../src/config'

describe('defineEnvConfig', () => {
  const schema = Type.Object({
    HOST: Type.String({ default: 'localhost' }),
    PORT: Type.Integer({ default: 8080 }),
    DEBUG: Type.Boolean({ default: false }),
    REQUIRED_URL: Type.String(),
  })

  it('读取 env 并按 schema 强转类型', () => {
    const load = defineEnvConfig(schema, { name: 'Test' })
    const config = load({ PORT: '9000', DEBUG: 'true', REQUIRED_URL: 'postgres://x' })
    expect(config.PORT).toBe(9000)
    expect(config.DEBUG).toBe(true)
    expect(config.HOST).toBe('localhost')
  })

  it('未设置或空串时填默认值', () => {
    const load = defineEnvConfig(schema, { name: 'Test' })
    const config = load({ PORT: '', REQUIRED_URL: 'postgres://x' })
    expect(config.PORT).toBe(8080)
  })

  it('缺必填项时抛 EnvConfigError，信息含配置名与字段路径', () => {
    const load = defineEnvConfig(schema, { name: 'MyDomain' })
    expect(() => load({})).toThrow(EnvConfigError)
    expect(() => load({})).toThrow(/MyDomain 配置校验失败/)
    expect(() => load({})).toThrow(/REQUIRED_URL/)
  })

  it('postProcess 在校验通过后执行，返回值被冻结', () => {
    const load = defineEnvConfig(schema, {
      name: 'Test',
      postProcess: (c) => ({ ...c, HOST: c.HOST.toUpperCase() }),
    })
    const config = load({ REQUIRED_URL: 'postgres://x', HOST: 'abc' })
    expect(config.HOST).toBe('ABC')
    expect(Object.isFrozen(config)).toBe(true)
  })
})

describe('defineDomainEnvConfig', () => {
  const schemaA = Type.Object({ DOMAIN_A_VALUE: Type.String({ default: 'a' }) })
  const schemaB = Type.Object({ DOMAIN_B_VALUE: Type.String({ default: 'b' }) })

  it('首次调用加载并缓存，后续调用复用冻结实例', () => {
    const getA = defineDomainEnvConfig('test-cache-a', schemaA)
    const first = getA()
    const second = getA()
    expect(first).toBe(second)
    expect(Object.isFrozen(first)).toBe(true)
  })

  it('同 namespace 同 schema 重复定义是幂等的，共享缓存', () => {
    const get1 = defineDomainEnvConfig('test-idem', schemaA)
    const get2 = defineDomainEnvConfig('test-idem', schemaA)
    expect(get1()).toBe(get2())
  })

  it('同 namespace 不同 schema 注册时立即抛冲突错误', () => {
    defineDomainEnvConfig('test-conflict', schemaA)
    expect(() => defineDomainEnvConfig('test-conflict', schemaB)).toThrow(EnvConfigError)
    expect(() => defineDomainEnvConfig('test-conflict', schemaB)).toThrow(/namespace 冲突/)
  })

  it('resetEnvConfigCache 后下次访问重新加载', () => {
    const ns = 'test-reset'
    const schema = Type.Object({ TEST_RESET_FLAG: Type.String({ default: 'before' }) })
    const get = defineDomainEnvConfig(ns, schema)

    const prev = process.env.TEST_RESET_FLAG
    process.env.TEST_RESET_FLAG = 'first'
    try {
      expect(get().TEST_RESET_FLAG).toBe('first')
      // 缓存期间 env 变更不生效
      process.env.TEST_RESET_FLAG = 'second'
      expect(get().TEST_RESET_FLAG).toBe('first')
      // 重置后重新加载
      resetEnvConfigCache(ns)
      expect(get().TEST_RESET_FLAG).toBe('second')
    } finally {
      if (prev === undefined) Reflect.deleteProperty(process.env, 'TEST_RESET_FLAG')
      else process.env.TEST_RESET_FLAG = prev
      resetEnvConfigCache(ns)
    }
  })

  it('resetEnvConfigCache 不带参数时清空全部 namespace 缓存', () => {
    const ns1 = 'test-reset-all-1'
    const ns2 = 'test-reset-all-2'
    const get1 = defineDomainEnvConfig(
      ns1,
      Type.Object({ RESET_ALL_VALUE_1: Type.String({ default: 'd1' }) }),
    )
    const get2 = defineDomainEnvConfig(
      ns2,
      Type.Object({ RESET_ALL_VALUE_2: Type.String({ default: 'd2' }) }),
    )

    const prev1 = process.env.RESET_ALL_VALUE_1
    const prev2 = process.env.RESET_ALL_VALUE_2
    process.env.RESET_ALL_VALUE_1 = 'v1-first'
    process.env.RESET_ALL_VALUE_2 = 'v2-first'
    try {
      expect(get1().RESET_ALL_VALUE_1).toBe('v1-first')
      expect(get2().RESET_ALL_VALUE_2).toBe('v2-first')
      // 缓存期间 env 变更不生效
      process.env.RESET_ALL_VALUE_1 = 'v1-second'
      process.env.RESET_ALL_VALUE_2 = 'v2-second'
      expect(get1().RESET_ALL_VALUE_1).toBe('v1-first')
      // 不带参数 → 全部 namespace 缓存被清空并重新加载
      resetEnvConfigCache()
      expect(get1().RESET_ALL_VALUE_1).toBe('v1-second')
      expect(get2().RESET_ALL_VALUE_2).toBe('v2-second')
    } finally {
      if (prev1 === undefined) Reflect.deleteProperty(process.env, 'RESET_ALL_VALUE_1')
      else process.env.RESET_ALL_VALUE_1 = prev1
      if (prev2 === undefined) Reflect.deleteProperty(process.env, 'RESET_ALL_VALUE_2')
      else process.env.RESET_ALL_VALUE_2 = prev2
      resetEnvConfigCache(ns1)
      resetEnvConfigCache(ns2)
    }
  })

  it('resetEnvConfigCache 传入未注册 namespace 时静默无操作', () => {
    expect(() => resetEnvConfigCache('nonexistent-namespace')).not.toThrow()
  })

  it('validateRegisteredEnvConfigs 全部通过时不抛错并预热缓存', () => {
    const getB = defineDomainEnvConfig('test-validate-ok', schemaB)
    expect(() => validateRegisteredEnvConfigs()).not.toThrow()
    expect(getB().DOMAIN_B_VALUE).toBe('b')
  })

  it('validateRegisteredEnvConfigs 在任一 namespace 失败时抛错并列出 namespace', () => {
    defineDomainEnvConfig(
      'test-validate-fail',
      Type.Object({ DEFINITELY_MISSING_REQUIRED: Type.String() }),
    )
    expect(() => validateRegisteredEnvConfigs()).toThrow(/test-validate-fail/)
  })
})

describe('defineEnvConfig 边界', () => {
  it('布尔值按 truthy 集合强转：TRUE/Yes/1 → true，false/0/no → false', () => {
    const schema = Type.Object({ FLAG: Type.Boolean() })
    const load = defineEnvConfig(schema, { name: 'Bool' })
    expect(load({ FLAG: 'TRUE' }).FLAG).toBe(true)
    expect(load({ FLAG: 'Yes' }).FLAG).toBe(true)
    expect(load({ FLAG: '1' }).FLAG).toBe(true)
    expect(load({ FLAG: 'false' }).FLAG).toBe(false)
    expect(load({ FLAG: '0' }).FLAG).toBe(false)
    expect(load({ FLAG: 'no' }).FLAG).toBe(false)
    // 未识别值不属于 truthy 集合 → false
    expect(load({ FLAG: 'maybe' }).FLAG).toBe(false)
  })

  it('非法数字值不做隐式转换，交给校验器报错（含字段路径）', () => {
    const load = defineEnvConfig(Type.Object({ PORT: Type.Number() }), { name: 'Num' })
    expect(() => load({ PORT: 'abc' })).toThrow(EnvConfigError)
    expect(() => load({ PORT: 'abc' })).toThrow(/PORT/)
  })

  it('Type.Optional 字段未设置时不出现于结果中', () => {
    const load = defineEnvConfig(
      Type.Object({
        NAME: Type.Optional(Type.String()),
        REQUIRED: Type.String(),
      }),
      { name: 'Opt' },
    )
    const config = load({ REQUIRED: 'x' })
    expect(config.NAME).toBeUndefined()
  })

  it('省略 postProcess 时正常加载（无加工步骤）', () => {
    const load = defineEnvConfig(Type.Object({ ONLY: Type.String({ default: 'd' }) }), {
      name: 'NoPost',
    })
    expect(load({}).ONLY).toBe('d')
  })

  it('postProcess 可新增计算属性（isProduction 模式）', () => {
    const load = defineEnvConfig(
      Type.Object({ NODE_ENV: Type.String({ default: 'development' }) }),
      {
        name: 'Computed',
        postProcess: (c) => {
          Object.defineProperty(c, 'isProduction', {
            get: () => c.NODE_ENV === 'production',
            enumerable: true,
          })
          return c
        },
      },
    )
    expect((load({}) as unknown as { isProduction: boolean }).isProduction).toBe(false)
    expect(
      (load({ NODE_ENV: 'production' }) as unknown as { isProduction: boolean }).isProduction,
    ).toBe(true)
  })
})

describe('defineDomainEnvConfig 组合', () => {
  const schemaA = Type.Object({ DOMAIN_A_VALUE: Type.String({ default: 'a' }) })
  const schemaB = Type.Object({ DOMAIN_B_VALUE: Type.String({ default: 'b' }) })

  it('访问器与 postProcess 组合：首次加载加工并缓存', () => {
    const get = defineDomainEnvConfig(
      'test-combine',
      Type.Object({ VALUE: Type.String({ default: 'x' }) }),
      { postProcess: (c) => ({ ...c, VALUE: c.VALUE.toUpperCase() }) },
    )
    expect(get().VALUE).toBe('X')
    expect(get()).toBe(get())
  })

  it('resetEnvConfigCache 只清缓存，不解除 namespace 冲突', () => {
    const ns = 'test-conflict-after-reset'
    defineDomainEnvConfig(ns, schemaA)
    resetEnvConfigCache(ns)
    expect(() => defineDomainEnvConfig(ns, schemaB)).toThrow(EnvConfigError)
  })

  it('validateRegisteredEnvConfigs 混合场景：失败 namespace 抛错，成功 namespace 已完成缓存预热', () => {
    const getOk = defineDomainEnvConfig('test-validate-mixed-ok', schemaA)
    defineDomainEnvConfig('test-validate-mixed-fail', Type.Object({ MIXED_MISSING: Type.String() }))

    expect(() => validateRegisteredEnvConfigs()).toThrow(/test-validate-mixed-fail/)
    // 成功的 namespace 已被校验并预热缓存，直接返回冻结实例
    expect(getOk().DOMAIN_A_VALUE).toBe('a')
    expect(Object.isFrozen(getOk())).toBe(true)
  })

  it('多个 namespace 各自缓存互不串扰', () => {
    const getA = defineDomainEnvConfig('test-isolation-a', schemaA)
    const getB = defineDomainEnvConfig('test-isolation-b', schemaB)
    expect(getA().DOMAIN_A_VALUE).toBe('a')
    expect(getB().DOMAIN_B_VALUE).toBe('b')
    expect(getA()).toBe(getA())
    expect(getB()).toBe(getB())
    expect(getA()).not.toBe(getB())
  })
})

describe('defineEnvConfig 兜底分支', () => {
  it('schema type 非字符串（如 Union）时 coerce 原样返回原始值', () => {
    const load = defineEnvConfig(
      Type.Object({ VALUE: Type.Union([Type.String(), Type.Number()]) }),
      { name: 'Union' },
    )
    // Union schema 无顶层 type 字段 → schemaType 返回 undefined → coerce 走 default 原样返回
    expect(load({ VALUE: 'abc' }).VALUE).toBe('abc')
    expect(load({ VALUE: '42' }).VALUE).toBe('42')
  })

  it('validateRegisteredEnvConfigs 捕获非 Error 异常并格式化为字符串', () => {
    defineDomainEnvConfig(
      'test-validate-throw-non-error',
      Type.Object({ OK: Type.String({ default: 'x' }) }),
      {
        postProcess: () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error
          throw 'boom-non-error'
        },
      },
    )
    // err instanceof Error 为 false → 走 String(err) 分支
    expect(() => validateRegisteredEnvConfigs()).toThrow(/boom-non-error/)
  })
})
