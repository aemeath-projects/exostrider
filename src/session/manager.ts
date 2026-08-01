/**
 * SessionManager —— 全局会话管理器。
 *
 * 负责会话生命周期管理、消息路由、互斥检查和超时管理。
 *
 * 状态外置模型：会话状态（类型、当前步骤、已收集数据）存储于 SessionStore，
 * 是唯一事实源；进程内不保留会话状态。状态机实例含闭包无法序列化，
 * processMessage 时按记录中的 sessionType 从注册表重建会话实例与状态机，
 * restoreState 恢复到记录中的步骤后继续处理。
 *
 * 进程内仅保留两类易失附属物（均非会话状态）：
 * - 超时定时器句柄：属于「调度」而非「状态」，由启动会话的进程负责
 * - 最近一次交互的 SessionContext：供 onTimeout/onCancel 钩子在无入站事件时回复
 */

import type { Logger } from '../types'

import { type InteractiveSession, buildStatesFromDecorators } from './base'
import { getCancelCommands } from './config'
import type { SessionConfig } from './config'
import { SessionContext } from './context'
import { TimeoutMode } from './enums'
import { InMemoryLockProvider } from './lock'
import type { LockProvider } from './lock'
import { StateMachine } from './state-machine'
import { InMemorySessionStore } from './store'
import type { SessionRecord, SessionStore } from './store'
import { resolveTimeout } from './timeout'

/** NEVER 模式下锁与记录的 TTL（约 68 年，进程生命周期内不会自然过期）。 */
const NEVER_MODE_LOCK_TTL_MS = 2_147_483_647_000

/** 会话重建工厂：按类型产出全新会话实例（闭包可捕获 DI 依赖）。 */
export type SessionFactory<TContext> = () => InteractiveSession<unknown, TContext>

/** start() 的启动结果。 */
export type SessionStartResult = 'started' | 'rejected'

/** 进程内保留的超时调度信息（属于调度而非状态，见文件顶部说明）。 */
interface ActiveTimers {
  readonly timeoutHandle?: ReturnType<typeof setTimeout>
  readonly warningHandle?: ReturnType<typeof setTimeout>
  /** 会话类型（onTimeout 钩子重建会话实例用）。 */
  readonly sessionType: string
}

/** SessionManager 构造选项。 */
export interface SessionManagerOptions<TContext> {
  /** 会话配置。 */
  readonly config: SessionConfig
  /** 会话状态存储，默认使用 InMemorySessionStore。 */
  readonly store?: SessionStore
  /** 锁提供者，默认使用 InMemoryLockProvider。 */
  readonly lockProvider?: LockProvider
  /** 从上下文提取会话 key 的函数。 */
  readonly keyExtractor: (ctx: TContext) => string
  /**
   * 从上下文构造回复函数的工厂。重建会话时（processMessage）SessionContext 的
   * reply 由它绑定到当前消息的上下文——回复自然落到用户最新一条消息上。
   * start() 显式传入的 replyFn 优先于本工厂。
   */
  readonly replyFactory?: (ctx: TContext) => (content: unknown) => Promise<void>
  /** 可选日志器。 */
  readonly logger?: Logger
}

/**
 * 泛型会话管理器。
 *
 * @template TContext 原始上下文类型（由宿主框架决定）
 */
export class SessionManager<TContext = unknown> {
  private readonly _store: SessionStore
  private readonly _lock: LockProvider
  private readonly _keyExtractor: (ctx: TContext) => string
  private readonly _replyFactory?: (ctx: TContext) => (content: unknown) => Promise<void>
  private readonly _config: SessionConfig
  private readonly _logger?: Logger
  private readonly _factories = new Map<string, SessionFactory<TContext>>()
  /** 进程内超时定时器（key → 句柄）。属于调度而非状态，见文件顶部说明。 */
  private readonly _timers = new Map<string, ActiveTimers>()
  /** 进程内最近一次交互的 SessionContext（key → ctx），仅供 onTimeout/onCancel 钩子使用。 */
  private readonly _contexts = new Map<string, SessionContext<TContext>>()

  constructor(options: SessionManagerOptions<TContext>) {
    this._config = options.config
    this._store = options.store ?? new InMemorySessionStore()
    this._lock = options.lockProvider ?? new InMemoryLockProvider()
    this._keyExtractor = options.keyExtractor
    this._replyFactory = options.replyFactory
    this._logger = options.logger
  }

