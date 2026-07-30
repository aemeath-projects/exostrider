/**
 * 模糊匹配工具 —— 平台无关的纯字符串算法。
 * 用于命令拼写纠错（Levenshtein 编辑距离）和连写自动拆分。
 */

/**
 * 计算两个字符串的 Levenshtein 编辑距离。
 * 滚动两行 DP，O(n) 空间，n = min(a.length, b.length)。
 */
export function levenshteinDistance(a: string, b: string): number {
  const m = a.length
  const n = b.length
  // 滚动两行 O(n) 空间
  let prev = Array.from({ length: n + 1 }, (_, idx) => idx)
  for (let i = 1; i <= m; i++) {
    const curr: number[] = [i]
    for (let j = 1; j <= n; j++) {
      const abovePrev = prev[j] ?? j
      const leftCurr = curr[j - 1] ?? j
      const diagPrev = prev[j - 1] ?? j
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(abovePrev + 1, leftCurr + 1, diagPrev + cost)
    }
    prev = curr
  }
  return prev[n] ?? n
}

/**
 * 在候选列表中查找编辑距离 ≤ maxDistance 的最佳匹配。
 * 距离相等时返回较短候选（更可能是主干命令，如 "r" 优于 "rd"）。
 * 无匹配返回 null。
 *
 * @example
 *   closestMatch('rr', ['r', 'rd', 'ra', 'st'], 2)  // → 'r' (distance=1)
 *   closestMatch('xyz', ['r', 'rd', 'ra'], 2)        // → null
 */
export function closestMatch(
  input: string,
  candidates: readonly string[],
  maxDistance: number,
): string | null {
  let best: string | null = null
  let bestDistance = maxDistance + 1
  for (const c of candidates) {
    const d = levenshteinDistance(input, c)
    if (d < bestDistance || (d === bestDistance && best !== null && c.length < best.length)) {
      bestDistance = d
      best = c
    }
  }
  return bestDistance <= maxDistance ? best : null
}

/**
 * 尝试将连写输入拆分为已知命令 + 尾部文本。
 * 按候选长度降序遍历，避免短命令贪婪匹配长命令前缀。
 *
 * @example
 *   fuzzySplitCommand('rd9', ['rd', 'r', 'st'])   // → ['rd', '9']
 *   fuzzySplitCommand('rab5', ['ra', 'rab'])       // → ['rab', '5']（长优先）
 *   fuzzySplitCommand('xyz', ['r', 'rd'])          // → null
 */
export function fuzzySplitCommand(
  input: string,
  candidates: readonly string[],
): [matchedCmd: string, rest: string] | null {
  const sorted = [...candidates].sort((a, b) => b.length - a.length)
  for (const cmd of sorted) {
    if (input.length > cmd.length && input.startsWith(cmd)) {
      const splitRest = input.slice(cmd.length)
      if (splitRest.length > 0) return [cmd, splitRest]
    }
  }
  return null
}
