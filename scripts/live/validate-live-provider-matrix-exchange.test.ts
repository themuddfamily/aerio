// Exchange Server (EWS, E39) rows of the live-provider matrix. Every execution-log row here is synthetic and
// exists only in a temporary copy of the matrix; none of it is evidence from a real Exchange server.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const script = resolve('scripts/live/validate-live-provider-matrix.mjs')
const matrix = readFileSync(resolve('docs/testing/live-provider-test-matrix.md'), 'utf8')
const { version } = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))
const servers = ['exchange-2016', 'exchange-2019', 'exchange-se']

function check(contents: string, ...flags: string[]) {
  const directory = mkdtempSync(join(tmpdir(), 'aerio-matrix-exchange-test-'))
  try {
    mkdirSync(join(directory, 'docs/testing'), { recursive: true })
    writeFileSync(join(directory, 'docs/testing/live-provider-test-matrix.md'), contents)
    return spawnSync(process.execPath, [script, ...flags], { cwd: directory, encoding: 'utf8' })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
const row = (alias: string, scenario: string, result = 'Pass', tester = 'tester', diagnostics = 'exchange.json', date = '2026-10-01', candidate = version) =>
  `| ${date} | abc1234 / ${candidate} | ${alias} | ${scenario} | ${result} | ${diagnostics} | reviewed | ${tester} |`
const withRows = (...rows: string[]) => matrix.replace('## Clean-room procedure', `${rows.join('\n')}\n\n## Clean-room procedure`)
const exchangeFailures = (result: ReturnType<typeof check>) => result.stderr.match(/^- exchange-.*$/gm) ?? []

describe('Exchange Server rows of the live-provider matrix', () => {
  it('ships with no recorded Exchange result', () => {
    const result = check(matrix)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('exchange-2016 0/23, exchange-2019 0/23, exchange-se 0/23 scenarios have a recorded Pass')
    expect(matrix.split('## Execution log')[1]).not.toMatch(/\| exchange-(2016|2019|se)-/)
  })

  it('checks the coverage table structure', () => {
    expect(check(matrix.replace('| exchange-se | Beta |', '| exchange-se | Done |')).stderr).toContain('coverage-status:exchange-se:EWS-DISC-01')
    expect(check(matrix.replace('| exchange-2019 | Beta |', '| exchange-2019x | Beta |')).stderr).toContain('coverage-row:Exchange Server (EWS) coverage:exchange-2019')
    expect(check(matrix.replace('| Server | EWS-DISC-01 |', '| Server | EWS-DISC-1 |')).stderr).toContain('coverage-column:EWS-DISC-01')
  })

  it('rejects malformed rows and a Pass attributed to the automated runner, and leaves SHARE rows alone', () => {
    expect(check(withRows(row('exchange-2019-a', 'EWS-SYNC-01', 'Passed'))).stderr).toContain('execution-log:exchange-2019-a:EWS-SYNC-01:result')
    expect(check(withRows(row('exchange-2019-a', 'EWS-SYNC-09'))).stderr).toContain('execution-log:exchange-2019-a:EWS-SYNC-09:scenario')
    expect(check(withRows(row('exchange-2019-a', 'EWS-SYNC-01', 'Pass', 'automated-runner'))).stderr).toContain('execution-log:exchange-2019-a:EWS-SYNC-01:diagnostics-or-tester')
    expect(check(withRows(row('exchange-2019-a', 'EWS-SYNC-01', 'Pass', 'tester', 'N/A'))).stderr).toContain('execution-log:exchange-2019-a:EWS-SYNC-01:diagnostics-or-tester')
    expect(check(withRows(row('exchange-2019-a', 'EWS-SYNC-01', 'Pass', 'tester', 'exchange.json', '2999-01-01'))).stderr).toContain('execution-log:exchange-2019-a:EWS-SYNC-01:date')
    expect(check(withRows(row('exchange-2019-a', 'EWS-SYNC-01', 'Partial', 'automated-runner'), row('exchange-2019-a', 'SHARE-RO-01'))).status).toBe(0)
  })

  it('counts only Pass, and blocks the release gate on a recorded failure or an unproven Required cell', () => {
    const counted = check(withRows(row('exchange-2019-a', 'EWS-AUTH-01'), row('exchange-2019-a', 'EWS-SYNC-01', 'Partial', 'automated-runner'), row('exchange-se-a', 'EWS-DISC-01', 'Blocked')))
    expect(counted.stdout).toContain('exchange-2016 0/23, exchange-2019 1/23, exchange-se 0/23')
    expect(exchangeFailures(check(matrix, '--require-evidence'))).toEqual([])
    expect(exchangeFailures(check(withRows(row('exchange-2016-a', 'CAL-01', 'Fail')), '--require-evidence'))).toEqual(['- exchange-2016:CAL-01'])
    expect(exchangeFailures(check(withRows(row('exchange-2016-a', 'CAL-01', 'Fail'), row('exchange-2016-a', 'CAL-01')), '--require-evidence'))).toEqual([])
    const promoted = matrix.replace('| exchange-2016 | Beta | Beta |', '| exchange-2016 | Required | Required |')
    expect(exchangeFailures(check(promoted, '--require-evidence'))).toEqual(['- exchange-2016:EWS-DISC-01', '- exchange-2016:EWS-AUTH-01'])
    expect(exchangeFailures(check(promoted.replace('## Clean-room procedure', `${row('exchange-2016-a', 'EWS-DISC-01')}\n${row('exchange-2016-a', 'EWS-AUTH-01', 'Partial', 'automated-runner')}\n\n## Clean-room procedure`), '--require-evidence'))).toEqual(['- exchange-2016:EWS-AUTH-01'])
  })

  it('--require-exchange-evidence demands a Pass for every Exchange cell on this version and nothing else', () => {
    const empty = check(matrix, '--require-exchange-evidence')
    expect(empty.status).toBe(1)
    expect(exchangeFailures(empty)).toHaveLength(69)
    expect(empty.stderr).not.toContain('gmail:')
    const missing = exchangeFailures(empty).map((line) => line.slice(2).split(':'))
    const complete = withRows(...missing.map(([server, scenario]) => row(`${server}-a`, scenario)))
    const passed = check(complete, '--require-exchange-evidence')
    expect(passed.status).toBe(0)
    expect(passed.stdout).toContain(`Recorded Exchange Server evidence passes for Aerio ${version} on ${servers.join(', ')}`)
    expect(exchangeFailures(check(withRows(...missing.map(([server, scenario]) => row(`${server}-a`, scenario, 'Pass', 'tester', 'exchange.json', '2026-10-01', '0.0.0'))), '--require-exchange-evidence'))).toHaveLength(69)
    expect(exchangeFailures(check(complete.replace('## Clean-room procedure', `${row('exchange-se-a', 'EWS-CONFLICT-01', 'Fail')}\n\n## Clean-room procedure`), '--require-exchange-evidence'))).toEqual(['- exchange-se:EWS-CONFLICT-01'])
  })
})