  /**
   * 注册会话类型的重建工厂。
   *
   * 会话状态外置后，processMessage 需要按记录中的 sessionType 重建会话实例——
   * 工厂闭包可以捕获 DI 依赖，是比 new 构造函数更可靠的重建方式。
   * 同一 type 重复注册时后者覆盖前者。
   */
  registerSession(type: string, factory: SessionFactory<TContext>): void {
    this._factories.set(type, factory)
  }

  /**
   * 启动交互式会话。
   *
   * @param session 会话实例（其 sessionType 必须已通过 registerSession 注册）。
   * @param ctx 触发会话的原始上下文。
   * @param replyFn 向用户发送消息的函数（省略时使用构造选项的 replyFactory）。
   * @returns 'started' 表示已启动，'rejected' 表示同 key 已有活跃会话被拒绝。
   */
  async start(
    session: InteractiveSession<unknown, TContext>,
    ctx: TContext,
    replyFn?: (content: unknown) => Promise<void>,
  ): Promise<SessionStartResult> {
    const key = this._keyExtractor(ctx)
    const timeoutConfig = resolveTimeout(this._config.timeout)
    const ttlMs =
      timeoutConfig.mode === TimeoutMode.NEVER
        ? NEVER_MODE_LOCK_TTL_MS
        : timeoutConfig.duration * 1000

    if (!this._factories.has(session.sessionType)) {
      // 兜底：以构造函数自动注册。仅适用于无构造参数（无 DI 依赖）的会话；
      // 有依赖的会话必须在启动期显式 registerSession() 提供捕获依赖的工厂闭包，
      // 否则跨消息重建时会得到缺失依赖的实例。
      this._logger?.warn(
        `会话类型 '${session.sessionType}' 未显式注册重建工厂，回退到构造函数自动注册（不适用于有 DI 依赖的会话）`,
      )
      const ctor = session.constructor as new () => InteractiveSession<unknown, TContext>
      this._factories.set(session.sessionType, () => new ctor())
    }

    const acquired = await this._lock.acquire(key, ttlMs)
    if (!acquired) {
      this._logger?.warn(`会话 ${key} 已存在，拒绝重复启动`)
      return 'rejected'
    }

    const sessionCtx = this._buildContext(ctx, replyFn)

    // 构建状态列表（配置式优先，否则从装饰器 DSL 构建）
    let states = session.buildStates()
    if (states.length === 0) {
      states = buildStatesFromDecorators(session)
    }

    const stateMachine = new StateMachine<TContext>(states)

    try {
      await session.onStart?.(sessionCtx)
      await stateMachine.start(sessionCtx)
    } catch (err) {
      this._logger?.error(`会话 ${key} 启动异常`, err)
      await this._cleanup(key)
      throw err
    }

    const currentState = stateMachine.getCurrentState()
    /*
     * 类型收窄守卫（不可达）：持久化记录需要 string 状态 ID。start() 成功返回后
     * _currentState 必非 null——无状态可用时状态机已抛 StateMachineError（上面的
     * catch 已 cleanup 并重抛），自动转换只在既有状态间移动。故排除覆盖统计。
     */
    /* v8 ignore next 5 */
    if (currentState === null) {
      // 防御：状态机语义若变更为「start 内可直接 finished」，此处收尾而非写坏记录
      await this._cleanup(key)
      return 'started'
    }

    const record: SessionRecord = {
      sessionType: session.sessionType,
      currentState,
      // 会话参数（serializeParams）先写入，SessionContext.data 覆盖（动态数据优先）
      data: { ...session.serializeParams?.(), ...Object.fromEntries(sessionCtx.data) },
      expiresAt: Date.now() + ttlMs,
    }
    await this._store.set(key, record, ttlMs)
    this._contexts.set(key, sessionCtx)
    this._scheduleTimers(key, session.sessionType, timeoutConfig)

    return 'started'
  }

