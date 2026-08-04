/**
 * message 模块 —— 消息视图与命令解析。
 *
 * 两条正交轴：
 * - 头部识别（HeadRule）：怎么认出命令名。`head.prefix()`（token 级，前缀与命令名
 *   空白分隔）与 `head.word()`（字符级，内容可紧贴触发词）是两种词法规则，
 *   不可合并为一个选项——前序重构把两者压进同一个 `prefix` 参数，导致
 *   `扔漂流瓶你好`（无空格）被当成命令名而丢内容。
 * - 正文投影（MessageView）：tokens 原语 + text/segments/mentions 派生 + parse。
 *
 * 使用场景：
 * - `@OnCommand` handler：宿主 Context 子类的 `ctx.command` 懒属性
 *   （≡ `message.parse(head.prefix(prefix))`），零调用直接消费。
 * - 非标准前缀场景：`message.parse(head.word(TRIGGER), { take: 0 })`。
 * - 可枚举子命令：`tokens.args.enums(0, { schedule: ['定时'], ... })`。
 *
 * 域内特殊语法不进本模块——`HeadRule` 是可传函数，宿主自带规则或自行解析。
 */
import type {
  ArgList,
  Choice,
  Choices,
  HeadRule,
  MessageEventLike,
  MessageSegment,
  MessageView,
  Parsed,
  ParseOptions,
  Token,
  TokenList,
  TokenSource,
} from './types'

/** 读取消息段 data 字段（结构类型 data 直接可索引，无需转换）。 */
function dataField(seg: MessageSegment, field: string): unknown {
  return seg.data[field]
}

/** 是否为消息事件（携带 message 字段）。 */
function isMessageEvent(event: MessageEventLike): boolean {
  return (event.postType === 'message' || event.postType === 'message_sent') && 'message' in event
}

/** 单条消息段 → 类型化 token 流（text 段按空白切分并记录段内偏移）。 */
function tokenizeSegments(segments: readonly MessageSegment[]): Token[] {
  const tokens: Token[] = []
  for (const [segIndex, seg] of segments.entries()) {
    const source: TokenSource = { segIndex, start: 0 }
    switch (seg.type) {
      case 'text': {
        const text = dataField(seg, 'text') as string
        const re = /\S+/gu
        let m: RegExpExecArray | null
        while ((m = re.exec(text)) !== null) {
          tokens.push({
            type: 'text',
            value: m[0],
            source: { segIndex, start: m.index },
          })
        }
        break
      }
      case 'at': {
        const qq = dataField(seg, 'qq') as string
        tokens.push({ type: 'at', qq, value: qq, source })
        break
      }
      case 'image': {
        const url = dataField(seg, 'file') as string
        tokens.push({
          type: 'image',
          url,
          file: (dataField(seg, 'name') as string | undefined) ?? undefined,
          value: url,
          source,
        })
        break
      }
      case 'reply': {
        const messageId = dataField(seg, 'id') as number
        tokens.push({ type: 'reply', messageId, value: String(messageId), source })
        break
      }
      default:
        tokens.push({ type: 'segment', segType: seg.type, data: seg.data, value: seg.type, source })
    }
  }
  return tokens
}

/** 解析单个 CQ 码字符串（如 "[CQ:at,qq=123]"）为 token，无法解析时返回 null。 */
function tokenizeCqCode(part: string, source: TokenSource): Token | null {
  const cq = /^\[CQ:([a-z]+),([^\]]*)\]$/u.exec(part)
  if (cq === null) return null
  const segType = cq[1]
  const paramsText = cq[2]
  // 值可能缺失（无对应 key），显式标注 | undefined 保留 ?? 防御
  const params: Record<string, string | undefined> = {}
  for (const kv of paramsText.split(',')) {
    const [k, ...v] = kv.split('=')
    params[k] = v.join('=')
  }
  switch (segType) {
    case 'at': {
      const qq = params.qq ?? ''
      return { type: 'at', qq, value: qq, source }
    }
    case 'image': {
      const url = params.file ?? ''
      return { type: 'image', url, value: url, source }
    }
    case 'reply': {
      const messageId = Number(params.id ?? '0')
      return { type: 'reply', messageId, value: String(messageId), source }
    }
    default:
      return { type: 'segment', segType, data: params, value: segType, source }
  }
}

/** 消息为字符串时按空白切分为 token（CQ 码段识别为对应类型，at/image 保留语义）。 */
function tokenizeCqString(text: string): Token[] {
  const tokens: Token[] = []
  const re = /\S+/gu
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const source: TokenSource = { segIndex: 0, start: m.index }
    const cqToken = tokenizeCqCode(m[0], source)
    if (cqToken !== null) {
      tokens.push(cqToken)
    } else {
      tokens.push({ type: 'text', value: m[0], source })
    }
  }
  return tokens
}

