// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { root } from './aliases.ts'
import { mainEnvironmentDefine, mainEnvironmentNames } from './main-environment.ts'

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path)
    return /\.(ts|tsx|mts|cts)$/.test(entry.name) ? [path] : []
  })
}

function namesIn(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((match) => match[1])
}

const electronRoot = join(root, 'electron')
const listed = new Set<string>(mainEnvironmentNames)

describe('main-process build environment', () => {
  it('defines every MAIN_VITE_ name that electron/ reads', () => {
    const references = sourceFiles(electronRoot).flatMap((file) =>
      namesIn(readFileSync(file, 'utf8'), /import\.meta\.env\s*(?:\?\.|\.)\s*(MAIN_VITE_[A-Z0-9_]+)/g)
        .map((name) => ({ name, file: relative(root, file) })))

    expect(references.length).toBeGreaterThan(0)
    expect(references.filter(({ name }) => !listed.has(name))).toEqual([])
  })

  it('matches the names declared in electron/env.d.ts', () => {
    const declared = namesIn(readFileSync(join(electronRoot, 'env.d.ts'), 'utf8'), /readonly\s+(MAIN_VITE_[A-Z0-9_]+)\s*\??:/g)

    expect([...declared].sort()).toEqual([...mainEnvironmentNames].sort())
  })

  it('documents every name in .env.example', () => {
    const documented = new Set(namesIn(readFileSync(join(root, '.env.example'), 'utf8'), /^#?\s*(MAIN_VITE_[A-Z0-9_]+)=/gm))

    expect(mainEnvironmentNames.filter((name) => !documented.has(name))).toEqual([])
  })

  it('compiles an unset name to an empty string and prefers the process environment', () => {
    const define = mainEnvironmentDefine(
      { MAIN_VITE_ZOOM_CLIENT_ID: 'from-process' },
      { MAIN_VITE_ZOOM_CLIENT_ID: 'from-file', MAIN_VITE_ZOOM_CLIENT_SECRET: 'file-secret' }
    )

    expect(Object.keys(define).sort()).toEqual(mainEnvironmentNames.map((name) => `import.meta.env.${name}`).sort())
    expect(define['import.meta.env.MAIN_VITE_ZOOM_CLIENT_ID']).toBe('"from-process"')
    expect(define['import.meta.env.MAIN_VITE_ZOOM_CLIENT_SECRET']).toBe('"file-secret"')
    expect(define['import.meta.env.MAIN_VITE_DROPBOX_APP_KEY']).toBe('""')
  })
})
