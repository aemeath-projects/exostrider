import { describe, it, expect } from 'vitest'

import { createMessageView, head, resolveEnum } from '../../../src/message'
import type { MessageEventLike, MessageSegment, MessageView, Token } from '../../../src/message'

/** 构造群消息事件（最小消息事件形状）。 */
function groupEvent(segments: MessageSegment[] | string): MessageEventLike {
  return {
    postType: 'message',
    messageType: 'group',
    message: segments,
    groupId: 123,
    userId: 456,
    messageId: 789,
  } as MessageEventLike
}

const text = (value: string): MessageSegment => ({ type: 'text', data: { text: value } })
const at = (qq: string): MessageSegment => ({ type: 'at', data: { qq } })
const image = (file: string): MessageSegment => ({ type: 'image', data: { file } })

/** token 流的规范字符串值数组。 */
const values = (tokens: readonly Token[]): string[] => tokens.map((t) => t.value)

const viewOf = (segments: MessageSegment[] | string): MessageView =>
  createMessageView(groupEvent(segments))

describe('MessageView', () => {
  it('非消息事件：空视图', () => {
    const view = createMessageView({ postType: 'notice' })
    expect(view.tokens).toEqual([])
    expect(view.text).toBe('')
    expect(view.segments).toEqual([])
    expect(view.mentions).toEqual([])
    const parsed = view.parse(head.prefix('/'))
    expect(parsed.head).toBeNull()
    expect(parsed.tokens.args).toEqual([])
  })

  it('text：非 text 段替换为单个空格占位，首尾 trim，内部换行保留', () => {
    const view = viewOf([text('/ban'), at('10001'), text('违规\n属实')])
    expect(view.text).toBe('/ban 违规\n属实')
  })

  it('text：data.text 非字符串时不推入（typeof 防御分支）', () => {
    const view = viewOf([{ type: 'text', data: { text: 123 } }])
    expect(view.text).toBe('')
  })

  it('text：string 消息与段数组消息结果一致', () => {
    expect(viewOf('hello world').text).toBe('hello world')
    expect(viewOf([text('hello world')]).text).toBe('hello world')
  })

  it('mentions：at 段按出现顺序提取', () => {
    const view = viewOf([text('看'), at('10001'), at('10002')])
    expect(view.mentions).toEqual(['10001', '10002'])
  })

  it('mentions：string 消息中的 CQ 码 at 同样识别', () => {
    const view = viewOf('/kick [CQ:at,qq=10001] ban')
    expect(view.mentions).toEqual(['10001'])
    const parsed = view.parse(head.prefix('/'))
    expect(parsed.tokens.args.map((t) => t.type)).toEqual(['at', 'text'])
  })

  it('未 parse 的 tokens.args 是「去掉首 token」的约定视图', () => {
    const view = viewOf([text('/cmd a b')])
    expect(values(view.tokens)).toEqual(['/cmd', 'a', 'b'])
    expect(values(view.tokens.args)).toEqual(['a', 'b'])
  })
})

describe('head.prefix', () => {
  it('标准命令：剥离前缀，参数进 args', () => {
    const parsed = viewOf([text('/echo hello world')]).parse(head.prefix('/'))
    expect(parsed.head).toEqual({
      kind: 'matched',
      name: 'echo',
      args: [
        { type: 'text', value: 'hello', source: { segIndex: 0, start: 6 } },
        { type: 'text', value: 'world', source: { segIndex: 0, start: 12 } },
      ],
    })
    expect(values(parsed.tokens)).toEqual(['/echo', 'hello', 'world'])
    expect(values(parsed.tokens.args)).toEqual(['hello', 'world'])
  })

  it('自定义前缀：prefix 从参数读取', () => {
    const parsed = viewOf([text('!fake 目标')]).parse(head.prefix('!'))
    expect(parsed.head?.kind).toBe('matched')
    if (parsed.head?.kind !== 'matched') return
    expect(parsed.head.name).toBe('fake')
    expect(values(parsed.tokens.args)).toEqual(['目标'])
  })

  it('非命令消息：head 为 null，args 为全量 token', () => {
    const parsed = viewOf([text('你好 世界')]).parse(head.prefix('/'))
    expect(parsed.head).toBeNull()
    expect(values(parsed.tokens.args)).toEqual(['你好', '世界'])
  })

  it('仅前缀无命令名：不视为命令', () => {
    const parsed = viewOf([text('/')]).parse(head.prefix('/'))
    expect(parsed.head).toBeNull()
  })

  it('前缀规则是 token 级：无空格连写整串作为命令名', () => {
    const parsed = viewOf([text('/echo你好')]).parse(head.prefix('/'))
    expect(parsed.head?.kind).toBe('matched')
    if (parsed.head?.kind !== 'matched') return
    expect(parsed.head.name).toBe('echo你好')
    expect(parsed.tokens.args).toEqual([])
  })
})