/** 从截断点（某 token 的 source）向后切片原始消息段。 */
function sliceRest(segments: readonly MessageSegment[], point: TokenSource): MessageSegment[] {
  const result: MessageSegment[] = []
  for (const [i, seg] of segments.entries()) {
    if (i < point.segIndex) continue
    if (i === point.segIndex && seg.type === 'text' && point.start > 0) {
      const text = dataField(seg, 'text') as string
      const restText = text.slice(point.start)
      if (restText.length > 0) {
        result.push({ ...seg, data: { ...seg.data, text: restText } })
      }
    } else {
      result.push(seg)
    }
  }
  return result
}

/** 从 rest 段切片派生保留格式的 text（text 段原文拼接，非 text 段不占位）。 */
function restText(segments: readonly MessageSegment[]): string {
  return segments
    .map((seg) => (seg.type === 'text' ? (dataField(seg, 'text') as string) : ''))
    .join('')
}

/** 从全量 token 提取 @ 目标。 */
function extractMentions(tokens: readonly Token[]): string[] {
  return tokens.filter((t): t is Extract<Token, { type: 'at' }> => t.type === 'at').map((t) => t.qq)
}

/**
 * 归一化文本：text 段原文拼接，非 text 段替换为单个空格占位，首尾 trim。
 *
 * 占位理由："/ban" 紧贴 at 段再跟 "违规" 时，不补占位会拼成 "ban违规"，
 * 破坏命令名/参数边界。内部换行与连续空格在 trim 削减范围之外，天然保留。
 * 本函数是唯一文本语义；宿主路由层可复用同一算法，避免纯文本与解析层分叉。
 */
export function normalizeText(segments: readonly MessageSegment[]): string {
  const parts: string[] = []
  for (const seg of segments) {
    if (seg.type === 'text') {
      const text = dataField(seg, 'text')
      if (typeof text === 'string') parts.push(text)
      continue
    }
    parts.push(' ')
  }
  return parts.join('').trim()
}

/**
 * 计算两个字符串的 Levenshtein 编辑距离。
 * 滚动两行 DP，O(n) 空间，n = min(a.length, b.length)。
 */
function levenshteinDistance(a: string, b: string): number {
  const m = a.length
  const n = b.length
  // 滚动两行 O(n) 空间
  let prev = Array.from({ length: n + 1 }, (_, idx) => idx)
  for (let i = 1; i <= m; i++) {
    const curr: number[] = [i]
    for (let j = 1; j <= n; j++) {
      // prev 长度 n+1，curr[j-1] 在上一轮已赋值（j=1 时即 curr[0]=i），索引恒有效
      const abovePrev = prev[j]
      const leftCurr = curr[j - 1]
      const diagPrev = prev[j - 1]
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(abovePrev + 1, leftCurr + 1, diagPrev + cost)
    }
    prev = curr
  }
  // prev 长度为 n+1，索引 n 恒有效（末行末列即完整距离）
  return prev[n]
}

/**
 * 用候选集解释一个输入串：精确/别名命中（大小写不敏感）归一为规范值，
 * 编辑距离近似给建议（归一回规范值），否则为自由值。
 *
 * 这是 enums 能力的纯函数形态，`ArgList.enums` 只是它的 token 层绑定；
 * 不走 token 流的调用方（如宿主域内解析器）直接使用本函数。
 */
export function resolveEnum(input: string, choices: Choices, maxDistance = 2): Choice {
  const entries: readonly (readonly [string, readonly string[]])[] = Array.isArray(choices)
    ? choices.map((c) => [c, []] as const)
    : Object.entries(choices)

  const lower = input.toLowerCase()
  for (const [canonical, aliases] of entries) {
    if (canonical.toLowerCase() === lower || aliases.some((a) => a.toLowerCase() === lower)) {
      return { kind: 'matched', value: canonical }
    }
  }

  const candidates = entries.flatMap(([canonical, aliases]) => [canonical, ...aliases])

  // 编辑距离建议，双重门槛：
  // - d ≤ maxDistance（常规拼写错误是 1~2 处编辑）
  // - d < max(双端长度)（整词重写不算拼写错误——'5' 与 '定时' 距离为 2，
  //   没有一个字符幸存，把自由值建议改写为枚举值是有害的）
  let best: string | null = null
  let bestDistance = maxDistance + 1
  for (const c of candidates) {
    const d = levenshteinDistance(input, c)
    if (d >= Math.max(input.length, c.length)) continue
    if (d < bestDistance || (d === bestDistance && best !== null && c.length < best.length)) {
      bestDistance = d
      best = c
    }
  }
  if (best !== null) {
    // best 取自 candidates（canonical ∪ aliases），find 恒命中（防御保留）
    const canonical =
      entries.find(([c, aliases]) => c === best || aliases.includes(best))?.[0] ?? best
    return { kind: 'nearMiss', input, suggestion: canonical }
  }

  return { kind: 'free', input }
}

