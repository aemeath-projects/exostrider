import { describe, it, expect, vi, afterEach } from 'vitest'

import {
  InMemorySessionStore,
  InteractiveSession,
  SessionManager,
  STATE_META_KEY,
  INPUT_META_KEY,
  EXIT_META_KEY,
  TimeoutMode,
} from '../../../src/session'
import type { SessionContext, SessionStore, StateDefinition } from '../../../src/session'

/** 简单的测试会话，onInput 触发 finished。 */
class SimpleFinishSession extends InteractiveSession {
  readonly sessionType = 'simplefinishsession'
  override buildStates(): StateDefinition[] {
    return [
      {
        id: 'start',
        onInput: async (_ctx, input) => {
          if (input === 'done') return { finished: true }
          return {}
        },
      },
    ]
  }
}

/** 从不结束的会话（等待取消）。 */
class NeverEndSession extends InteractiveSession {
  readonly sessionType = 'neverendsession'
  override buildStates(): StateDefinition[] {
    return [{ id: 'waiting' }]
  }
}

const makeManager = (timeoutSeconds = 30) =>
  new SessionManager<string>({
    config: { timeout: timeoutSeconds },
    keyExtractor: (ctx: string) => ctx,
  })

describe('SessionManager', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  describe('start() & isActive()', () => {
    it('start 后 isActive 返回 true', async () => {
      const manager = makeManager()
      await manager.start(new SimpleFinishSession(), 'user:1')
      expect(await manager.isActive('user:1')).toBe(true)
    })

    it('start 后会话数量增加', async () => {
      const manager = makeManager()
      expect(await manager.getActiveCount()).toBe(0)
      await manager.start(new SimpleFinishSession(), 'user:1')
      expect(await manager.getActiveCount()).toBe(1)
    })

    it('相同 key 二次 start 被锁阻止（仍只有一个活跃会话）', async () => {
      const manager = makeManager()
      await manager.start(new SimpleFinishSession(), 'user:1')
      // 第二次 start 同一 key，锁未释放，应被静默拒绝
      await manager.start(new SimpleFinishSession(), 'user:1')
      expect(await manager.getActiveCount()).toBe(1)
    })

    it('不同 key 可并发启动多个会话', async () => {
      const manager = makeManager()
      await manager.start(new SimpleFinishSession(), 'user:1')
      await manager.start(new SimpleFinishSession(), 'user:2')
      expect(await manager.getActiveCount()).toBe(2)
    })

    it('start 时调用 onStart 钩子', async () => {
      const onStart = vi.fn().mockResolvedValue(undefined)
      class HookSession extends InteractiveSession {
        readonly sessionType = 'hooksession'
        override buildStates(): StateDefinition[] {
          return [{ id: 'start' }]
        }
        override async onStart(ctx: SessionContext): Promise<void> {
          onStart(ctx)
        }
      }
      const manager = makeManager()
      await manager.start(new HookSession(), 'user:1')
      expect(onStart).toHaveBeenCalledTimes(1)
    })

    it('InMemoryLockProvider 被默认使用（未传 lockProvider）', async () => {
      // 只要不抛错，且 start 后 isActive 正常，即说明默认锁正常工作
      const manager = makeManager()
      await manager.start(new NeverEndSession(), 'user:1')
      expect(await manager.isActive('user:1')).toBe(true)
    })

    it('keyExtractor 用于提取 key', async () => {
      interface Ctx {
        id: string
      }
      const manager = new SessionManager<Ctx>({
        config: { timeout: 30 },
        keyExtractor: (ctx) => ctx.id,
      })
      await manager.start(new NeverEndSession(), { id: 'custom-key' })
      expect(await manager.isActive('custom-key')).toBe(true)
    })
  })

  describe('processMessage()', () => {
    it('有活跃会话时 processMessage 返回 true', async () => {
      const manager = makeManager()
      await manager.start(new NeverEndSession(), 'user:1')
      const result = await manager.processMessage('user:1', 'hello')
      expect(result).toBe(true)
    })

    it('无活跃会话时 processMessage 返回 false', async () => {
      const manager = makeManager()
      const result = await manager.processMessage('user:1', 'hello')
      expect(result).toBe(false)
    })

    it('会话完成后 isActive 变为 false', async () => {
      const manager = makeManager()
      await manager.start(new SimpleFinishSession(), 'user:1')
      await manager.processMessage('user:1', 'done')
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('会话完成后 onFinish 被调用', async () => {
      const onFinish = vi.fn().mockResolvedValue(undefined)
      class FinishHookSession extends InteractiveSession {
        readonly sessionType = 'finishhooksession'
        override buildStates(): StateDefinition[] {
          return [
            {
              id: 'start',
              onInput: async () => ({ finished: true, data: { result: 42 } }),
            },
          ]
        }
        override async onFinish(_ctx: SessionContext, _data: unknown): Promise<void> {
          onFinish(_data)
        }
      }
      const manager = makeManager()
      await manager.start(new FinishHookSession(), 'user:1')
      await manager.processMessage('user:1', 'finish')
      expect(onFinish).toHaveBeenCalledTimes(1)
    })

    it('取消命令触发 cancel', async () => {
      const onCancel = vi.fn().mockResolvedValue(undefined)
      class CancelHookSession extends InteractiveSession {
        readonly sessionType = 'cancelhooksession'
        override buildStates(): StateDefinition[] {
          return [{ id: 'waiting' }]
        }
        override async onCancel(_ctx: SessionContext): Promise<void> {
          onCancel()
        }
      }
      const manager = makeManager()
      await manager.start(new CancelHookSession(), 'user:1')
      await manager.processMessage('user:1', '/取消')
      expect(onCancel).toHaveBeenCalled()
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('onInput 抛出非 Error 对象时也调用 onError 并传入 Error 实例', async () => {
      const onError = vi.fn().mockResolvedValue(undefined)
      class NonErrorThrowSession extends InteractiveSession {
        readonly sessionType = 'nonerrorthrowsession'
        override buildStates(): StateDefinition[] {
          return [
            {
              id: 'start',
              onInput: async () => {
                // eslint-disable-next-line @typescript-eslint/only-throw-error
                throw 'string error'
              },
            },
          ]
        }
        override async onError(_ctx: SessionContext, err: Error): Promise<void> {
          onError(err)
        }
      }
      const manager = makeManager()
      await manager.start(new NonErrorThrowSession(), 'user:1')
      await manager.processMessage('user:1', 'trigger')
      expect(onError).toHaveBeenCalledWith(expect.any(Error))
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('自定义取消命令被识别', async () => {
      const onCancel = vi.fn().mockResolvedValue(undefined)
      class CancelHookSession extends InteractiveSession {
        readonly sessionType = 'cancelhooksession'
        override buildStates(): StateDefinition[] {
          return [{ id: 'waiting' }]
        }
        override async onCancel(_ctx: SessionContext): Promise<void> {
          onCancel()
        }
      }
      const manager = new SessionManager<string>({
        config: { timeout: 30, cancelCommands: ['/quit'] },
        keyExtractor: (ctx) => ctx,
      })
      await manager.start(new CancelHookSession(), 'user:1')
      await manager.processMessage('user:1', '/quit')
      expect(onCancel).toHaveBeenCalled()
    })
  })

  describe('cancel()', () => {
    it('cancel 后 isActive 返回 false', async () => {
      const manager = makeManager()
      await manager.start(new NeverEndSession(), 'user:1')
      await manager.cancel('user:1')
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('cancel 调用 onCancel 钩子', async () => {
      const onCancel = vi.fn().mockResolvedValue(undefined)
      class CancelSession extends InteractiveSession {
        readonly sessionType = 'cancelsession'
        override buildStates(): StateDefinition[] {
          return [{ id: 'waiting' }]
        }
        override async onCancel(_ctx: SessionContext): Promise<void> {
          onCancel()
        }
      }
      const manager = makeManager()
      await manager.start(new CancelSession(), 'user:1')
      await manager.cancel('user:1')
      expect(onCancel).toHaveBeenCalledTimes(1)
    })

    it('cancel 不存在的 key 不报错', async () => {
      const manager = makeManager()
      await expect(manager.cancel('nonexistent')).resolves.toBeUndefined()
    })

    it('cancel 时 onCancel 钩子抛出后 logger.error 被调用且会话仍被清理', async () => {
      const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        fatal: vi.fn(),
      }
      class ThrowingCancelSession extends InteractiveSession {
        readonly sessionType = 'throwingcancelsession'
        override buildStates(): StateDefinition[] {
          return [{ id: 'waiting' }]
        }
        override async onCancel(_ctx: SessionContext): Promise<void> {
          throw new Error('onCancel failed')
        }
      }
      const manager = new SessionManager<string>({
        config: { timeout: 30 },
        keyExtractor: (ctx) => ctx,
        logger,
      })
      await manager.start(new ThrowingCancelSession(), 'user:1')
      await manager.cancel('user:1')
      expect(logger.error).toHaveBeenCalled()
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('cancel 后锁被释放，可以重新 start', async () => {
      const manager = makeManager()
      await manager.start(new NeverEndSession(), 'user:1')
      await manager.cancel('user:1')
      // 锁已释放，应该可以重新 start
      await manager.start(new NeverEndSession(), 'user:1')
      expect(await manager.isActive('user:1')).toBe(true)
    })

    it('cancel 无进程内缓存的会话（由其他进程启动）时跳过 onCancel 钩子但仍清理', async () => {
      const onCancel = vi.fn()
      const store = new InMemorySessionStore()
      const manager = new SessionManager<string>({
        config: { timeout: 30 },
        keyExtractor: (ctx: string) => ctx,
        store,
      })
      // 模拟「会话由其他进程启动」：直接向 store 写入记录，本进程无 ctx 缓存与工厂
      await store.set(
        'user:1',
        {
          sessionType: 'otherprocesssession',
          currentState: 'waiting',
          data: {},
          expiresAt: Date.now() + 60_000,
        },
        60_000,
      )

      await manager.cancel('user:1')

      // 无 ctx 缓存 → 跳过 onCancel 钩子，但记录与锁仍被清理
      expect(onCancel).not.toHaveBeenCalled()
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('cancel 时缓存 ctx 存在但重建工厂缺失时跳过 onCancel 钩子', async () => {
      const onCancel = vi.fn().mockResolvedValue(undefined)
      class NoFactoryCancelSession extends InteractiveSession {
        readonly sessionType = 'nofactorycancelsession'
        override buildStates(): StateDefinition[] {
          return [{ id: 'waiting' }]
        }
        override async onCancel(_ctx: SessionContext): Promise<void> {
          onCancel()
        }
      }
      const manager = makeManager()
      await manager.start(new NoFactoryCancelSession(), 'user:1')

      // 模拟「工厂仅存在于启动它的进程」：抹掉本进程工厂注册，ctx 缓存仍在
      ;(manager as unknown as { _factories: Map<string, unknown> })._factories.clear()

      await manager.cancel('user:1')

      // ctx 有缓存但工厂缺失 → 跳过 onCancel，会话仍被清理
      expect(onCancel).not.toHaveBeenCalled()
      expect(await manager.isActive('user:1')).toBe(false)
    })
  })

  describe('超时机制', () => {
    it('超时后 onTimeout 被调用，会话结束', async () => {
      vi.useFakeTimers()
      const onTimeout = vi.fn().mockResolvedValue(undefined)

      class TimeoutSession extends InteractiveSession {
        readonly sessionType = 'timeoutsession'
        override buildStates(): StateDefinition[] {
          return [{ id: 'waiting' }]
        }
        override async onTimeout(_ctx: SessionContext): Promise<void> {
          onTimeout()
        }
      }

      const manager = makeManager(5) // 5 秒超时
      await manager.start(new TimeoutSession(), 'user:1')
      expect(await manager.isActive('user:1')).toBe(true)

      // 推进时间超过超时
      await vi.advanceTimersByTimeAsync(5500)

      expect(onTimeout).toHaveBeenCalled()
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('超时后锁被释放', async () => {
      vi.useFakeTimers()

      const manager = makeManager(2) // 2 秒超时
      await manager.start(new NeverEndSession(), 'user:1')

      await vi.advanceTimersByTimeAsync(2500)

      expect(await manager.isActive('user:1')).toBe(false)
      // 锁已释放，可以重新 start
      await manager.start(new NeverEndSession(), 'user:1')
      expect(await manager.isActive('user:1')).toBe(true)
    })

    it('超时触发时若重建工厂缺失则跳过 onTimeout 钩子但仍清理', async () => {
      vi.useFakeTimers()
      const onTimeout = vi.fn().mockResolvedValue(undefined)

      class NoFactoryTimeoutSession extends InteractiveSession<void, string> {
        readonly sessionType = 'nofactorytimeoutsession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'waiting' }]
        }
        override async onTimeout(_ctx: SessionContext<string>): Promise<void> {
          onTimeout()
        }
      }

      const manager = new SessionManager<string>({
        config: { timeout: 2 },
        keyExtractor: (ctx: string) => ctx,
      })
      await manager.start(new NoFactoryTimeoutSession(), 'user:1')

      // 模拟「工厂仅存在于启动它的进程」：抹掉本进程工厂注册，ctx 缓存仍在
      ;(manager as unknown as { _factories: Map<string, unknown> })._factories.clear()

      await vi.advanceTimersByTimeAsync(2500)

      // ctx 有缓存但工厂缺失 → 跳过 onTimeout，会话仍被清理
      expect(onTimeout).not.toHaveBeenCalled()
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('超时触发前手动 cancel，超时回调安全退出不崩溃', async () => {
      vi.useFakeTimers()
      const onTimeout = vi.fn().mockResolvedValue(undefined)

      class SafeTimeoutSession extends InteractiveSession {
        readonly sessionType = 'safetimeoutsession'
        override buildStates(): StateDefinition[] {
          return [{ id: 'waiting' }]
        }
        override async onTimeout(_ctx: SessionContext): Promise<void> {
          onTimeout()
        }
      }

      const manager = makeManager(5)
      await manager.start(new SafeTimeoutSession(), 'user:1')

      // 在超时前手动取消
      await manager.cancel('user:1')
      expect(await manager.isActive('user:1')).toBe(false)

      // 推进时间至超时之后 —— 不应崩溃，onTimeout 不被调用
      await vi.advanceTimersByTimeAsync(6000)
      expect(onTimeout).not.toHaveBeenCalled()
    })
  })

  describe('cancelAll()', () => {
    it('cancelAll 清理所有会话', async () => {
      const manager = makeManager()
      await manager.start(new NeverEndSession(), 'user:1')
      await manager.start(new NeverEndSession(), 'user:2')
      await manager.cancelAll()
      expect(await manager.getActiveCount()).toBe(0)
    })
  })

  describe('装饰器 DSL 路径 (buildStatesFromDecorators)', () => {
    it('未重写 buildStates 时从装饰器元数据构建状态', async () => {
      class DecoratedSession extends InteractiveSession {
        readonly sessionType = 'decorated_session'
      }

      // 模拟 @state('idle', { initial: true }) 装饰器效果 —— 方法必须挂到 prototype 上
      async function idleState(this: DecoratedSession) {}
      Object.assign(idleState, {
        [STATE_META_KEY as string]: { id: 'idle', initial: true },
      })

      // 模拟 @onInput('idle') 装饰器效果
      async function handleInput(this: DecoratedSession) {
        return { finished: true }
      }
      Object.assign(handleInput, {
        [INPUT_META_KEY as string]: { stateId: 'idle' },
      })

      // 模拟 @onExit('idle') 装饰器效果
      async function onExitState(this: DecoratedSession) {}
      Object.assign(onExitState, {
        [EXIT_META_KEY as string]: { stateId: 'idle' },
      })

      // 将方法挂到 prototype 上（模拟 @state / @onInput / @onExit 装饰器的效果）
      ;(DecoratedSession.prototype as unknown as Record<string, unknown>).idleState = idleState
      ;(DecoratedSession.prototype as unknown as Record<string, unknown>).handleInput = handleInput
      ;(DecoratedSession.prototype as unknown as Record<string, unknown>).onExitState = onExitState

      const manager = makeManager()
      await manager.start(new DecoratedSession(), 'dsl-user')
      expect(await manager.isActive('dsl-user')).toBe(true)

      // processMessage 应触发 finished（handleInput 返回 { finished: true }）
      await manager.processMessage('dsl-user', 'anything')
      expect(await manager.isActive('dsl-user')).toBe(false)
    })
  })

  describe('错误钩子异常处理', () => {
    it('onTimeout 抛出异常时 logger.error 被调用且会话仍被清理', async () => {
      vi.useFakeTimers()
      const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        fatal: vi.fn(),
      }

      class ThrowingTimeoutSession extends InteractiveSession {
        readonly sessionType = 'throwingtimeoutsession'
        override buildStates(): StateDefinition[] {
          return [{ id: 'waiting' }]
        }
        override async onTimeout(_ctx: SessionContext): Promise<void> {
          throw new Error('timeout error')
        }
      }

      const manager = new SessionManager<string>({
        config: { timeout: 1 },
        keyExtractor: (ctx) => ctx,
        logger,
      })
      await manager.start(new ThrowingTimeoutSession(), 'timeout-err')
      expect(await manager.isActive('timeout-err')).toBe(true)

      await vi.advanceTimersByTimeAsync(2000)

      expect(logger.error).toHaveBeenCalled()
      expect(await manager.isActive('timeout-err')).toBe(false)
    })

    it('onFinish 抛出异常时 logger.error 被调用且会话仍被清理', async () => {
      const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        fatal: vi.fn(),
      }

      class ThrowingFinishSession extends InteractiveSession {
        readonly sessionType = 'throwingfinishsession'
        override buildStates(): StateDefinition[] {
          return [{ id: 'start', onInput: async () => ({ finished: true }) }]
        }
        override async onFinish(_ctx: SessionContext, _data: unknown): Promise<void> {
          throw new Error('finish error')
        }
      }

      const manager = new SessionManager<string>({
        config: { timeout: 30 },
        keyExtractor: (ctx) => ctx,
        logger,
      })
      await manager.start(new ThrowingFinishSession(), 'finish-err')
      await manager.processMessage('finish-err', 'done')

      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('onFinish'),
        expect.any(Error),
      )
      expect(await manager.isActive('finish-err')).toBe(false)
    })

    it('onStart 抛出异常时 logger.error 被调用，会话被清理且异常向外传播', async () => {
      const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        fatal: vi.fn(),
      }

      class ThrowingStartSession extends InteractiveSession {
        readonly sessionType = 'throwingstartsession'
        override buildStates(): StateDefinition[] {
          return [{ id: 'start' }]
        }
        override async onStart(_ctx: SessionContext): Promise<void> {
          throw new Error('start error')
        }
      }

      const manager = new SessionManager<string>({
        config: { timeout: 30 },
        keyExtractor: (ctx) => ctx,
        logger,
      })

      await expect(manager.start(new ThrowingStartSession(), 'start-err')).rejects.toThrow(
        'start error',
      )

      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('启动异常'),
        expect.any(Error),
      )
      expect(await manager.isActive('start-err')).toBe(false)
    })

    it('stateMachine.start 抛出异常时 onError 被调用且会话被清理', async () => {
      const onError = vi.fn().mockResolvedValue(undefined)

      class ThrowingStateMachineSession extends InteractiveSession {
        readonly sessionType = 'throwingstatemachinesession'
        override buildStates(): StateDefinition[] {
          return [
            {
              id: 'start',
              onEnter: async () => {
                throw new Error('enter error')
              },
            },
          ]
        }
        override async onError(_ctx: SessionContext, err: Error): Promise<void> {
          onError(err)
        }
      }

      const manager = makeManager()
      await expect(manager.start(new ThrowingStateMachineSession(), 'sm-err')).rejects.toThrow(
        'enter error',
      )

      expect(await manager.isActive('sm-err')).toBe(false)
    })
  })

  describe('onError 钩子', () => {
    it('onInput 抛出异常时 onError 被调用且会话被清理', async () => {
      const onError = vi.fn().mockResolvedValue(undefined)

      class InputErrorSession extends InteractiveSession {
        readonly sessionType = 'inputerrorsession'
        override buildStates(): StateDefinition[] {
          return [
            {
              id: 'start',
              onInput: async () => {
                throw new Error('input error')
              },
            },
          ]
        }
        override async onError(_ctx: SessionContext, err: Error): Promise<void> {
          onError(err)
        }
      }

      const manager = makeManager()
      await manager.start(new InputErrorSession(), 'input-err')
      await manager.processMessage('input-err', 'boom')

      expect(onError).toHaveBeenCalledWith(expect.any(Error))
      expect(await manager.isActive('input-err')).toBe(false)
    })

    it('cancelAll 部分失败时不阻塞其他会话取消', async () => {
      const manager = makeManager()

      class ThrowCancelSession extends InteractiveSession {
        readonly sessionType = 'throwcancelsession'
        override buildStates(): StateDefinition[] {
          return [{ id: 'waiting' }]
        }
        override async onCancel(_ctx: SessionContext): Promise<void> {
          throw new Error('cancel error')
        }
      }

      await manager.start(new ThrowCancelSession(), 'fail-key')
      await manager.start(new NeverEndSession(), 'ok-key')

      await manager.cancelAll()

      expect(await manager.getActiveCount()).toBe(0)
    })
  })

  describe('NOTIFY 超时模式', () => {
    it('到达 warningBefore 时通过 ctx.reply 发送 warningMessage', async () => {
      vi.useFakeTimers()
      const replyFn = vi.fn().mockResolvedValue(undefined)

      class WaitSession extends InteractiveSession<void, string> {
        readonly sessionType = 'waitsession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'waiting' }]
        }
      }

      const manager = new SessionManager<string>({
        config: {
          timeout: {
            duration: 10,
            mode: TimeoutMode.NOTIFY,
            warningBefore: 4,
            timeoutMessage: '已超时',
            warningMessage: '还剩 {remaining} 秒',
          },
        },
        keyExtractor: (ctx: string) => ctx,
      })

      await manager.start(new WaitSession(), 'user:1', replyFn)

      // 10 - 4 = 6 秒后应触发警告
      await vi.advanceTimersByTimeAsync(6000)
      expect(replyFn).toHaveBeenCalledWith('还剩 4 秒')
      expect(await manager.isActive('user:1')).toBe(true) // 警告不结束会话
    })

    it('到达 duration 时通过 ctx.reply 发送 timeoutMessage 且会话结束', async () => {
      vi.useFakeTimers()
      const replyFn = vi.fn().mockResolvedValue(undefined)

      class WaitSession extends InteractiveSession<void, string> {
        readonly sessionType = 'waitsession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'waiting' }]
        }
      }

      const manager = new SessionManager<string>({
        config: {
          timeout: {
            duration: 5,
            mode: TimeoutMode.NOTIFY,
            warningBefore: 2,
            timeoutMessage: '会话已超时结束',
            warningMessage: '还剩 {remaining} 秒',
          },
        },
        keyExtractor: (ctx: string) => ctx,
      })

      await manager.start(new WaitSession(), 'user:1', replyFn)
      await vi.advanceTimersByTimeAsync(5500)

      expect(replyFn).toHaveBeenCalledWith('会话已超时结束')
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('会话在警告触发前正常结束，警告定时器被清理不再触发', async () => {
      vi.useFakeTimers()
      const replyFn = vi.fn().mockResolvedValue(undefined)

      class FinishSession extends InteractiveSession<void, string> {
        readonly sessionType = 'finishsession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'start', onInput: async () => ({ finished: true }) }]
        }
      }

      const manager = new SessionManager<string>({
        config: {
          timeout: {
            duration: 10,
            mode: TimeoutMode.NOTIFY,
            warningBefore: 4,
            timeoutMessage: '已超时',
            warningMessage: '还剩 {remaining} 秒',
          },
        },
        keyExtractor: (ctx: string) => ctx,
      })

      await manager.start(new FinishSession(), 'user:1', replyFn)
      await manager.processMessage('user:1', 'done')
      expect(await manager.isActive('user:1')).toBe(false)

      // 推进到原本警告应触发的时间点，不应再触发（会话已清理）
      replyFn.mockClear()
      await vi.advanceTimersByTimeAsync(10000)
      expect(replyFn).not.toHaveBeenCalled()
    })

    it('warningBefore 为 0 时不调度警告定时器，仍正常超时', async () => {
      vi.useFakeTimers()
      const replyFn = vi.fn().mockResolvedValue(undefined)

      class WaitSession extends InteractiveSession<void, string> {
        readonly sessionType = 'waitsession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'waiting' }]
        }
      }

      const manager = new SessionManager<string>({
        config: {
          timeout: {
            duration: 3,
            mode: TimeoutMode.NOTIFY,
            warningBefore: 0,
            timeoutMessage: '已超时',
            warningMessage: '还剩 {remaining} 秒',
          },
        },
        keyExtractor: (ctx: string) => ctx,
      })

      await manager.start(new WaitSession(), 'user:1', replyFn)
      await vi.advanceTimersByTimeAsync(3500)

      expect(replyFn).toHaveBeenCalledTimes(1)
      expect(replyFn).toHaveBeenCalledWith('已超时')
    })

    it('警告 reply 抛异常时 logger.error 被调用、会话仍活跃、后续超时流程正常', async () => {
      vi.useFakeTimers()
      const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        fatal: vi.fn(),
      }
      const replyFn = vi.fn().mockRejectedValue(new Error('reply boom'))

      class WarnErrSession extends InteractiveSession<void, string> {
        readonly sessionType = 'warnerrsession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'waiting' }]
        }
      }

      const manager = new SessionManager<string>({
        config: {
          timeout: {
            duration: 10,
            mode: TimeoutMode.NOTIFY,
            warningBefore: 4,
            timeoutMessage: '已超时',
            warningMessage: '还剩 {remaining} 秒',
          },
        },
        keyExtractor: (ctx: string) => ctx,
        logger,
      })

      await manager.start(new WarnErrSession(), 'user:1', replyFn)

      await vi.advanceTimersByTimeAsync(6000)
      expect(logger.error).toHaveBeenCalledWith('超时警告发送异常', expect.any(Error))
      expect(await manager.isActive('user:1')).toBe(true)

      await vi.advanceTimersByTimeAsync(4500)
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('NOTIFY 超时 reply 抛异常时 logger.error 记录 onTimeout 钩子异常、会话清理、锁释放可重启', async () => {
      vi.useFakeTimers()
      const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        fatal: vi.fn(),
      }
      const replyFn = vi.fn().mockRejectedValue(new Error('fail'))

      class TimeoutErrSession extends InteractiveSession<void, string> {
        readonly sessionType = 'timeouterrsession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'waiting' }]
        }
      }

      const manager = new SessionManager<string>({
        config: {
          timeout: {
            duration: 2,
            mode: TimeoutMode.NOTIFY,
            warningBefore: 0,
            timeoutMessage: '超时',
            warningMessage: '',
          },
        },
        keyExtractor: (ctx: string) => ctx,
        logger,
      })

      await manager.start(new TimeoutErrSession(), 'user:1', replyFn)
      await vi.advanceTimersByTimeAsync(2500)

      expect(logger.error).toHaveBeenCalledWith('onTimeout 钩子异常', expect.any(Error))
      expect(await manager.isActive('user:1')).toBe(false)

      await manager.start(new TimeoutErrSession(), 'user:1', replyFn)
      expect(await manager.isActive('user:1')).toBe(true)
    })

    it('warningBefore >= duration 时不调度警告定时器', async () => {
      vi.useFakeTimers()
      const replyFn = vi.fn().mockResolvedValue(undefined)

      class WaitSession extends InteractiveSession<void, string> {
        readonly sessionType = 'waitsession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'waiting' }]
        }
      }

      const manager = new SessionManager<string>({
        config: {
          timeout: {
            duration: 3,
            mode: TimeoutMode.NOTIFY,
            warningBefore: 5,
            timeoutMessage: '已超时',
            warningMessage: '不应发送',
          },
        },
        keyExtractor: (ctx: string) => ctx,
      })

      await manager.start(new WaitSession(), 'user:1', replyFn)
      await vi.advanceTimersByTimeAsync(3500)

      expect(replyFn).toHaveBeenCalledTimes(1)
      expect(replyFn).toHaveBeenCalledWith('已超时')
    })

    it('warningMessage 不含 {remaining} 占位符时原样发送', async () => {
      vi.useFakeTimers()
      const replyFn = vi.fn().mockResolvedValue(undefined)

      class WaitSession extends InteractiveSession<void, string> {
        readonly sessionType = 'waitsession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'waiting' }]
        }
      }

      const manager = new SessionManager<string>({
        config: {
          timeout: {
            duration: 10,
            mode: TimeoutMode.NOTIFY,
            warningBefore: 4,
            timeoutMessage: '已超时',
            warningMessage: '快超时了',
          },
        },
        keyExtractor: (ctx: string) => ctx,
      })

      await manager.start(new WaitSession(), 'user:1', replyFn)

      await vi.advanceTimersByTimeAsync(6000)
      expect(replyFn).toHaveBeenCalledWith('快超时了')
    })

    it('警告/超时定时器触发时若进程内 ctx 已不可得则安全跳过并清理', async () => {
      vi.useFakeTimers()
      const replyFn = vi.fn().mockResolvedValue(undefined)

      class WaitSession extends InteractiveSession<void, string> {
        readonly sessionType = 'waitsession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'waiting' }]
        }
      }

      const manager = new SessionManager<string>({
        config: {
          timeout: {
            duration: 10,
            mode: TimeoutMode.NOTIFY,
            warningBefore: 4,
            timeoutMessage: '已超时',
            warningMessage: '还剩 {remaining} 秒',
          },
        },
        keyExtractor: (ctx: string) => ctx,
      })

      await manager.start(new WaitSession(), 'user:1', replyFn)

      // 模拟竞态：进程内 ctx 缓存被清空（会话记录仍活跃、定时器仍挂起），
      // 定时器触发时拿不到 ctx 也应安全退出
      ;(manager as unknown as { _contexts: Map<string, unknown> })._contexts.clear()

      // 警告触发：无 ctx → 跳过警告发送
      await vi.advanceTimersByTimeAsync(6000)
      expect(replyFn).not.toHaveBeenCalled()
      expect(await manager.isActive('user:1')).toBe(true)

      // 超时触发：无 ctx → 跳过通知与 onTimeout，直接清理
      await vi.advanceTimersByTimeAsync(4500)
      expect(await manager.isActive('user:1')).toBe(false)
    })
  })

  describe('NEVER 超时模式', () => {
    it('mode 为 never 时，长时间推进定时器也不会触发 onTimeout 或结束会话', async () => {
      vi.useFakeTimers()
      const onTimeout = vi.fn().mockResolvedValue(undefined)

      class NeverSession extends InteractiveSession<void, string> {
        readonly sessionType = 'neversession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'waiting' }]
        }
        override async onTimeout(_ctx: SessionContext<string>): Promise<void> {
          onTimeout()
        }
      }

      const manager = new SessionManager<string>({
        config: {
          timeout: {
            duration: 5,
            mode: TimeoutMode.NEVER,
            warningBefore: 2,
            timeoutMessage: '不应发送',
            warningMessage: '不应发送',
          },
        },
        keyExtractor: (ctx: string) => ctx,
      })

      await manager.start(new NeverSession(), 'user:1')
      // 推进极长时间（远超 duration），会话应仍然活跃
      await vi.advanceTimersByTimeAsync(365 * 24 * 60 * 60 * 1000) // 一年
      expect(onTimeout).not.toHaveBeenCalled()
      expect(await manager.isActive('user:1')).toBe(true)
    })

    it('mode 为 never 的会话仍可被手动 cancel', async () => {
      const manager = new SessionManager<string>({
        config: {
          timeout: {
            duration: 5,
            mode: TimeoutMode.NEVER,
            warningBefore: 0,
            timeoutMessage: '',
            warningMessage: '',
          },
        },
        keyExtractor: (ctx: string) => ctx,
      })

      class NeverSession extends InteractiveSession<void, string> {
        readonly sessionType = 'neversession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'waiting' }]
        }
      }

      await manager.start(new NeverSession(), 'user:1')
      await manager.cancel('user:1')
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('NEVER 模式互斥：二次 start 被拒绝且 logger.warn 记录 "已存在"', async () => {
      const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        fatal: vi.fn(),
      }

      class NeverSession extends InteractiveSession<void, string> {
        readonly sessionType = 'neversession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'waiting' }]
        }
      }

      const manager = new SessionManager<string>({
        config: {
          timeout: {
            duration: 5,
            mode: TimeoutMode.NEVER,
            warningBefore: 2,
            timeoutMessage: '',
            warningMessage: '',
          },
        },
        keyExtractor: (ctx: string) => ctx,
        logger,
      })

      await manager.start(new NeverSession(), 'user:1')
      await manager.start(new NeverSession(), 'user:1')

      expect(await manager.getActiveCount()).toBe(1)
      expect(logger.warn).toHaveBeenCalled()
      expect(logger.warn.mock.calls.some((c) => String(c[0]).includes('已存在'))).toBe(true)

      await manager.cancel('user:1')
      await manager.start(new NeverSession(), 'user:1')
      expect(await manager.isActive('user:1')).toBe(true)
    })
  })

  describe('SILENT 超时模式', () => {
    it('显式 SILENT TimeoutConfig 对象与数字等效：不发送消息、onTimeout 调用、会话清理', async () => {
      vi.useFakeTimers()
      const replyFn = vi.fn().mockResolvedValue(undefined)
      const onTimeout = vi.fn().mockResolvedValue(undefined)

      class TimeoutSession extends InteractiveSession<void, string> {
        readonly sessionType = 'timeoutsession'
        override buildStates(): StateDefinition<string>[] {
          return [{ id: 'waiting' }]
        }
        override async onTimeout(_ctx: SessionContext<string>): Promise<void> {
          onTimeout()
        }
      }

      const manager = new SessionManager<string>({
        config: {
          timeout: {
            duration: 2,
            mode: TimeoutMode.SILENT,
            warningBefore: 1,
            timeoutMessage: '不应发送',
            warningMessage: '不应发送',
          },
        },
        keyExtractor: (ctx: string) => ctx,
      })

      await manager.start(new TimeoutSession(), 'user:1', replyFn)
      await vi.advanceTimersByTimeAsync(2500)

      expect(replyFn).not.toHaveBeenCalled()
      expect(onTimeout).toHaveBeenCalledTimes(1)
      expect(await manager.isActive('user:1')).toBe(false)
    })
  })

  // 会话状态外置：状态存于 SessionStore，进程内只留超时定时器句柄。
  // 这些分支是外置改造新增的边界路径。
  describe('状态外置：registerSession / isActiveFor / 边界分支', () => {
    it('registerSession 提供的工厂用于跨消息重建（可捕获 DI 依赖）', async () => {
      const seen: string[] = []
      class DepSession extends InteractiveSession {
        readonly sessionType = 'depsession'
        constructor(private readonly dep: string) {
          super()
        }
        override buildStates(): StateDefinition[] {
          return [
            {
              id: 'ask',
              onInput: async (_ctx, input) => {
                seen.push(`${this.dep}:${input}`)
                return { finished: true }
              },
            },
          ]
        }
      }

      const manager = makeManager()
      // 工厂闭包捕获依赖——重建实例仍持有 dep
      manager.registerSession('depsession', () => new DepSession('injected'))

      await manager.start(new DepSession('injected'), 'user:1')
      await manager.processMessage('user:1', 'hello')

      expect(seen).toEqual(['injected:hello'])
    })

    it('registerSession 同类型重复注册时后者覆盖前者', async () => {
      const calls: string[] = []
      class TagSession extends InteractiveSession {
        readonly sessionType = 'tagsession'
        constructor(private readonly tag: string) {
          super()
        }
        override buildStates(): StateDefinition[] {
          return [
            {
              id: 'ask',
              onInput: async () => {
                calls.push(this.tag)
                return { finished: true }
              },
            },
          ]
        }
      }

      const manager = makeManager()
      manager.registerSession('tagsession', () => new TagSession('first'))
      manager.registerSession('tagsession', () => new TagSession('second'))

      await manager.start(new TagSession('first'), 'user:1')
      await manager.processMessage('user:1', 'x')

      expect(calls).toEqual(['second'])
    })

    it('isActiveFor 经 keyExtractor 判活跃，调用方无需复制 key 公式', async () => {
      const manager = makeManager()

      expect(await manager.isActiveFor('user:1')).toBe(false)

      await manager.start(new NeverEndSession(), 'user:1')

      expect(await manager.isActiveFor('user:1')).toBe(true)
      expect(await manager.isActiveFor('user:2')).toBe(false)
    })

    it('isActiveFor 与 isActive 对同一 key 结论一致', async () => {
      const manager = makeManager()
      await manager.start(new NeverEndSession(), 'user:1')

      expect(await manager.isActiveFor('user:1')).toBe(await manager.isActive('user:1'))
    })

    it('无状态可用的会话在 start 阶段抛错并释放锁（不留下半活跃记录）', async () => {
      class NoStateSession extends InteractiveSession {
        readonly sessionType = 'nostatesession'
        override buildStates(): StateDefinition[] {
          return []
        }
      }

      const manager = makeManager()

      await expect(manager.start(new NoStateSession(), 'user:1')).rejects.toThrow(
        '状态机未注册任何状态',
      )
      // 启动异常已 _cleanup：无活跃记录，锁已释放
      expect(await manager.isActive('user:1')).toBe(false)
      expect(await manager.getActiveCount()).toBe(0)
    })

    it('存储记录的 sessionType 无对应工厂时清理记录并视为已消费', async () => {
      const error = vi.fn()
      const manager = new SessionManager<string>({
        config: { timeout: 30 },
        keyExtractor: (ctx: string) => ctx,
        logger: { error, warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
      })

      await manager.start(new NeverEndSession(), 'user:1')
      // 模拟「记录由其他进程写入、本进程无该类型工厂」：抹掉工厂注册
      ;(manager as unknown as { _factories: Map<string, unknown> })._factories.clear()

      // 消息被视为已消费（不落到常规 handler），孤儿记录被清理
      await expect(manager.processMessage('user:1', 'anything')).resolves.toBe(true)
      expect(error).toHaveBeenCalledWith(expect.stringContaining('未注册重建工厂'))
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('会话数据跨消息经存储往返保持（多步骤收集）', async () => {
      class TwoStepSession extends InteractiveSession {
        readonly sessionType = 'twostepsession'
        collected: Record<string, unknown> = {}
        override buildStates(): StateDefinition[] {
          return [
            {
              id: 'name',
              onInput: async (ctx, input) => {
                ctx.data.set('name', input)
                return { nextState: 'age' }
              },
            },
            {
              id: 'age',
              onInput: async (ctx, input) => {
                ctx.data.set('age', input)
                return { finished: true }
              },
            },
          ]
        }
        override async onFinish(ctx: SessionContext): Promise<void> {
          this.collected = Object.fromEntries(ctx.data)
        }
      }

      let last: TwoStepSession | undefined
      const manager = makeManager()
      manager.registerSession('twostepsession', () => {
        last = new TwoStepSession()
        return last
      })

      await manager.start(new TwoStepSession(), 'user:1')
      await manager.processMessage('user:1', 'Alice')
      await manager.processMessage('user:1', '30')

      // 第一步收集的 name 经存储往返后在第二步仍可见
      expect(last?.collected).toMatchObject({ name: 'Alice', age: '30' })
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('剩余 TTL 耗尽时不写回记录，会话按结束处理', async () => {
      vi.useFakeTimers()
      const manager = makeManager(2)
      manager.registerSession('neverendsession', () => new NeverEndSession())

      await manager.start(new NeverEndSession(), 'user:1')
      // 推进到超时之后：记录已过期，processMessage 读不到活跃记录
      await vi.advanceTimersByTimeAsync(2500)

      expect(await manager.processMessage('user:1', 'late')).toBe(false)
      expect(await manager.isActive('user:1')).toBe(false)
    })

    it('processMessage 时 store 返回 TTL 已耗尽的记录则清理并视为已消费', async () => {
      // 模拟时钟漂移/自定义 store：get 返回的 records 其 expiresAt 已过期，
      // 命中写回前的 `remainingMs <= 0` 防御分支
      class LapsingStore implements SessionStore {
        private _deleted = false
        async get() {
          return this._deleted
            ? undefined
            : {
                sessionType: 'neverendsession',
                currentState: 'waiting',
                data: {},
                expiresAt: Date.now() - 1000,
              }
        }
        async set() {}
        async delete() {
          this._deleted = true
        }
        async list() {
          return []
        }
      }

      const manager = new SessionManager<string>({
        config: { timeout: 30 },
        keyExtractor: (ctx: string) => ctx,
        store: new LapsingStore(),
      })
      manager.registerSession('neverendsession', () => new NeverEndSession())

      const result = await manager.processMessage('user:1', 'hello')

      expect(result).toBe(true)
      expect(await manager.isActive('user:1')).toBe(false)
    })
  })
})
