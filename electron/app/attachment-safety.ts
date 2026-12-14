import { lstatSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Attachments are opened with the operating system's default handler, which for these types means running
 * them. Such files are never launched from Aerio; the user must save them deliberately instead.
 */
const DANGEROUS_EXTENSIONS = new Set(`
  exe com scr pif bat cmd msi msp mst msu msix msixbundle appx appxbundle appinstaller
  lnk url website scf inf ins isp reg cpl dll ocx sys drv msc chm hlp cab
  js jse vbs vbe vb wsf wsh wsc sct hta ws
  ps1 ps1xml ps2 ps2xml psc1 psc2 psm1 psd1 pssc cdxml msh msh1 msh2 mshxml msh1xml msh2xml
  jar jnlp class application gadget appref-ms settingcontent-ms library-ms search-ms searchconnector-ms
  diagcab diagcfg diagpkg theme themepack msstyles udl xbap vsto xll xlam xla wll ppam ppa
  ade adp mde accde mda mdz
  iso img vhd vhdx wim
  command app tool action workflow scpt scptd applescript jxa pkg mpkg dmg sparseimage sparsebundle
  terminal inetloc fileloc prefpane kext dylib bundle plugin saver qlgenerator mobileconfig shortcut
  sh bash zsh csh tcsh ksh fish run elf appimage deb rpm snap flatpak flatpakref flatpakrepo desktop
  py pyw pyz pyzw pyc pyo rb pl php tcl
  air xpi crx
`.trim().split(/\s+/))

export const DANGEROUS_ATTACHMENT_MESSAGE = 'This file type can\'t be opened directly. Save it instead.'
export const DANGEROUS_FILE_MESSAGE = 'This file type can\'t be opened directly from Aerio.'

/**
 * The extension the operating system would act on: the last one, after the trailing dots and spaces that
 * Windows discards, ignoring invisible characters and any NTFS stream suffix.
 */
export function launchExtension(filename: string) {
  if (typeof filename !== 'string') return ''
  let name = filename.normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g, '')
  name = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)
  // "name.exe:stream" and "name.exe::$DATA" still launch name.exe; keep a leading drive-less name intact.
  const stream = name.indexOf(':')
  if (stream >= 0) name = name.slice(0, stream)
  name = name.replace(/[.\s]+$/g, '')
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).trim().toLowerCase()
}

/** True for executables, installers, scripts, shortcuts and disk images on Windows, macOS and Linux. */
export function isDangerousToOpen(filename: string) {
  return DANGEROUS_EXTENSIONS.has(launchExtension(filename))
}

/**
 * Removes the entries of a temporary directory: all of them, or only those last modified more than
 * `olderThanMs` ago. Never throws; a file still open in another program is retried on a later pass.
 */
export function clearTemporaryFiles(directory: string, olderThanMs?: number, now = Date.now()) {
  let names: string[]
  try { names = readdirSync(directory) } catch { return 0 }
  let removed = 0
  for (const name of names) {
    const path = join(directory, name)
    try {
      if (olderThanMs !== undefined && now - lstatSync(path).mtimeMs <= olderThanMs) continue
      rmSync(path, { recursive: true, force: true })
      removed += 1
    } catch { /* In use or already gone. */ }
  }
  return removed
}
