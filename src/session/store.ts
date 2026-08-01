/**
 * 会话状态存储接口与内存实现。
 *
 * 会话状态（类型、当前步骤、已收集数据）的唯一事实源是 SessionStore——
 * 进程内不保留会话状态。状态机实例含闭包无法序列化，由 SessionManager
 * 按记录中的 sessionType 从注册表即时重建（参见 manager.ts）。
 */

/** 持久化的会话状态记录。 */
export interface SessionRecord {
  /** 会话类型标识（对应 SessionManager 注册表的重建工厂）。 */
  readonly sessionType: string
  /** 状态机当前状态 ID。 */
  readonly currentState: string
  /** 会话内已收集的数据（SessionContext.data 的可序列化快照）。 */
  readonly data: Record<string, unknown>
  /** 会话绝对过期时间（epoch ms）。超时为绝对截止，不随交互滑动。 */
  readonly expiresAt: number
}

/** 会话状态存储接口。 */
export interface SessionStore {
  /** 读取会话记录，不存在或已过期返回 undefined。 */
  get(key: string): Promise<SessionRecord | undefined>
  /** 写入会话记录，ttlMs 后过期。 */
  set(key: string, record: SessionRecord, ttlMs: number): Promise<void>
  /** 删除会话记录。 */
  delete(key: string): Promise<void>
  /** 列出全部活跃（未过期）会话 key，用于优雅关闭。 */
  list(): Promise<string[]>
}

/** 基于内存的会话状态存储（默认实现，适用于单进程且不要求可控性的场景）。 */
export class InMemorySessionStore implements SessionStore {
  private readonly _records = new Map<string, { record: SessionRecord; expiresAt: number }>()

  async get(key: string): Promise<SessionRecord | undefined> {
    const entry = this._records.get(key)
    if (entry === undefined) return undefined
    if (entry.expiresAt <= Date.now()) {
      this._records.delete(key)
      return undefined
    }
    return entry.record
  }

  async set(key: string, record: SessionRecord, ttlMs: number): Promise<void> {
    this._records.set(key, { record, expiresAt: Date.now() + ttlMs })
  }

  async delete(key: string): Promise<void> {
    this._records.delete(key)
  }

  async list(): Promise<string[]> {
    const now = Date.now()
    const keys: string[] = []
    for (const [key, entry] of this._records) {
      if (entry.expiresAt <= now) {
        this._records.delete(key)
      } else {
        keys.push(key)
      }
    }
    return keys
  }
}
