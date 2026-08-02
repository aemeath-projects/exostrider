import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createLogger, detectAnsiSupport, logBroadcaster, runWithTrace } from '../../../src/logger'

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '')

describe('createLogger', () => {
  it('使用默认选项创建 logger', () => {
    const log = createLogger()
    expect(log).toBeDefined()
    expect(typeof log.info).toBe('function')
  })

  it('应遵循 level 选项', () => {
    const log = createLogger({ level: 'warn' })
    expect(log.level).toBe('warn')
  })

  it('创建 json 格式 logger', () => {
    const log = createLogger({ format: 'json' })
    expect(log).toBeDefined()
  })

  it('创建 console 格式 logger', () => {
    const log = createLogger({ format: 'console' })
    expect(log).toBeDefined()
  })

  it('支持 redact 选项', () => {
    const log = createLogger({ redact: ['password', 'secret'] })
    expect(log).toBeDefined()
  })

  it('支持 base 字段', () => {
    const log = createLogger({ base: { app: 'test' } })
    expect(log).toBeDefined()
  })

  it('json 格式下广播日志条目', async () => {
    const received: unknown[] = []
    const listener = (entry: unknown) => received.push(entry)
    logBroadcaster.on('log', listener)

    const log = createLogger({ format: 'json', level: 'info' })
    log.info({ testKey: 'testVal' }, 'hello broadcast')

    // 等待异步写入完成
    await new Promise((r) => setTimeout(r, 50))

    logBroadcaster.off('log', listener)
    expect(received.length).toBeGreaterThan(0)
  })

  it('在 runWithTrace 上下文中记录日志时，自动附加 traceId 字段', async () => {
    const received: unknown[] = []
    const listener = (entry: unknown) => received.push(entry)
    logBroadcaster.on('log', listener)

    const log = createLogger({ format: 'json', level: 'info' })
    runWithTrace('trace-mixin-test', () => {
      log.info('within trace')
    })

    await new Promise((r) => setTimeout(r, 50))
    logBroadcaster.off('log', listener)

    const entry = received.find((e) => (e as { msg?: string }).msg === 'within trace') as
      { traceId?: string } | undefined
    expect(entry?.traceId).toBe('trace-mixin-test')
  })

  it('不在 trace 上下文中记录日志时，不附加 traceId 字段', async () => {
    const received: unknown[] = []
    const listener = (entry: unknown) => received.push(entry)
    logBroadcaster.on('log', listener)

    const log = createLogger({ format: 'json', level: 'info' })
    log.info('without trace')

    await new Promise((r) => setTimeout(r, 50))
    logBroadcaster.off('log', listener)

    const entry = received.find((e) => (e as { msg?: string }).msg === 'without trace') as
      { traceId?: string } | undefined
    expect(entry?.traceId).toBeUndefined()
  })

  it('console 格式输出自定义单行日志', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    const log = createLogger({ format: 'console', level: 'info', windowsCompat: false })
    log.info('hello console')

    await new Promise((r) => setTimeout(r, 50))
    spy.mockRestore()

    const output = Buffer.concat(writes).toString()
    // yyyy-MM-dd HH:mm:ss.SSS INFO  [] : hello console
    expect(output).toMatch(/^\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}:\d{2}\.\d{3}\s/)
    expect(output).toContain(': hello console')
    // 不含旧的 --- [main] 片段
    expect(output).not.toContain('---')
  })

  it('console 格式额外键值对同行展开、不换行', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    const log = createLogger({ format: 'console', level: 'info', windowsCompat: false })
    log.info({ key1: 'val1', key2: 42 }, 'with extras')

    await new Promise((r) => setTimeout(r, 50))
    spy.mockRestore()

    const output = stripAnsi(Buffer.concat(writes).toString())
    // 键值对应在消息之后、同一行内
    expect(output).toMatch(/with extras .*key1=val1.*key2=42/)
    // 不应换行拆分键值对
    expect(output.split('\n').length).toBeLessThanOrEqual(2) // 仅尾部 \n
  })

  it('console 格式不过滤标准字段，不泄漏为键值对', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    const log = createLogger({ format: 'console', level: 'info', windowsCompat: false })
    log.info({ module: 'shouldNotLeak', time: 999, level: 'secret' }, 'clean')

    await new Promise((r) => setTimeout(r, 50))
    spy.mockRestore()

    const output = Buffer.concat(writes).toString()
    // 标准字段不应该以 key=value 形式出现在尾部
    expect(output).not.toMatch(/\smodule=shouldNotLeak/)
    expect(output).not.toMatch(/\stime=999/)
    expect(output).not.toMatch(/\slevel=secret/)
  })

  it('console 格式 base 字段作为键值对展开', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    const log = createLogger({
      format: 'console',
      level: 'info',
      windowsCompat: false,
      base: { app: 'test' },
    })
    log.info('base check')

    await new Promise((r) => setTimeout(r, 50))
    spy.mockRestore()

    const output = stripAnsi(Buffer.concat(writes).toString())
    expect(output).toContain('app=test')
  })

  it('console 格式 object 值 JSON 序列化', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    const log = createLogger({ format: 'console', level: 'info', windowsCompat: false })
    log.info({ nested: { a: 1, b: 'two' } }, 'object val')

    await new Promise((r) => setTimeout(r, 50))
    spy.mockRestore()

    const output = stripAnsi(Buffer.concat(writes).toString())
    expect(output).toContain('nested={"a":1,"b":"two"}')
  })

  it('console 格式 null/undefined 值跳过不输出', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    const log = createLogger({ format: 'console', level: 'info', windowsCompat: false })
    log.info({ present: 'yes', missing: null, gone: undefined }, 'skip nulls')

    await new Promise((r) => setTimeout(r, 50))
    spy.mockRestore()

    const output = stripAnsi(Buffer.concat(writes).toString())
    expect(output).toContain('present=yes')
    expect(output).not.toMatch(/\smissing=null/)
    expect(output).not.toMatch(/\sgone=undefined/)
  })

  it('console 格式键值对 cyan/yellow 着色', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    // windowsCompat: false → colorize=true
    const log = createLogger({ format: 'console', level: 'info', windowsCompat: false })
    log.info({ colored: 'yes' }, 'kv color test')

    await new Promise((r) => setTimeout(r, 50))
    spy.mockRestore()

    const output = Buffer.concat(writes).toString()
    // key 用青色 \x1b[36m，value 用黄色 \x1b[33m
    expect(output).toContain('\x1b[36mcolored\x1b[0m=\x1b[33myes\x1b[0m')
  })

  it('console 格式在 runWithTrace 上下文中记录日志时，自动附加 traceId 字段', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    const log = createLogger({ format: 'console', level: 'info', windowsCompat: false })
    runWithTrace('trace-console-test', () => {
      log.info('console trace test')
    })

    await new Promise((r) => setTimeout(r, 50))
    spy.mockRestore()

    const output = stripAnsi(Buffer.concat(writes).toString())
    expect(output).toContain('traceId=trace-console-test')
  })

  it('console 格式不传消息时 msg 为空字符串', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    const log = createLogger({ format: 'console', level: 'info', windowsCompat: false })
    log.info({ key: 'val' })

    await new Promise((r) => setTimeout(r, 50))
    spy.mockRestore()

    const output = stripAnsi(Buffer.concat(writes).toString())
    // 没有消息体时 msg 输出为空字符串
    expect(output).toContain(' : ')
    expect(output).toContain('key=val')
  })

  it('console 格式 NO_COLOR + windowsCompat=true 时无 ANSI 转义输出', async () => {
    const prev = process.env.NO_COLOR
    process.env.NO_COLOR = '1'

    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    try {
      const log = createLogger({ format: 'console', level: 'info', windowsCompat: true })
      log.info({ foo: 'bar' }, 'no color')

      await new Promise((r) => setTimeout(r, 50))

      const output = Buffer.concat(writes).toString()
      // 不应包含 ANSI 转义序列
      expect(output).not.toContain('\x1b[')
      expect(output).toContain('no color')
      expect(output).toContain('foo=bar')
    } finally {
      spy.mockRestore()
      if (prev === undefined) {
        Reflect.deleteProperty(process.env, 'NO_COLOR')
      } else {
        process.env.NO_COLOR = prev
      }
    }
  })

  it('windowsCompat: true 在非 win32 平台跳过 chcp 兼容命令', () => {
    const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform')
    // 临时模拟非 Windows 平台：active 为 true 但 platform !== win32 → 跳过 chcp 分支
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    try {
      const log = createLogger({ format: 'console', level: 'info', windowsCompat: true })
      expect(log).toBeDefined()
      expect(typeof log.info).toBe('function')
    } finally {
      Object.defineProperty(process, 'platform', platformDesc ?? { value: 'win32' })
    }
  })

  it('console 格式 TRACE 级别无专属配色键时 colorize 兜底为空串', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    // 项目 LogLevel 类型不含 'trace'，但 pino 运行时支持：运行期切到 trace 级别即可产出 levelNum=10 记录。
    // TRACE 不在 LEVEL_COLORS 中：colorize=true 时 `LEVEL_COLORS[levelRaw] ?? ''` 走兜底空串。
    const log = createLogger({ format: 'console', level: 'info', windowsCompat: false })
    log.level = 'trace'
    log.trace('trace colorize test')

    await new Promise((r) => setTimeout(r, 50))
    spy.mockRestore()

    const output = Buffer.concat(writes).toString()
    expect(output).toContain('TRACE')
    expect(output).toContain(': trace colorize test')
  })
})

