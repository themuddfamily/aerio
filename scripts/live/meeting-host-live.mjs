import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir, platform, release } from 'node:os'
import { join, resolve, relative, isAbsolute } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import { MissingCredentialsError, meetingEvidenceRows, parseArguments, readClients, runMeetingHost } from './meeting-host-live-core.ts'

// Opt-in Zoom and Webex live checks (MEET-01 to MEET-05). See docs/testing/meeting-host-live-checks.md.
const root = resolve(import.meta.dirname, '../..')
let profile
try {
  if (process.env.AERIO_LIVE_TESTS !== '1' || !process.argv.includes('--run')) {
    throw new Error('Meeting-host live checks are opt-in: set AERIO_LIVE_TESTS=1 and pass --run.')
  }
  const options = parseArguments(process.argv.slice(2))
  // Validate every selected registration before any provider is contacted.
  const clients = readClients(options.hosts, process.env)
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const dirty = Boolean(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim())
  profile = mkdtempSync(join(tmpdir(), 'aerio-live-meetings-'))

  const openExternal = async (url) => {
    const [command, args] = platform() === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : platform() === 'darwin' ? ['open', [url]] : ['xdg-open', [url]]
    await new Promise((done) => {
      const child = spawn(command, args, { stdio: 'ignore', detached: true })
      // Only when no browser can be started is the consent address shown (it holds no secret).
      child.on('error', () => { console.log(`Open this address in a browser signed in to the test account:\n${url}`); done() })
      child.on('spawn', () => { child.unref(); done() })
    })
  }
  const confirm = options.revokeCheck ? async (instruction) => {
    const prompt = createInterface({ input: process.stdin, output: process.stdout })
    try { await prompt.question(`${instruction}\n`) } finally { prompt.close() }
  } : undefined

  const runs = []
  for (const host of options.hosts) {
    const directory = join(profile, host)
    mkdirSync(directory, { recursive: true })
    runs.push(await runMeetingHost({
      host, alias: `${host}-${options.aliasSuffix}`, client: clients.get(host), directory, fetch: (input, init) => globalThis.fetch(input, init),
      openExternal, confirm, noHostPermission: options.noHostPermission, log: (line) => console.log(line)
    }))
  }
  const report = { schemaVersion: 1, version, commit, dirty, operatingSystem: `${platform()} ${release()}`, runs }
  const output = resolve(options.output)
  mkdirSync(output, { recursive: true })
  const filename = `live-meeting-hosts-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}.json`
  writeFileSync(join(output, filename), JSON.stringify(report, null, 2), { mode: 0o600 })
  const rows = meetingEvidenceRows(report, filename)
  writeFileSync(join(output, filename.replace('.json', '.md')), '| Date | Commit/version | Provider/account alias | Scenario | Result | Diagnostics | Issue/notes | Tester |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n' + rows + '\n', { mode: 0o600 })
  for (const run of runs) {
    for (const check of run.checks) console.log(`${run.alias} ${check.scenario}: ${check.result} (${check.code})`)
    console.log(`${run.alias} cleanup: ${run.cleanup.deleted} test meeting(s) deleted, ${run.cleanup.failed} could not be deleted`)
    if (run.cleanup.failed) console.error(`Delete the remaining "Aerio live check" meetings in the ${run.host} test account by hand.`)
  }
  const failed = runs.some((run) => run.cleanup.failed || run.checks.some((check) => check.result === 'Fail'))
  console.log(`Meeting-host live checks ${failed ? 'failed' : 'finished'} for ${runs.length} host(s). Evidence: ${filename}`)
  console.log('Runner results are Partial at best: a matrix Pass also needs the manual steps in docs/testing/meeting-host-live-checks.md. Nothing was added to the execution log.')
  if (failed) process.exitCode = 1
} catch (error) {
  // Only fixed messages: never provider errors, configuration values, or environment contents.
  if (error instanceof MissingCredentialsError) console.error(`${error.message} Nothing was contacted and no result was recorded. See docs/testing/meeting-host-live-checks.md.`)
  else if (error instanceof Error && /^(Meeting-host live checks are opt-in|Expected --|Enter the (Zoom|Webex) app)/.test(error.message)) console.error(`${error.message} Nothing was contacted and no result was recorded.`)
  else console.error('Meeting-host live checks did not complete. No result was recorded. Verify the opt-in flags, app registrations, and network.')
  process.exitCode = 1
} finally {
  if (profile) {
    const location = relative(tmpdir(), profile)
    if (!location || location.startsWith('..') || isAbsolute(location) || !location.startsWith('aerio-live-meetings-')) throw new Error('Invalid temporary profile')
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
