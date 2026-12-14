import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clearTemporaryFiles, isDangerousToOpen, launchExtension } from './attachment-safety'

describe('attachment launch safety', () => {
  it('treats programs, installers, scripts, shortcuts and disk images as dangerous on every platform', () => {
    for (const extension of ['exe', 'com', 'scr', 'pif', 'bat', 'cmd', 'msi', 'msp', 'msix', 'appx', 'lnk', 'url', 'js', 'jse', 'vbs', 'vbe', 'wsf', 'wsh', 'hta', 'ps1', 'psm1',
      'reg', 'jar', 'cpl', 'dll', 'scf', 'inf', 'chm', 'application', 'gadget', 'iso', 'img', 'vhd', 'command', 'app', 'pkg', 'dmg', 'sh', 'desktop', 'appimage', 'deb', 'rpm', 'py',
      'settingcontent-ms', 'appref-ms', 'xll', 'scpt', 'workflow']) {
      expect(isDangerousToOpen(`file.${extension}`), extension).toBe(true)
    }
  })

  it('judges the extension the operating system acts on, not the one the name advertises', () => {
    expect(isDangerousToOpen('invoice.pdf.exe')).toBe(true)
    expect(isDangerousToOpen('INVOICE.PDF.EXE')).toBe(true)
    expect(isDangerousToOpen('invoice.exe.')).toBe(true)
    expect(isDangerousToOpen('invoice.exe . . ')).toBe(true)
    expect(isDangerousToOpen('invoice.pdf .exe')).toBe(true)
    expect(isDangerousToOpen('invoice.pdf. exe')).toBe(true)
    expect(isDangerousToOpen('photo\u202Egpj.scr')).toBe(true)
    expect(isDangerousToOpen('script.js\u200b')).toBe(true)
    expect(isDangerousToOpen('setup.exe::$DATA')).toBe(true)
    expect(isDangerousToOpen('C:\\Users\\me\\AppData\\Local\\Temp\\aerio-attachments\\id-run.LnK')).toBe(true)
    expect(isDangerousToOpen('/tmp/aerio-attachments/id-install.command')).toBe(true)
    expect(launchExtension('archive.tar.GZ ')).toBe('gz')
  })

  it('leaves documents, media and archives openable', () => {
    for (const name of ['report.pdf', 'notes.txt', 'photo.JPG', 'sheet.xlsx', 'letter.docx', 'slides.pptx', 'archive.zip', 'invite.ics', 'data.csv', 'exe', 'setup.exe.txt', 'README', '.gitignore', '']) {
      expect(isDangerousToOpen(name), name).toBe(false)
    }
    expect(isDangerousToOpen(undefined as never)).toBe(false)
  })
})

describe('temporary attachment cleanup', () => {
  let directory = ''
  afterEach(() => { if (directory) rmSync(directory, { recursive: true, force: true }) })

  it('removes only stale entries when given an age and everything otherwise, without throwing', () => {
    directory = mkdtempSync(join(tmpdir(), 'aerio-attachment-safety-'))
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1_000)
    writeFileSync(join(directory, 'stale.pdf'), 'stale')
    utimesSync(join(directory, 'stale.pdf'), old, old)
    mkdirSync(join(directory, 'stale-folder'))
    writeFileSync(join(directory, 'stale-folder', 'inner.txt'), 'inner')
    utimesSync(join(directory, 'stale-folder'), old, old)
    writeFileSync(join(directory, 'fresh.pdf'), 'fresh')

    expect(clearTemporaryFiles(directory, 24 * 60 * 60 * 1_000)).toBe(2)
    expect(readdirSync(directory)).toEqual(['fresh.pdf'])
    expect(clearTemporaryFiles(directory)).toBe(1)
    expect(readdirSync(directory)).toEqual([])
    expect(clearTemporaryFiles(join(directory, 'missing'))).toBe(0)
    expect(() => clearTemporaryFiles(undefined as never)).not.toThrow()
  })
})