describe('broadcast 选项', () => {
  async function collectBroadcasts(
    write: (log: ReturnType<typeof createLogger>) => void,
    options: Parameters<typeof createLogger>[0],
  ): Promise<unknown[]> {
    const received: unknown[] = []
    const listener = (entry: unknown) => received.push(entry)
    logBroadcaster.on('log', listener)

    const log = createLogger({ level: 'info', windowsCompat: false, ...options })
    write(log)

    await new Promise((r) => setTimeout(r, 50))
    logBroadcaster.off('log', listener)
    return received
  }

  it('console 格式 + broadcast: true 时广播日志条目', async () => {
    const received = await collectBroadcasts((log) => log.info('console broadcast'), {
      format: 'console',
      broadcast: true,
    })
    expect(received.some((e) => (e as { msg?: string }).msg === 'console broadcast')).toBe(true)
  })

  it('console 格式省略 broadcast 时不广播（历史行为）', async () => {
    const received = await collectBroadcasts((log) => log.info('console silent'), {
      format: 'console',
    })
    expect(received.some((e) => (e as { msg?: string }).msg === 'console silent')).toBe(false)
  })

  it('json 格式 + broadcast: false 时不广播', async () => {
    const received = await collectBroadcasts((log) => log.info('json silent'), {
      format: 'json',
      broadcast: false,
    })
    expect(received.some((e) => (e as { msg?: string }).msg === 'json silent')).toBe(false)
  })

  it('json 格式省略 broadcast 时广播（历史行为）', async () => {
    const received = await collectBroadcasts((log) => log.info('json default broadcast'), {
      format: 'json',
    })
    expect(received.some((e) => (e as { msg?: string }).msg === 'json default broadcast')).toBe(
      true,
    )
  })

  it('console + broadcast: true 时 stdout 仍输出格式化行', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    const log = createLogger({
      format: 'console',
      level: 'info',
      windowsCompat: false,
      broadcast: true,
    })
    log.info('dual write')

    await new Promise((r) => setTimeout(r, 50))
    spy.mockRestore()

    expect(Buffer.concat(writes).toString()).toContain(': dual write')
  })

  it('console + broadcast: true 广播条目为完整 JSON 结构（非格式化行）', async () => {
    const received = await collectBroadcasts((log) => log.info('structured entry'), {
      format: 'console',
      broadcast: true,
    })
    const entry = received.find((e) => (e as { msg?: string }).msg === 'structured entry') as
      { level?: number; time?: number; msg?: string } | undefined
    expect(entry).toBeDefined()
    expect(typeof entry?.level).toBe('number')
    expect(typeof entry?.time).toBe('number')
    expect(entry?.msg).toBe('structured entry')
  })

  it('broadcast: true 时 redact 对广播条目同样生效（SSE 不泄漏敏感字段）', async () => {
    const received = await collectBroadcasts(
      (log) => log.info({ password: 'supersecret', user: 'x' }, 'redact broadcast'),
      { format: 'console', broadcast: true, redact: ['password'] },
    )
    const entry = received.find((e) => (e as { msg?: string }).msg === 'redact broadcast') as
      { password?: unknown; user?: string } | undefined
    expect(entry).toBeDefined()
    expect(entry?.password).not.toBe('supersecret')
    expect(entry?.user).toBe('x')
  })

  it('console + broadcast: true 在 trace 上下文中广播条目携带 traceId', async () => {
    const received: unknown[] = []
    const listener = (entry: unknown) => received.push(entry)
    logBroadcaster.on('log', listener)

    const log = createLogger({
      format: 'console',
      level: 'info',
      windowsCompat: false,
      broadcast: true,
    })
    runWithTrace('broadcast-trace', () => {
      log.info('trace broadcast')
    })

    await new Promise((r) => setTimeout(r, 50))
    logBroadcaster.off('log', listener)

    const entry = received.find((e) => (e as { msg?: string }).msg === 'trace broadcast') as
      { traceId?: string } | undefined
    expect(entry?.traceId).toBe('broadcast-trace')
  })

  it('console + broadcast: true 时 base 字段进入广播条目', async () => {
    const received = await collectBroadcasts((log) => log.info('base broadcast'), {
      format: 'console',
      broadcast: true,
      base: { app: 'test-app' },
    })
    const entry = received.find((e) => (e as { msg?: string }).msg === 'base broadcast') as
      { app?: string } | undefined
    expect(entry?.app).toBe('test-app')
  })

  it('json 格式 + broadcast: true 显式开启时广播', async () => {
    const received = await collectBroadcasts((log) => log.info('json explicit broadcast'), {
      format: 'json',
      broadcast: true,
    })
    expect(received.some((e) => (e as { msg?: string }).msg === 'json explicit broadcast')).toBe(
      true,
    )
  })

  it('console + broadcast: true + level: debug 时 stdout 输出 debug 格式化行', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    try {
      const log = createLogger({
        format: 'console',
        level: 'debug',
        windowsCompat: false,
        broadcast: true,
      })
      log.debug('console debug visible')
      log.info('console info visible')

      await new Promise((r) => setTimeout(r, 50))
      const output = stripAnsi(Buffer.concat(writes).toString())
      expect(output).toContain('DEBUG')
      expect(output).toContain(': console debug visible')
      expect(output).toContain('INFO')
      expect(output).toContain(': console info visible')
    } finally {
      spy.mockRestore()
    }
  })

  it('console + broadcast: true + level: debug 时广播收到 debug 条目', async () => {
    const received = await collectBroadcasts(
      (log) => {
        log.debug('console broadcast debug')
        log.info('console broadcast info')
      },
      { format: 'console', broadcast: true, level: 'debug' },
    )
    const msgs = received.map((e) => (e as { msg?: string }).msg)
    expect(msgs).toContain('console broadcast debug')
    expect(msgs).toContain('console broadcast info')
  })

  it('json 格式（默认广播）+ level: debug 时 stdout 与广播均收到 debug 条目', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })

    const received: unknown[] = []
    const listener = (entry: unknown) => received.push(entry)
    logBroadcaster.on('log', listener)
    try {
      const log = createLogger({ format: 'json', level: 'debug' })
      log.debug('json default-broadcast debug')

      await new Promise((r) => setTimeout(r, 50))
      // stdout：debug 行以 JSON 形式出现
      const stdoutText = Buffer.concat(writes).toString()
      expect(stdoutText).toContain('"msg":"json default-broadcast debug"')
      expect(stdoutText).toContain('"level":20')
      // 广播收到 debug 条目
      expect(
        received.some((e) => (e as { msg?: string }).msg === 'json default-broadcast debug'),
      ).toBe(true)
    } finally {
      logBroadcaster.off('log', listener)
      spy.mockRestore()
    }
  })

  it('level 过滤在 broadcast 双写下同样生效：warn 级别不出现在 debug 实例之上', async () => {
    const received = await collectBroadcasts(
      (log) => {
        log.debug('should appear')
        log.trace('should be filtered (trace < debug)')
      },
      { format: 'console', broadcast: true, level: 'debug' },
    )
    const msgs = received.map((e) => (e as { msg?: string }).msg)
    expect(msgs).toContain('should appear')
    expect(msgs).not.toContain('should be filtered (trace < debug)')
  })
})