  /**
   * 将用户消息路由到活跃会话。
   *
   * 从 SessionStore 读取记录并即时重建会话实例与状态机，恢复步骤与数据后
   * 处理输入，再将新状态写回存储。
   *
   * @param ctx 原始上下文。
   * @param text 用户输入文本。
   * @returns true 表示消息已被消费，false 表示无活跃会话。
   */
  async processMessage(ctx: TContext, text: string): Promise<boolean> {
    const key = this._keyExtractor(ctx)
    const record = await this._store.get(key)
    if (record === undefined) return false

    // 检查是否为取消命令
    const cancelCmds = getCancelCommands(this._config)
    if (cancelCmds.has(text.trim())) {
      await this.cancel(key)
      return true
    }

    const rebuilt = this._rebuild(key, record, ctx)
    if (rebuilt === undefined) return true // 记录孤儿：工厂缺失，已清理，视为已消费

    const { session, sessionCtx, stateMachine } = rebuilt
    this._contexts.set(key, sessionCtx)

    try {
      const result = await stateMachine.processInput(sessionCtx, text)
      if (result.finished === true || stateMachine.isFinished) {
        try {
          await session.onFinish?.(sessionCtx, result.data)
        } catch (err) {
          this._logger?.error('onFinish 钩子异常', err)
        }
        await this._cleanup(key)
        return true
      }

      const currentState = stateMachine.getCurrentState()
      /*
       * 类型收窄守卫（不可达）：写回记录需要 string 状态 ID。processInput 把
       * _currentState 置 null 的唯一时机是 result.finished，而 isFinished 的定义
       * 就是「已启动且 _currentState === null」——那条路径已被上面的分支拦截。
       * 故排除覆盖统计。
       */
      /* v8 ignore next 4 */
      if (currentState === null) {
        await this._cleanup(key)
        return true
      }

      const remainingMs = record.expiresAt - Date.now()
      if (remainingMs <= 0) {
        await this._cleanup(key)
        return true
      }

      await this._store.set(
        key,
        {
          sessionType: record.sessionType,
          currentState,
          // 写回时保留会话参数：重建后的 session 已 restoreParams，serializeParams 仍可产出
          data: { ...session.serializeParams?.(), ...Object.fromEntries(sessionCtx.data) },
          expiresAt: record.expiresAt,
        },
        remainingMs,
      )
    } catch (err) {
      this._logger?.error(`会话 ${key} 处理输入异常`, err)
      try {
        await session.onError?.(sessionCtx, err instanceof Error ? err : new Error(String(err)))
      } catch {
        // 忽略 onError 本身的异常
      }
      await this._cleanup(key)
    }

    return true
  }

  /**
   * 取消指定会话。
   *
   * @param key 会话 key。
   */
  async cancel(key: string): Promise<void> {
    const record = await this._store.get(key)
    if (record === undefined) return

    // onCancel 需要会话实例与上下文：优先用进程内缓存的最近交互 ctx，
    // 没有缓存（如会话由其他进程启动）时跳过钩子直接清理
    const cachedCtx = this._contexts.get(key)
    if (cachedCtx !== undefined) {
      const factory = this._factories.get(record.sessionType)
      if (factory !== undefined) {
        const session = factory()
        session.restoreParams?.(record.data)
        try {
          await session.onCancel?.(cachedCtx)
        } catch (err) {
          this._logger?.error('onCancel 钩子异常', err)
        }
      }
    }
    await this._cleanup(key)
  }

  /**
   * 检查指定 key 是否有活跃会话。
   */
  async isActive(key: string): Promise<boolean> {
    return (await this._store.get(key)) !== undefined
  }

  /**
   * 以原始上下文查询是否存在活跃会话。
   *
   * 调用方不需要知道会话 key 的推导公式（keyExtractor 的唯一消费者），
   * 避免 key 公式在调用侧重复实现导致的不一致。
   */
  async isActiveFor(ctx: TContext): Promise<boolean> {
    return this.isActive(this._keyExtractor(ctx))
  }

  /**
   * 返回当前活跃会话数量。
   */
  async getActiveCount(): Promise<number> {
    return (await this._store.list()).length
  }

  /**
   * 取消所有活跃会话（用于优雅关闭）。
   */
  async cancelAll(): Promise<void> {
    const keys = await this._store.list()
    await Promise.allSettled(keys.map((k) => this.cancel(k)))
  }

  // 私有方法

  /** 构造 SessionContext：start 的 replyFn 优先，否则用 replyFactory 绑定当前 ctx。 */
  private _buildContext(
    ctx: TContext,
    replyFn?: (content: unknown) => Promise<void>,
  ): SessionContext<TContext> {
    const reply = replyFn ?? this._replyFactory?.(ctx)
    return new SessionContext<TContext>(ctx, reply === undefined ? {} : { reply })
  }

