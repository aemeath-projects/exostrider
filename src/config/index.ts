/**
 * 环境变量配置中心。
 *
 * 两层 API：
 *
 * - {@link defineEnvConfig}：把「读 env → 类型强转 → 填默认值 → 校验 → 加工 → 冻结」
 *   收敛成一个加载器工厂，零缓存，适合跨域基础设施配置（每次调用可注入自定义 env）。
 * - {@link defineDomainEnvConfig}：领域配置访问器。按 namespace 注册，首次访问时
 *   加载并缓存冻结实例，之后全进程共享；注册跟随 import 图，时序天然安全。
 *
 * 配置不走 DI：配置加载后即不可变、无生命周期，直接 import 访问器即可。
 */

import type { Static, TObject, TSchema } from '@sinclair/typebox'
import { TypeCompiler } from '@sinclair/typebox/compiler'
import { Default } from '@sinclair/typebox/value'

/** env 配置相关错误的统一异常类型（加载校验失败、namespace 冲突等）。 */
export class EnvConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EnvConfigError'
  }
}

/** 布尔型环境变量的 truthy 值集合。 */
const TRUTHY_VALUES: ReadonlySet<string> = new Set(['true', '1', 'yes'])

/** 取 schema 节点的 `type` 字段（TypeBox 的 JSON Schema 表示）。 */
function schemaType(schema: TSchema): string | undefined {
  const raw: unknown = (schema as { type?: unknown }).type
  return typeof raw === 'string' ? raw : undefined
}

/**
 * 按 schema 声明的类型把 env 字符串转成 JS 值。
 *
 * TypeBox 校验器期望正确的 JS 类型，而 process.env 全是 string。数字转换失败时
 * 原样返回字符串——让校验器给出带字段路径的报错，比在这里抛一句「不是数字」更有用。
 */
function coerce(schema: TSchema, raw: string): unknown {
  switch (schemaType(schema)) {
    case 'number':
    case 'integer': {
      const num = Number(raw)
      return Number.isFinite(num) ? num : raw
    }
    case 'boolean':
      return TRUTHY_VALUES.has(raw.toLowerCase())
    default:
      return raw
  }
}

/** {@link defineEnvConfig} 的选项。 */
export interface EnvConfigOptions<T> {
  /** 配置名，用于报错前缀（如 `name: 'Iris'` → "Iris 配置校验失败:"） */
  readonly name: string
  /**
   * 校验通过后的加工：URL 规范化、跨字段回退、计算属性等本配置专属规则。
   *
   * 收到的是可变副本，可直接改写后返回；返回值会被冻结。
   */
  readonly postProcess?: (config: T) => T
}

/**
 * 由 TypeBox schema 造一个 env 加载器。
 *
 * @param schema 配置项 schema，键名即环境变量名
 * @param opts 报错前缀与可选的后处理钩子
 * @returns `(env?) => Readonly<T>`，env 省略时读 `process.env`（测试可注入）
 */
export function defineEnvConfig<S extends TObject>(
  schema: S,
  opts: EnvConfigOptions<Static<S>>,
): (env?: Record<string, string | undefined>) => Readonly<Static<S>> {
  // 编译一次，加载器闭包复用（TypeCompiler.Compile 开销远高于单次 Check）
  const compiled = TypeCompiler.Compile(schema)
  const properties = schema.properties

  return function load(env: Record<string, string | undefined> = process.env): Readonly<Static<S>> {
    const raw: Record<string, unknown> = {}
    for (const [key, propSchema] of Object.entries(properties)) {
      const value = env[key]
      // 未设置或空串 → 跳过，让 Default() 填 schema 默认值。
      // 「空串有特殊语义」的字段（如 PERSISTENT_REDIS_URL 的空值回退）把该语义
      // 写进 schema 默认值即可，不需要在这里开特例
      if (value === undefined || value === '') continue
      raw[key] = coerce(propSchema, value)
    }

    const withDefaults = Default(schema, raw) as Static<S>

    if (!compiled.Check(withDefaults)) {
      const messages = [...compiled.Errors(withDefaults)].map((e) => `  - ${e.path}: ${e.message}`)
      throw new EnvConfigError(`${opts.name} 配置校验失败:\n${messages.join('\n')}`)
    }

    const processed = opts.postProcess?.({ ...withDefaults }) ?? withDefaults
    return Object.freeze(processed)
  }
}

