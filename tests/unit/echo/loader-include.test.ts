import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { describe, it, expect, afterEach } from 'vitest'

import type { EchoConfig } from '../../../src'
import { EchoLoader } from '../../../src/echo'

/** 创建临时目录，返回路径。 */
async function makeTmpDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'echo-loader-include-test-'))
}

describe('EchoLoader include 白名单', () => {
  const tmpDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tmpDirs.map((d) => fs.rm(d, { recursive: true, force: true })))
    tmpDirs.length = 0
  })

  async function createTmpDir(): Promise<string> {
    const dir = await makeTmpDir()
    tmpDirs.push(dir)
    return dir
  }

  it('未配置 include 时行为不变（全部纳入，仅受 exclude 约束）', async () => {
    const tmpDir = await createTmpDir()
    await fs.writeFile(path.join(tmpDir, 'a.js'), 'export const x = 1;\n')
    await fs.writeFile(path.join(tmpDir, 'b.js'), 'export const x = 2;\n')

    const config: EchoConfig = { echoes: { domain: { dir: tmpDir } } }
    const loader = new EchoLoader(config, '/')
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(2)
  })

  it('配置 include 后仅匹配白名单 glob 的文件被发现', async () => {
    const tmpDir = await createTmpDir()
    await fs.mkdir(path.join(tmpDir, 'alpha'))
    await fs.mkdir(path.join(tmpDir, 'beta'))
    await fs.writeFile(path.join(tmpDir, 'alpha', 'index.js'), 'export const x = 1;\n')
    await fs.writeFile(path.join(tmpDir, 'alpha', 'service.js'), 'export const x = 2;\n')
    await fs.writeFile(path.join(tmpDir, 'beta', 'index.js'), 'export const x = 3;\n')
    await fs.writeFile(path.join(tmpDir, 'top.js'), 'export const x = 4;\n')

    const config: EchoConfig = { echoes: { domain: { dir: tmpDir, include: ['*/index.js'] } } }
    const loader = new EchoLoader(config, '/')
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(2)
    const paths = result.map((e) => e.path.replace(/\\/g, '/')).sort()
    expect(paths.some((p) => p.endsWith('alpha/index.js'))).toBe(true)
    expect(paths.some((p) => p.endsWith('beta/index.js'))).toBe(true)
  })

  it('include 与 exclude 组合：先白名单再黑名单', async () => {
    const tmpDir = await createTmpDir()
    await fs.mkdir(path.join(tmpDir, 'alpha'))
    await fs.mkdir(path.join(tmpDir, 'beta'))
    await fs.writeFile(path.join(tmpDir, 'alpha', 'index.js'), 'export const x = 1;\n')
    await fs.writeFile(path.join(tmpDir, 'beta', 'index.js'), 'export const x = 2;\n')

    const config: EchoConfig = {
      echoes: {
        domain: { dir: tmpDir, include: ['*/index.js'], exclude: ['beta/**'] },
      },
    }
    const loader = new EchoLoader(config, '/')
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(1)
    expect(result[0].path.replace(/\\/g, '/').endsWith('alpha/index.js')).toBe(true)
  })

  it('include 为空数组时全部排除', async () => {
    const tmpDir = await createTmpDir()
    await fs.writeFile(path.join(tmpDir, 'a.js'), 'export const x = 1;\n')

    const config: EchoConfig = { echoes: { domain: { dir: tmpDir, include: [] } } }
    const loader = new EchoLoader(config, '/')
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(0)
  })
})
