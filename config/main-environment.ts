// Build-time values embedded into the Electron main-process bundle. Every
// `import.meta.env.MAIN_VITE_*` name read under electron/ must be listed here:
// a name that is missing from the `define` map silently compiles to undefined.
// config/main-environment.test.ts fails when the list and the source disagree.
export const mainEnvironmentNames = [
  'MAIN_VITE_GOOGLE_CLIENT_ID',
  'MAIN_VITE_GOOGLE_CLIENT_SECRET',
  'MAIN_VITE_MICROSOFT_CLIENT_ID',
  'MAIN_VITE_DROPBOX_APP_KEY',
  'MAIN_VITE_ZOOM_CLIENT_ID',
  'MAIN_VITE_ZOOM_CLIENT_SECRET',
  'MAIN_VITE_WEBEX_CLIENT_ID',
  'MAIN_VITE_WEBEX_CLIENT_SECRET'
] as const

type Environment = Record<string, string | undefined>

// The process environment wins over .env files. An unset name compiles to an
// empty string, which the parsers in electron/ treat as "not configured".
export function mainEnvironmentDefine(processEnvironment: Environment, fileEnvironment: Environment): Record<string, string> {
  return Object.fromEntries(mainEnvironmentNames.map((name) => [
    `import.meta.env.${name}`,
    JSON.stringify(processEnvironment[name] ?? fileEnvironment[name] ?? '')
  ]))
}