/** 领域配置注册表条目。 */
interface DomainEnvEntry {
  /** 注册时的 schema 引用，用于冲突检测（同引用幂等，异引用冲突）。 */
  readonly schema: TObject
  /** 零缓存加载器。 */
  readonly load: () => Readonly<unknown>
  /** 缓存的冻结实例，首次访问后填充。 */
  cached?: Readonly<unknown>
}

/** 全局领域配置注册表（namespace → 条目）。 */
const domainEnvRegistry = new Map<string, DomainEnvEntry>()

/** {@link defineDomainEnvConfig} 的选项。 */
export interface DomainEnvConfigOptions<T> {
  /** 配置名，用于报错前缀；省略时使用 namespace。 */
  readonly name?: string
  /** 校验通过后的加工，同 {@link EnvConfigOptions.postProcess}。 */
  readonly postProcess?: (config: T) => T
}

/**
 * 定义一个领域 env 配置访问器。
 *
 * 返回零参函数：首次调用时加载 + 校验 + 冻结并缓存，之后直接返回缓存实例。
 * 同一 namespace 重复定义（同模块重复 import）是幂等的；
 * 不同模块用同一 namespace 注册不同 schema 时立即抛 {@link EnvConfigError}。
 *
 * @param namespace 领域配置命名空间（如 `'iris'`），进程内唯一
 * @param schema 配置项 schema，键名即环境变量名
 * @param opts 报错前缀与可选的后处理钩子
 */
export function defineDomainEnvConfig<S extends TObject>(
  namespace: string,
  schema: S,
  opts?: DomainEnvConfigOptions<Static<S>>,
): () => Readonly<Static<S>> {
  const existing = domainEnvRegistry.get(namespace)
  if (existing) {
    if (existing.schema !== schema) {
      throw new EnvConfigError(`领域配置 namespace 冲突: "${namespace}" 已注册不同的 schema`)
    }
    // 幂等返回：复用已注册条目的缓存
    return () => (existing.cached ??= existing.load()) as Readonly<Static<S>>
  }

  const load = defineEnvConfig(schema, {
    name: opts?.name ?? namespace,
    postProcess: opts?.postProcess,
  })
  const entry: DomainEnvEntry = { schema, load: () => load() }
  domainEnvRegistry.set(namespace, entry)

  return () => (entry.cached ??= entry.load()) as Readonly<Static<S>>
}

/**
 * 清空指定 namespace（或全部）的缓存，使下次访问重新加载。
 * 仅供测试使用——生产代码不应在运行期重载配置。
 */
export function resetEnvConfigCache(namespace?: string): void {
  if (namespace === undefined) {
    for (const entry of domainEnvRegistry.values()) entry.cached = undefined
    return
  }
  const entry = domainEnvRegistry.get(namespace)
  if (entry) entry.cached = undefined
}

/**
 * 立即校验所有已注册 namespace 的配置，任一失败即抛错（fail fast）。
 *
 * 供组合根在启动流程末尾调用：此时领域模块已被扫描加载、注册表完整，
 * 可在启动期一次性暴露所有配置错误，而非等到首次访问。
 * 校验成功的条目同时完成缓存预热。
 */
export function validateRegisteredEnvConfigs(): void {
  const failures: string[] = []
  for (const [namespace, entry] of domainEnvRegistry) {
    try {
      entry.cached ??= entry.load()
    } catch (err) {
      failures.push(`  - [${namespace}] ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (failures.length > 0) {
    throw new EnvConfigError(`领域配置校验失败:\n${failures.join('\n')}`)
  }
}
