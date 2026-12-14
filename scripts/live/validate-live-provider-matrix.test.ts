import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const script = resolve('scripts/live/validate-live-provider-matrix.mjs')
const matrix = readFileSync(resolve('docs/testing/live-provider-test-matrix.md'), 'utf8')
const { version } = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))

function check(contents: string, evidence = false) {
  const directory = mkdtempSync(join(tmpdir(), 'aerio-matrix-test-'))
  try {
    mkdirSync(join(directory, 'docs/testing'), { recursive: true })
    writeFileSync(join(directory, 'docs/testing/live-provider-test-matrix.md'), contents)
    return spawnSync(process.execPath, [script, ...(evidence ? ['--require-evidence'] : [])], { cwd: directory, encoding: 'utf8' })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

describe('live-provider release evidence', () => {
  it('accepts the checklist structure including Windows line endings without claiming live validation', () => {
    const result = check(matrix.replace(/\r?\n/g, '\r\n'))
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('live results have not been verified')
  })

  it('rejects missing write coverage and downgrading required providers to Beta', () => {
    expect(check(matrix.replaceAll('CAL-WRITE-01', 'MISSING-WRITE')).status).toBe(1)
    expect(check(matrix.replace('| gmail | Required', '| gmail | Beta')).status).toBe(1)
  })

  it('blocks publication with the empty execution log', () => {
    const result = check(matrix, true)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('microsoft-consumer:CAL-WRITE-01')
    expect(result.stderr).toContain('microsoft-365:CONTACT-WRITE-01')
  })

  it('requires both Microsoft classes and rejects a newer failure after a pass', () => {
    const row = (alias: string, scenario: string, result = 'Pass', candidate = version) =>
      `| 2026-10-01 | abc1234 / ${candidate} | ${alias}-a | ${scenario} | ${result} | diagnostics.json | reviewed | tester |`
    // Build a complete synthetic log from the checker-generated missing pairs.
    const missing = check(matrix, true).stderr.match(/^- ([\w-]+):([\w-]+)$/gm) ?? []
    expect(missing.length).toBeGreaterThan(100)
    const rows = missing.map((line) => {
      const [alias, scenario] = line.slice(2).split(':')
      return row(alias, scenario)
    }).join('\n')
    const fixture = matrix.replace('## Clean-room procedure', `${rows}\n\n## Clean-room procedure`)
    expect(check(fixture, true).status).toBe(0)
    expect(check(fixture.replaceAll('microsoft-365-a', 'microsoft-consumer-a'), true).status).toBe(1)
    expect(check(fixture.replace('## Clean-room procedure', `${row('gmail', 'SYNC-01', 'Fail')}\n\n## Clean-room procedure`), true).status).toBe(1)
    expect(check(fixture.replaceAll(`abc1234 / ${version}`, 'abc1234 / 0.0.0'), true).status).toBe(1)
  })

  // Synthetic rows in a temporary copy only: none of this is evidence, and the repository log stays empty.
  describe('Zoom and Webex rows', () => {
    const meetingRow = (alias: string, scenario: string, result = 'Pass', notes = 'reviewed', diagnostics = 'meeting-hosts.json', date = '2026-10-01') =>
      `| ${date} | abc1234 / ${version} | ${alias} | ${scenario} | ${result} | ${diagnostics} | ${notes} | tester |`
    const withRows = (...rows: string[]) => matrix.replace('## Clean-room procedure', `${rows.join('\n')}\n\n## Clean-room procedure`)

    it('reports no recorded meeting-host passes for the repository matrix', () => {
      const result = check(matrix)
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('zoom 0/5, webex 0/5 scenarios have a recorded Pass')
      expect(matrix).toContain('| zoom | Beta | Beta | Beta | Beta | Beta |')
      expect(matrix).not.toMatch(/\|\s*(zoom|webex)-[\w-]+\s*\|\s*MEET-0\d\s*\|/)
    })

    it('requires the coverage table, both hosts, and every MEET column', () => {
      expect(check(matrix.replace('| webex | Beta | Beta | Beta | Beta | Beta |\n', '')).stderr).toContain('coverage-row:Online meeting coverage:webex')
      expect(check(matrix.replace('| zoom | Beta |', '| zoom | Pass |')).stderr).toContain('coverage-status:zoom:MEET-01')
      expect(check(matrix.replace('## Online meeting coverage', '## Meetings')).stderr).toContain('table:Online meeting coverage')
      expect(check(matrix.replace('| Host | MEET-01 | MEET-02 |', '| Host | MEET-01 | MEET-2 |')).stderr).toContain('coverage-column:MEET-02')
    })

    it('rejects incomplete, future-dated, or undocumented meeting-host rows', () => {
      expect(check(withRows(meetingRow('zoom-a', 'MEET-01', 'Passed'))).stderr).toContain('execution-log:zoom-a:MEET-01:result')
      expect(check(withRows(meetingRow('zoom-a', 'MEET-01', 'Pass', 'reviewed', 'N/A'))).stderr).toContain('execution-log:zoom-a:MEET-01:diagnostics-or-tester')
      // The runner cannot record a Pass, and its Partial rows (which name no calendar account) are accepted but never counted.
      expect(check(withRows(meetingRow('zoom-a', 'MEET-01').replace('| tester |', '| automated-runner |'))).stderr).toContain('execution-log:zoom-a:MEET-01:diagnostics-or-tester')
      const partial = check(withRows(meetingRow('zoom-a', 'MEET-02', 'Partial', 'Runner only').replace('| tester |', '| automated-runner |')))
      expect(partial.status).toBe(0)
      expect(partial.stdout).toContain('zoom 0/5, webex 0/5')
      expect(check(withRows(meetingRow('webex-a', 'MEET-02'))).stderr).toContain('execution-log:webex-a:MEET-02:calendar-account-in-notes')
      expect(check(withRows(meetingRow('webex-a', 'MEET-09'))).stderr).toContain('execution-log:webex-a:MEET-09:scenario')
      expect(check(withRows(meetingRow('zoom-a', 'MEET-01', 'Pass', 'reviewed', 'meeting-hosts.json', '2999-01-01'))).stderr).toContain('execution-log:zoom-a:MEET-01:date')
      expect(check(withRows(meetingRow('zoom-a', 'MEET-01').replace(`abc1234 / ${version}`, 'latest'))).stderr).toContain('execution-log:zoom-a:MEET-01:commit-and-version')
    })

    it('counts a calendar scenario only when both calendar providers passed, and never counts Partial', () => {
      const one = check(withRows(meetingRow('zoom-a', 'MEET-01'), meetingRow('zoom-a', 'MEET-02', 'Pass', 'calendar gmail-a'), meetingRow('zoom-a', 'MEET-03', 'Partial', 'calendar gmail-a')))
      expect(one.stdout).toContain('zoom 1/5, webex 0/5')
      const both = check(withRows(meetingRow('zoom-a', 'MEET-02', 'Pass', 'calendar gmail-a'), meetingRow('zoom-a', 'MEET-02', 'Pass', 'calendar microsoft-365-a')))
      expect(both.stdout).toContain('zoom 1/5, webex 0/5')
    })

    it('blocks publication on a recorded failure until a later pass, and on a Required cell without a pass', () => {
      const required = (result: ReturnType<typeof check>) => (result.stderr.match(/^- (zoom|webex):.*$/gm) ?? [])
      expect(required(check(matrix, true))).toEqual([])
      expect(required(check(withRows(meetingRow('webex-a', 'MEET-04', 'Fail')), true))).toEqual(['- webex:MEET-04'])
      expect(required(check(withRows(meetingRow('webex-a', 'MEET-04', 'Fail'), meetingRow('webex-a', 'MEET-04')), true))).toEqual([])
      // A failed runner row for a calendar scenario names no calendar account and still blocks.
      expect(required(check(withRows(meetingRow('zoom-a', 'MEET-03', 'Fail', 'second-create-request-sent')), true))).toEqual(['- zoom:MEET-03'])
      expect(required(check(withRows(meetingRow('zoom-a', 'MEET-03', 'Fail', 'calendar microsoft-365-a')), true))).toEqual(['- zoom:MEET-03:microsoft-calendar'])
      const promoted = matrix.replace('| zoom | Beta | Beta |', '| zoom | Required | Required |')
      expect(required(check(promoted, true))).toEqual(['- zoom:MEET-01', '- zoom:MEET-02:gmail-calendar', '- zoom:MEET-02:microsoft-calendar'])
      expect(required(check(promoted.replace('## Clean-room procedure', `${meetingRow('zoom-a', 'MEET-01')}\n${meetingRow('zoom-a', 'MEET-02', 'Pass', 'calendar gmail-a')}\n\n## Clean-room procedure`), true))).toEqual(['- zoom:MEET-02:microsoft-calendar'])
    })
  })
})
