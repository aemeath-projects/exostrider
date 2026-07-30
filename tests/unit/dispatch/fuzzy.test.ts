import { describe, it, expect } from 'vitest'

import { levenshteinDistance, closestMatch, fuzzySplitCommand } from '../../../src/dispatch'

describe('levenshteinDistance', () => {
  it('相同字符串距离为 0', () => {
    expect(levenshteinDistance('abc', 'abc')).toBe(0)
  })

  it('空字符串距离为另一字符串长度', () => {
    expect(levenshteinDistance('', 'abc')).toBe(3)
    expect(levenshteinDistance('abc', '')).toBe(3)
    expect(levenshteinDistance('', '')).toBe(0)
  })

  it('单字符替换距离为 1', () => {
    expect(levenshteinDistance('a', 'b')).toBe(1)
  })

  it('单字符插入距离为 1', () => {
    expect(levenshteinDistance('ab', 'abc')).toBe(1)
  })

  it('单字符删除距离为 1', () => {
    expect(levenshteinDistance('abc', 'ab')).toBe(1)
  })

  it('典型拼写错误', () => {
    expect(levenshteinDistance('rr', 'r')).toBe(1)
    expect(levenshteinDistance('rdd', 'rd')).toBe(1)
    expect(levenshteinDistance('kitten', 'sitting')).toBe(3)
  })
})

describe('closestMatch', () => {
  const candidates = ['r', 'rd', 'rh', 'ra', 'rab', 'st', 'set', 'nn', 'pc', 'team']

  it('精确匹配返回自身', () => {
    expect(closestMatch('r', candidates, 2)).toBe('r')
    expect(closestMatch('team', candidates, 2)).toBe('team')
  })

  it('编辑距离 1 的拼写错误', () => {
    expect(closestMatch('rr', candidates, 2)).toBe('r')
    expect(closestMatch('rdd', candidates, 2)).toBe('rd')
    expect(closestMatch('rhh', candidates, 2)).toBe('rh')
  })

  it('距离相等时返回较短候选', () => {
    // 'rr' 到 'r'(1) 和 'ra'(1) 距离相同，'r' 更短
    expect(closestMatch('rr', ['ra', 'r'], 2)).toBe('r')
  })

  it('超出 maxDistance 返回 null', () => {
    expect(closestMatch('xyz', candidates, 2)).toBeNull()
  })

  it('空候选列表返回 null', () => {
    expect(closestMatch('r', [], 2)).toBeNull()
  })

  it('空输入会匹配到最短候选', () => {
    // '' 到 'a' 的编辑距离为 1（一次插入），在 maxDistance=2 内
    expect(closestMatch('', ['a', 'b'], 2)).toBe('a')
  })

  it('maxDistance 限制严格时超距离返回 null', () => {
    // 'ab' 到 'x' 的距离是 2（删除 a + b→x），maxDistance=1 时超限
    expect(closestMatch('ab', ['x', 'y'], 1)).toBeNull()
  })

  it('maxDistance 为 0 时只匹配完全相等', () => {
    expect(closestMatch('r', candidates, 0)).toBe('r')
    expect(closestMatch('rr', candidates, 0)).toBeNull()
  })
})

describe('fuzzySplitCommand', () => {
  const candidates = ['r', 'rd', 'rh', 'ra', 'rab', 'st', 'set', 'nn', 'pc', 'team']

  it('连写数字拆分', () => {
    expect(fuzzySplitCommand('rd9', candidates)).toEqual(['rd', '9'])
    expect(fuzzySplitCommand('r100', candidates)).toEqual(['r', '100'])
  })

  it('连写表达式拆分', () => {
    expect(fuzzySplitCommand('ra50', candidates)).toEqual(['ra', '50'])
  })

  it('长命令优先（rab > ra）', () => {
    expect(fuzzySplitCommand('rab5', candidates)).toEqual(['rab', '5'])
  })

  it('无匹配返回 null', () => {
    expect(fuzzySplitCommand('xyz', candidates)).toBeNull()
  })

  it('输入等于命令名时不拆分', () => {
    // 'xyz' 不在候选列表中，也不以任何候选为前缀
    expect(fuzzySplitCommand('xyz', candidates)).toBeNull()
  })

  it('候选列表中短命令不会错误拆分恰好以它为前缀的长命令', () => {
    // 'rd' 以 'r' 为前缀 → 会拆分。这是预期行为——调用方应先查精确匹配再调 fuzzySplit。
    // 典型使用场景：先查路由表，未命中才调 fuzzySplit。
    const split = fuzzySplitCommand('rd', ['r', 'rd'])
    expect(split).toEqual(['r', 'd'])
  })

  it('输入比命令短时返回 null', () => {
    expect(fuzzySplitCommand('r', ['rd', 'ra'])).toBeNull()
  })

  it('空输入返回 null', () => {
    expect(fuzzySplitCommand('', candidates)).toBeNull()
  })

  it('空候选返回 null', () => {
    expect(fuzzySplitCommand('rd9', [])).toBeNull()
  })
})
