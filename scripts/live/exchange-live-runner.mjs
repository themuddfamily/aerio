// CLI for the opt-in live Exchange Server (EWS) checks. See docs/testing/exchange-live-validation.md.
// Usage: AERIO_LIVE_TESTS=1 npm run test:live:exchange -- --run [--config <file>] [--output <directory>]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { platform, release } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { parseExchangeConfig, readExchangeCredential, runExchangeAccounts, exchangeEvidenceRows, exchangeFailureCode, CheckFailure } from './exchange-live-core.mjs'

const root = resolve(import.meta.dirname, '../..')
const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(name)
  if (index < 0) return fallback
  if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error('usage')
  return args[index + 1]
}
const guide = 'See docs/testing/exchange-live-validation.md.'
const notConfigured = (what) => {
  console.error(`No Exchange server is configured for live checks: ${what}. No server was contacted and no result was recorded. ${guide}`)
  process.exit(2)
}

let code = 0
try {
  const known = new Set(['--run', '--config', '--output'])
  if (args.some((value, index) => value.startsWith('--') ? !known.has(value) : !['--config', '--output'].includes(args[index - 1]))) throw new Error('usage')
  const configPath = resolve(option('--config', join(root, '.env.exchange-live.local.json')))
  const output = resolve(option('--output', join(root, 'live-test-evidence')))
  if (process.env.AERIO_LIVE_TESTS !== '1' || !args.includes('--run')) notConfigured('the run is opt-in and needs AERIO_LIVE_TESTS=1 and --run')
  if (!existsSync(configPath)) notConfigured('the account file (default .env.exchange-live.local.json, or --config <file>) does not exist')
  const config = parseExchangeConfig(JSON.parse(readFileSync(configPath, 'utf8')))
  const unset = config.accounts.filter((account) => !process.env[account.credentialEnv]).map((account) => account.credentialEnv)
  if (unset.length) notConfigured(`credential variable(s) not set: ${unset.join(', ')}`)
  // Validate every selected credential before any server is contacted.
  const credentials = new Map(config.accounts.map((account) => [account.alias, readExchangeCredential(account, process.env)]))
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const dirty = Boolean(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim())
  const [{ autodiscover }, { EwsClient }] = await Promise.all([import('../../electron/exchange/autodiscover.ts'), import('../../electron/exchange/ews-client.ts')])
  const report = await runExchangeAccounts(config, credentials, {
    autodiscover,
    createClient: (credential) => new EwsClient({ url: credential.ewsUrl, credentials: { auth: credential.auth, username: credential.username, password: credential.password, bearerToken: credential.bearerToken } }),
    acceptMutations: process.env.AERIO_LIVE_EXCHANGE_ACCEPT_MUTATIONS === '1',
    marker: () => randomUUID().slice(0, 8)
  }, { version, commit, dirty, operatingSystem: `${platform()} ${release()}` })
  mkdirSync(output, { recursive: true })
  const filename = `live-exchange-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.json`
  writeFileSync(join(output, filename), JSON.stringify(report, null, 2), { mode: 0o600 })
  writeFileSync(join(output, filename.replace('.json', '.md')), '| Date | Commit/version | Provider/account alias | Scenario | Result | Diagnostics | Issue/notes | Tester |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n' + exchangeEvidenceRows(report, filename) + '\n', { mode: 0o600 })
  const results = report.runs.flatMap((run) => run.checks.map((check) => check.result))
  const failed = results.includes('Fail'), skipped = results.filter((result) => result === 'Skipped').length
  console.log(`Exchange live checks ${failed ? 'failed' : 'completed'} for ${report.runs.length} account(s): ${results.filter((result) => result === 'Pass').length} partial, ${results.filter((result) => result === 'Fail').length} failed, ${skipped} not run. Evidence: ${filename}`)
  console.log('Automated checks are Partial evidence at most. Complete the manual steps before recording Pass in the execution log.')
  if (failed) code = 1
} catch (error) {
  // Do not serialize server errors, config values, environment variables, account identities or payloads.
  if (error?.message === 'usage') console.error(`Expected --run [--config <file>] [--output <directory>]. ${guide}`)
  else if (error instanceof CheckFailure) console.error(`Exchange live runner refused to start (${error.reason}). A loopback or fixture endpoint is not a live server. ${guide}`)
  else console.error(`Exchange live runner did not complete (${exchangeFailureCode(error)}). Verify the account file and credential JSON. ${guide}`)
  code = 1
}
// A timed-out check can leave a request open; do not wait for it.
process.exit(code)