describe('head.word', () => {
  it('无空格输入：紧贴内容作为 carry token 进入 args（回归：旧实现丢内容）', () => {
    const parsed = viewOf([text('扔漂流瓶你好')]).parse(head.word('扔漂流瓶'))
    expect(parsed.head?.kind).toBe('matched')
    expect(values(parsed.tokens.args)).toEqual(['你好'])
  })

  it('带空格输入：触发词独占首 token，args 为后续 token', () => {
    const parsed = viewOf([text('扔漂流瓶 内容')]).parse(head.word('扔漂流瓶'))
    expect(values(parsed.tokens.args)).toEqual(['内容'])
  })

  it('不命中触发词：head 为 null', () => {
    const parsed = viewOf([text('捞漂流瓶')]).parse(head.word('扔漂流瓶'))
    expect(parsed.head).toBeNull()
  })
})

describe('take 截断', () => {
  it('take=0：触发词后全部内容合并为单个 rest token（含图片段，保留换行）', () => {
    const parsed = viewOf([text('扔漂流瓶 内容1\n内容2'), image('pic.jpg')]).parse(
      head.word('扔漂流瓶'),
      { take: 0 },
    )
    expect(parsed.tokens.args).toHaveLength(1)
    const rest = parsed.tokens.args[0]
    expect(rest?.type).toBe('rest')
    if (rest?.type !== 'rest') return
    expect(rest.value).toBe('内容1\n内容2')
    expect(rest.segments).toEqual([
      { type: 'text', data: { text: '内容1\n内容2' } },
      { type: 'image', data: { file: 'pic.jpg' } },
    ])
  })

  it('take=0 且无内容：args 为空', () => {
    const parsed = viewOf([text('扔漂流瓶')]).parse(head.word('扔漂流瓶'), { take: 0 })
    expect(parsed.tokens.args).toEqual([])
  })

  it('take=2：前 2 个参数独立，其余合并为 rest token', () => {
    const parsed = viewOf([text('/cmd a b c d')]).parse(head.prefix('/'), { take: 2 })
    expect(parsed.tokens.args.map((t) => t.type)).toEqual(['text', 'text', 'rest'])
    expect(values(parsed.tokens.args)).toEqual(['a', 'b', 'c d'])
  })

  it('take 超过参数总数：不产生 rest token', () => {
    const parsed = viewOf([text('/cmd a')]).parse(head.prefix('/'), { take: 5 })
    expect(values(parsed.tokens.args)).toEqual(['a'])
  })

  it('take 截断在多段间正确切片（截断点落在非首段）', () => {
    const parsed = viewOf([text('/cmd a'), image('pic.jpg'), text('尾部')]).parse(
      head.prefix('/'),
      {
        take: 1,
      },
    )
    const rest = parsed.tokens.args[1]
    expect(rest?.type).toBe('rest')
    if (rest?.type !== 'rest') return
    expect(rest.segments).toEqual([
      { type: 'image', data: { file: 'pic.jpg' } },
      { type: 'text', data: { text: '尾部' } },
    ])
    expect(rest.value).toBe('尾部')
  })

  it('take=0 对 string 消息同样可用', () => {
    const parsed = viewOf('扔漂流瓶 多行\n内容').parse(head.word('扔漂流瓶'), { take: 0 })
    const rest = parsed.tokens.args[0]
    expect(rest?.type).toBe('rest')
    if (rest?.type !== 'rest') return
    expect(rest.value).toBe('多行\n内容')
  })

  it('非整数 take：视为违规输入，静默不截断（Number.isInteger 契约校验）', () => {
    const parsed = viewOf([text('/cmd a b c')]).parse(head.prefix('/'), { take: 1.5 })
    expect(values(parsed.tokens.args)).toEqual(['a', 'b', 'c'])
  })
})