/** 构造 ArgList：数组实例上挂非枚举 enums 方法（展开/迭代不带出附加成员）。 */
function createArgList(tokens: readonly Token[]): ArgList {
  const arr: Token[] = [...tokens]
  Object.defineProperty(arr, 'enums', {
    value: (index: number, choices: Choices): Choice => {
      const token = arr.at(index)
      if (token === undefined) return { kind: 'absent' }
      return resolveEnum(token.value, choices)
    },
    enumerable: false,
  })
  Object.defineProperty(arr, 'textValues', {
    // 纯文本投影：at/image/reply/segment 段不进入纯文本参数流
    value: (): string[] =>
      arr
        .filter((t): t is Extract<Token, { type: 'text' }> => t.type === 'text')
        .map((t) => t.value),
    enumerable: false,
  })
  // 经 unknown 双转：数组实例经 defineProperty 附加了方法，结构满足但 TS 无法静态感知
  return arr as unknown as ArgList
}

/**
 * 构造 TokenList：数组实例上挂非枚举 args 属性。
 * 未指定 args 时按「去掉首 token」约定派生——未 parse 的视图没有规则信息，
 * 精确的参数流由 parse 按规则产生（word 规则的连写剩余会并入 args 首位）。
 */
function createTokenList(tokens: readonly Token[], args?: readonly Token[]): TokenList {
  const arr: Token[] = [...tokens]
  Object.defineProperty(arr, 'args', {
    value: createArgList(args ?? tokens.slice(1)),
    enumerable: false,
  })
  // 经 unknown 双转：数组实例经 defineProperty 附加了属性，结构满足但 TS 无法静态感知
  return arr as unknown as TokenList
}

/**
 * 内置头部识别规则。
 *
 * `prefix` 与 `word` 是两种词法规则：prefix 是符号，与命令名之间 token 级空白分隔；
 * word 本身就是命令名（触发词），内容可紧贴其后、需字符级剥离。
 */
export const head = {
  /**
   * 命令前缀规则：首 text token 以前缀开头则命中，命令名为前缀之后的内容。
   * 前缀必须显式传入——框架不持有宿主配置，宿主 Context 子类经配置注入统一传递。
   */
  prefix:
    (p: string): HeadRule =>
    (tokens) => {
      const first = tokens.at(0)
      if (first?.type !== 'text') return null
      if (!first.value.startsWith(p)) return null
      const name = first.value.slice(p.length)
      // 仅前缀无命令名（如整条消息就是 "/"）不视为命令
      if (name === '') return null
      return { kind: 'matched', name, args: tokens.slice(1) }
    },

  /**
   * 触发词规则：首 text token 以触发词开头则命中，紧贴的剩余内容作为
   * carry token 并入参数流首位（`扔漂流瓶你好` → args 首个 token 为 `你好`）。
   */
  word:
    (trigger: string): HeadRule =>
    (tokens) => {
      const first = tokens.at(0)
      if (first?.type !== 'text') return null
      if (!first.value.startsWith(trigger)) return null
      if (first.value === trigger) {
        return { kind: 'matched', name: trigger, args: tokens.slice(1) }
      }
      const carry: Token = {
        type: 'text',
        value: first.value.slice(trigger.length),
        source: {
          segIndex: first.source.segIndex,
          start: first.source.start + trigger.length,
        },
      }
      return { kind: 'matched', name: trigger, args: [carry, ...tokens.slice(1)] }
    },
} as const

/** 从消息事件构造全消息视图。非消息事件得到空视图（tokens/text/segments/mentions 全空）。 */
export function createMessageView(event: MessageEventLike): MessageView {
  const msg = isMessageEvent(event) ? event.message : undefined
  // string 消息合成单个 text 段，使 take 截断的 rest 切片对 string 消息同样可用
  const segments: readonly MessageSegment[] =
    typeof msg === 'string'
      ? [{ type: 'text', data: { text: msg } }]
      : Array.isArray(msg)
        ? msg
        : []
  const tokens = typeof msg === 'string' ? tokenizeCqString(msg) : tokenizeSegments(segments)

  return {
    tokens: createTokenList(tokens),
    text: normalizeText(segments),
    segments,
    mentions: extractMentions(tokens),

    parse(rule: HeadRule, opts: ParseOptions = {}): Parsed {
      const match = rule(tokens)
      // 头部未命中（含 nearMiss）：无根命令可去，args 为全量 token
      if (match?.kind !== 'matched') {
        return { head: match, tokens: createTokenList(tokens, tokens) }
      }

      let args = match.args
      const take = opts.take
      // take 契约：非负整数（@OnCommand 文档注明）。Number.isInteger 显式校验违规输入——
      // 非整数 take 静默不截断（原 `if (cut !== undefined)` 防御的显式化：args[take] 对
      // 非整数下标返回 undefined）；配合 args.length > take，整数 take 下标恒存在，无需判空
      if (take !== undefined && take >= 0 && Number.isInteger(take) && args.length > take) {
        const cut = args[take]
        const restSegments = sliceRest(segments, cut.source)
        const restToken: Token = {
          type: 'rest',
          value: restText(restSegments),
          segments: restSegments,
          source: cut.source,
        }
        args = [...args.slice(0, take), restToken]
      }
      return { head: match, tokens: createTokenList(tokens, args) }
    },
  }
}