  /**
   * 按持久化记录重建会话实例、SessionContext 与状态机。
   * 工厂缺失（记录孤儿）时清理记录并返回 undefined。
   */
  private _rebuild(
    key: string,
    record: SessionRecord,
    ctx: TContext,
  ):
    | {
        session: InteractiveSession<unknown, TContext>
        sessionCtx: SessionContext<TContext>
        stateMachine: StateMachine<TContext>
      }
    | undefined {
    const factory = this._factories.get(record.sessionType)
    if (factory === undefined) {
      this._logger?.error(`会话 ${key} 的类型 '${record.sessionType}' 未注册重建工厂，记录已清理`)
      void this._cleanup(key)
      return undefined
    }

    const session = factory()
    // 先恢复会话参数（构造期业务参数），再载入动态数据
    session.restoreParams?.(record.data)
    const sessionCtx = this._buildContext(ctx)
    for (const [dataKey, value] of Object.entries(record.data)) {
      sessionCtx.data.set(dataKey, value)
    }

    let states = session.buildStates()
    if (states.length === 0) {
      states = buildStatesFromDecorators(session)
    }
    const stateMachine = new StateMachine<TContext>(states)
    stateMachine.restoreState(record.currentState)

    return { session, sessionCtx, stateMachine }
  }

  /** 调度超时警告与超时终止定时器（仅启动会话的进程负责）。 */
  private _scheduleTimers(
    key: string,
    sessionType: string,
    timeoutConfig: ReturnType<typeof resolveTimeout>,
  ): void {
    if (timeoutConfig.mode === TimeoutMode.NEVER) return

    let warningHandle: ReturnType<typeof setTimeout> | undefined

    // NOTIFY 模式下，提前 warningBefore 秒发出警告（warningBefore <= 0 时不调度）
    if (
      timeoutConfig.mode === TimeoutMode.NOTIFY &&
      timeoutConfig.warningBefore > 0 &&
      timeoutConfig.warningBefore < timeoutConfig.duration
    ) {
      const warningDelayMs = (timeoutConfig.duration - timeoutConfig.warningBefore) * 1000
      warningHandle = setTimeout(() => {
        void (async () => {
          const cachedCtx = this._contexts.get(key)
          if (cachedCtx === undefined) return
          try {
            await cachedCtx.reply(
              timeoutConfig.warningMessage.replace(
                '{remaining}',
                String(timeoutConfig.warningBefore),
              ),
            )
          } catch (err) {
            this._logger?.error('超时警告发送异常', err)
          }
        })()
      }, warningDelayMs)
    }

    const timeoutMs = timeoutConfig.duration * 1000
    const timeoutHandle = setTimeout(() => {
      // setTimeout 回调是同步的，IIFE 内部有完整 try/catch/finally，Promise 拒绝不会逃逸，void 安全
      void (async () => {
        // 不读 store 判断活跃性：定时器在 _cleanup 中会被清除，回调能触发即说明
        // 会话未被清理。store 记录的 TTL 与定时器同一截止时刻，读 store 会与此处竞争。
        if (!this._timers.has(key)) return
        const cachedCtx = this._contexts.get(key)
        try {
          if (cachedCtx !== undefined) {
            if (timeoutConfig.mode === TimeoutMode.NOTIFY) {
              await cachedCtx.reply(timeoutConfig.timeoutMessage)
            }
            const factory = this._factories.get(sessionType)
            if (factory !== undefined) {
              await factory().onTimeout?.(cachedCtx)
            }
          }
        } catch (err) {
          this._logger?.error('onTimeout 钩子异常', err)
        } finally {
          await this._cleanup(key)
        }
      })()
    }, timeoutMs)

    this._timers.set(key, { timeoutHandle, warningHandle, sessionType })
  }

  /**
   * 清理会话资源：清除定时器、删除存储记录、释放锁、移除进程内缓存。
   *
   * @param key - 会话 key
   */
  private async _cleanup(key: string): Promise<void> {
    const timers = this._timers.get(key)
    if (timers !== undefined) {
      if (timers.timeoutHandle !== undefined) clearTimeout(timers.timeoutHandle)
      if (timers.warningHandle !== undefined) clearTimeout(timers.warningHandle)
      this._timers.delete(key)
    }
    this._contexts.delete(key)
    await this._store.delete(key)
    await this._lock.release(key)
  }
}