describe('args.enums', () => {
  const choices = { schedule: ['定时'], cancel: ['取消'], status: ['状态'] } as const
  const argsOf = (raw: string) => viewOf([text(`/like ${raw}`)]).parse(head.prefix('/')).tokens.args

  it('matched：规范值精确命中，返回规范值', () => {
    expect(argsOf('schedule').enums(0, choices)).toEqual({ kind: 'matched', value: 'schedule' })
  })

  it('matched：别名命中归一为规范值', () => {
    expect(argsOf('定时').enums(0, choices)).toEqual({ kind: 'matched', value: 'schedule' })
  })

  it('matched：大小写不敏感', () => {
    expect(argsOf('SCHEDULE').enums(0, choices)).toEqual({ kind: 'matched', value: 'schedule' })
  })

  it('nearMiss：编辑距离近似，建议归一回规范值', () => {
    expect(argsOf('schedul').enums(0, choices)).toEqual({
      kind: 'nearMiss',
      input: 'schedul',
      suggestion: 'schedule',
    })
  })

  it('free：不在候选集也不近似', () => {
    expect(argsOf('5').enums(0, choices)).toEqual({ kind: 'free', input: '5' })
  })

  it('absent：参数缺省', () => {
    expect(argsOf('').enums(0, choices)).toEqual({ kind: 'absent' })
    expect(argsOf('schedule').enums(1, choices)).toEqual({ kind: 'absent' })
  })

  it('数组形式候选集（无别名）', () => {
    expect(argsOf('cancel').enums(0, ['cancel', 'status'])).toEqual({
      kind: 'matched',
      value: 'cancel',
    })
  })
})

describe('args.textValues', () => {
  it('纯文本投影：at/image 段不混入（语义 ≡ 旧 argTexts）', () => {
    const args = viewOf([text('/mute '), at('30000'), image('https://x'), text(' 10m')]).parse(
      head.prefix('/'),
    ).tokens.args
    expect(args.textValues()).toEqual(['10m'])
  })

  it('纯文本参数全部保留，顺序不变', () => {
    const args = viewOf([text('/fake 10001 你好 再见')]).parse(head.prefix('/')).tokens.args
    expect(args.textValues()).toEqual(['10001', '你好', '再见'])
  })

  it('参数全为非文本：空数组', () => {
    const args = viewOf([text('/fake '), at('30000')]).parse(head.prefix('/')).tokens.args
    expect(args.textValues()).toEqual([])
  })
})

describe('resolveEnum', () => {
  it('独立使用：不走 token 流的调用方（宿主域内解析器）', () => {
    expect(resolveEnum('ooff', ['new', 'off', 'on', 'end'])).toEqual({
      kind: 'nearMiss',
      input: 'ooff',
      suggestion: 'off',
    })
    expect(resolveEnum('深海余烬', ['new', 'off'])).toEqual({
      kind: 'free',
      input: '深海余烬',
    })
  })
})

describe('tokenizeSegments（段数组的全类型覆盖）', () => {
  it('reply 段 → reply token（messageId 数字化，value 为字符串形式）', () => {
    const view = viewOf([text('回复'), { type: 'reply', data: { id: 987 } }])
    expect(values(view.tokens)).toEqual(['回复', '987'])
    const reply = view.tokens[1]
    expect(reply?.type).toBe('reply')
    if (reply?.type !== 'reply') return
    expect(reply.messageId).toBe(987)
  })

  it('未知段 → segment token（保留 type 与 data，value 为 segType）', () => {
    const view = viewOf([{ type: 'face', data: { id: '1' } }])
    const seg = view.tokens[0]
    expect(seg?.type).toBe('segment')
    if (seg?.type !== 'segment') return
    expect(seg.segType).toBe('face')
    expect(seg.data).toEqual({ id: '1' })
    expect(seg.value).toBe('face')
  })

  it('image 段带 name → file 取 url，name 保留为 file 字段', () => {
    const view = viewOf([{ type: 'image', data: { file: 'https://x/1.jpg', name: 'pic' } }])
    const img = view.tokens[0]
    expect(img?.type).toBe('image')
    if (img?.type !== 'image') return
    expect(img.url).toBe('https://x/1.jpg')
    expect(img.file).toBe('pic')
  })
})