describe('windowsCompat 选项', () => {
  it('windowsCompat: false 时正常创建 logger', () => {
    const log = createLogger({ format: 'console', windowsCompat: false })
    expect(log).toBeDefined()
    expect(typeof log.info).toBe('function')
  })

  it('windowsCompat: true 时正常创建 logger', () => {
    const log = createLogger({ format: 'console', windowsCompat: true })
    expect(log).toBeDefined()
    expect(typeof log.info).toBe('function')
  })

  it("windowsCompat: 'auto' 时正常创建 logger", () => {
    const log = createLogger({ format: 'console', windowsCompat: 'auto' })
    expect(log).toBeDefined()
    expect(typeof log.info).toBe('function')
  })

  it('windowsCompat 不影响 json 格式 logger', () => {
    const log = createLogger({ format: 'json', windowsCompat: false })
    expect(log).toBeDefined()
  })
})

describe('detectAnsiSupport', () => {
  const ENV_KEYS = ['NO_COLOR', 'TERM', 'FORCE_COLOR', 'WT_SESSION', 'TERM_PROGRAM'] as const
  let saved: Record<string, string | undefined>

  beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
    ENV_KEYS.forEach((k) => Reflect.deleteProperty(process.env, k))
  })

  afterEach(() => {
    ENV_KEYS.forEach((k) => {
      if (saved[k] === undefined) Reflect.deleteProperty(process.env, k)
      else process.env[k] = saved[k]
    })
  })

  it('NO_COLOR 设置时返回 false', () => {
    process.env.NO_COLOR = '1'
    expect(detectAnsiSupport()).toBe(false)
  })

  it('TERM=dumb 时返回 false', () => {
    process.env.TERM = 'dumb'
    expect(detectAnsiSupport()).toBe(false)
  })

  it('NO_COLOR 优先于 FORCE_COLOR', () => {
    process.env.NO_COLOR = '1'
    process.env.FORCE_COLOR = '1'
    expect(detectAnsiSupport()).toBe(false)
  })

  it('FORCE_COLOR 设置时返回 true', () => {
    process.env.FORCE_COLOR = '1'
    expect(detectAnsiSupport()).toBe(true)
  })

  it('WT_SESSION 设置时返回 true（Windows Terminal）', () => {
    process.env.WT_SESSION = 'session-id'
    expect(detectAnsiSupport()).toBe(true)
  })

  it('TERM_PROGRAM 设置时返回 true（VS Code / iTerm2）', () => {
    process.env.TERM_PROGRAM = 'vscode'
    expect(detectAnsiSupport()).toBe(true)
  })

  it('stdout.hasColors() 返回 true 时结果为 true', () => {
    Object.defineProperty(process.stdout, 'hasColors', {
      value: vi.fn().mockReturnValue(true),
      configurable: true,
      writable: true,
    })
    expect(detectAnsiSupport()).toBe(true)
    delete (process.stdout as unknown as Record<string, unknown>).hasColors
  })

  it('stdout.hasColors() 返回 false 时结果为 false', () => {
    Object.defineProperty(process.stdout, 'hasColors', {
      value: vi.fn().mockReturnValue(false),
      configurable: true,
      writable: true,
    })
    expect(detectAnsiSupport()).toBe(false)
    delete (process.stdout as unknown as Record<string, unknown>).hasColors
  })

  it('stdout.hasColors 不存在时回退为 false', () => {
    // 测试环境中 process.stdout 通常是管道（非 TTY），hasColors 可能不存在
    const saved = (process.stdout as unknown as Record<string, unknown>).hasColors
    delete (process.stdout as unknown as Record<string, unknown>).hasColors
    expect(detectAnsiSupport()).toBe(false)
    if (saved !== undefined) {
      Object.defineProperty(process.stdout, 'hasColors', {
        value: saved,
        configurable: true,
        writable: true,
      })
    }
  })
})