describe('tokenizeCqCode（CQ 码全类型覆盖）', () => {
  it('CQ image 码 → image token（url 取 file）', () => {
    const view = viewOf('[CQ:image,file=https://x/pic.jpg]')
    const tok = view.tokens[0]
    expect(tok?.type).toBe('image')
    if (tok?.type !== 'image') return
    expect(tok.url).toBe('https://x/pic.jpg')
  })

  it('CQ reply 码 → reply token（id 转数字）', () => {
    const view = viewOf('[CQ:reply,id=456]')
    const tok = view.tokens[0]
    expect(tok?.type).toBe('reply')
    if (tok?.type !== 'reply') return
    expect(tok.messageId).toBe(456)
    expect(tok.value).toBe('456')
  })

  it('CQ 未知码 → segment token（data 为参数表）', () => {
    const view = viewOf('[CQ:face,id=1]')
    const tok = view.tokens[0]
    expect(tok?.type).toBe('segment')
    if (tok?.type !== 'segment') return
    expect(tok.segType).toBe('face')
    expect(tok.value).toBe('face')
    expect(tok.data).toEqual({ id: '1' })
  })

  it('CQ 参数值含等号时按首个 = 切分，其余合并为值', () => {
    const view = viewOf('[CQ:image,file=a=b.jpg]')
    const tok = view.tokens[0]
    expect(tok?.type).toBe('image')
    if (tok?.type !== 'image') return
    expect(tok.url).toBe('a=b.jpg')
  })

  it('CQ image 码缺 file 参数时 url 为空串（?? 防御分支）', () => {
    const view = viewOf('[CQ:image,foo=1]')
    const tok = view.tokens[0]
    expect(tok?.type).toBe('image')
    if (tok?.type !== 'image') return
    expect(tok.url).toBe('')
  })

  it('CQ at 码缺 qq 参数时 qq 为空串（?? 防御分支）', () => {
    const view = viewOf('[CQ:at,foo=1]')
    const tok = view.tokens[0]
    expect(tok?.type).toBe('at')
    if (tok?.type !== 'at') return
    expect(tok.qq).toBe('')
  })

  it('CQ reply 码缺 id 参数时 messageId 为 0（?? 防御分支）', () => {
    const view = viewOf('[CQ:reply,]')
    const tok = view.tokens[0]
    expect(tok?.type).toBe('reply')
    if (tok?.type !== 'reply') return
    expect(tok.messageId).toBe(0)
  })
})

describe('createMessageView（事件形态覆盖）', () => {
  it('message_sent 事件同样解析为消息视图（非 message 事件分支）', () => {
    const view = createMessageView({ postType: 'message_sent', message: 'hi' })
    expect(view.text).toBe('hi')
    expect(view.tokens).toHaveLength(1)
  })

  it('空段数组 → 空视图（头部规则对缺失首 token 返回 null）', () => {
    const view = viewOf([])
    expect(view.parse(head.prefix('/')).head).toBeNull()
    expect(view.parse(head.word('触发')).head).toBeNull()
  })
})

describe('resolveEnum（别名近似建议）', () => {
  it('nearMiss 建议命中别名时归一为其所属规范值', () => {
    // '定' 距 '定时' 编辑距离 1（别名），距 'schedule' 8 → best 是别名，canonical 归一回 schedule
    expect(resolveEnum('定', { schedule: ['定时'] })).toEqual({
      kind: 'nearMiss',
      input: '定',
      suggestion: 'schedule',
    })
  })

  it('nearMiss 两个候选编辑距离相同时取更短者', () => {
    // 'xx' 距 'xxx' 与 'x' 均为 1，且都过 d < max(双端长度) 门槛 → 后出现的更短候选 'x' 胜出
    expect(resolveEnum('xx', ['xxx', 'x'])).toEqual({
      kind: 'nearMiss',
      input: 'xx',
      suggestion: 'x',
    })
  })
})
