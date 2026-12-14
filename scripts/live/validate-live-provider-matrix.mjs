import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const path = resolve('docs/testing/live-provider-test-matrix.md')
const matrix = readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
const providers = ['gmail', 'microsoft', 'icloud', 'yahoo', 'fastmail', 'custom-imap', 'proton-bridge']
const scenarios = [
  'AUTH-01', 'AUTH-02', 'SYNC-01', 'SYNC-02', 'SYNC-03', 'SYNC-04', 'SYNC-05', 'SYNC-06', 'SYNC-07', 'SYNC-08', 'SYNC-09', 'SYNC-10',
  'DRAFT-01', 'DRAFT-02', 'DRAFT-03', 'SEND-01', 'SEND-02', 'MAIL-01', 'MAIL-02', 'DESKTOP-01', 'HEALTH-01',
  'PROD-AUTH-01', 'CAL-01', 'CAL-02', 'CAL-WRITE-01', 'CAL-WRITE-02', 'CONTACT-01',
  'CONTACT-WRITE-01', 'CONTACT-WRITE-02', 'PROD-SYNC-01', 'PROD-FAIL-01', 'DRAFT-04', 'LOCAL-TIME-01'
]
const missing = [
  ...providers.filter((provider) => !matrix.includes(`| ${provider} |`)).map((provider) => `provider:${provider}`),
  ...scenarios.filter((scenario) => !matrix.includes(`\`${scenario}\``)).map((scenario) => `scenario:${scenario}`)
]
if (!matrix.includes('## Execution log')) missing.push('execution-log')
if (!matrix.includes('no secrets')) missing.push('privacy-guidance')

function tableRows(section) {
  const body = matrix.split(`## ${section}\n`)[1]?.split('\n## ')[0] ?? ''
  return body.split('\n').filter((line) => line.startsWith('|')).map((line) =>
    line.split('|').slice(1, -1).map((cell) => cell.trim()))
}

const required = new Map(providers.map((provider) => [provider, new Set()]))
for (const section of ['Provider coverage', 'Calendar and Contacts coverage']) {
  const [header, , ...rows] = tableRows(section)
  if (!header) {
    missing.push(`table:${section}`)
    continue
  }
  const expected = section === 'Provider coverage' ? providers : ['gmail', 'microsoft']
  const expectedScenarios = section === 'Provider coverage' ? scenarios.slice(0, 21) : scenarios.slice(21, -1)
  for (const scenario of expectedScenarios) {
    if (!header.includes(scenario)) missing.push(`coverage-column:${scenario}`)
  }
  for (const provider of expected) {
    const row = rows.find((cells) => cells[0] === provider)
    if (!row || row.length !== header.length) {
      missing.push(`coverage-row:${section}:${provider}`)
      continue
    }
    header.slice(1).forEach((scenario, index) => {
      const status = row[index + 1]
      if (status === 'Required') required.get(provider).add(scenario)
      else if (!(status === 'Beta' && provider === 'proton-bridge') && !/^N\/A:\s*\S/.test(status)) missing.push(`coverage-status:${provider}:${scenario}`)
    })
  }
}
for (const provider of providers.filter((provider) => provider !== 'proton-bridge')) {
  required.get(provider).add('LOCAL-TIME-01')
}

// Online meeting hosts (E47): the Zoom and Webex rows of "Online meeting coverage". They are Beta, so no
// evidence is demanded, but whatever is recorded for them in the execution log is checked: a row must be
// complete, a Pass must name its diagnostics, and a recorded Fail blocks --require-evidence until a rerun.
const meetingHosts = ['zoom', 'webex']
const meetingScenarios = ['MEET-01', 'MEET-02', 'MEET-03', 'MEET-04', 'MEET-05']
// These two write a calendar event, so each needs one run on a Google and one on a Microsoft calendar.
const meetingCalendars = (scenario) => scenario === 'MEET-02' || scenario === 'MEET-03' ? ['gmail', 'microsoft'] : ['']
const meetingRequired = new Map(meetingHosts.map((host) => [host, new Set()]))
for (const scenario of meetingScenarios) if (!matrix.includes(`\`${scenario}\``)) missing.push(`scenario:${scenario}`)
{
  const [header, , ...rows] = tableRows('Online meeting coverage')
  if (!header) missing.push('table:Online meeting coverage')
  for (const scenario of header ? meetingScenarios : []) if (!header.includes(scenario)) missing.push(`coverage-column:${scenario}`)
  for (const host of header ? meetingHosts : []) {
    const row = rows.find((cells) => cells[0] === host)
    if (!row || row.length !== header.length) {
      missing.push(`coverage-row:Online meeting coverage:${host}`)
      continue
    }
    header.slice(1).forEach((scenario, index) => {
      const status = row[index + 1]
      if (status === 'Required') meetingRequired.get(host).add(scenario)
      else if (status !== 'Beta' && !/^N\/A:\s*\S/.test(status)) missing.push(`coverage-status:${host}:${scenario}`)
    })
  }
}
const meetingRuns = tableRows('Execution log').slice(2)
  .filter((row) => meetingHosts.some((host) => (row[2] ?? '').startsWith(`${host}-`)))
  .map(([date, candidate, alias, scenario, result, diagnostics, notes, tester]) => ({
    date, candidate, alias, scenario, result, diagnostics, notes, tester,
    host: meetingHosts.find((host) => alias.startsWith(`${host}-`)),
    calendar: ['gmail', 'microsoft'].find((calendar) => new RegExp(`\\b${calendar}-`).test(notes ?? '')) ?? ''
  }))
for (const run of meetingRuns) {
  const label = `execution-log:${run.alias}:${run.scenario}`
  const time = /^\d{4}-\d{2}-\d{2}$/.test(run.date ?? '') ? Date.parse(run.date) : NaN
  if (Number.isNaN(time) || time > Date.now()) missing.push(`${label}:date`)
  if (!/\b[0-9a-f]{7,40}\b/i.test(run.candidate ?? '') || !/\d+\.\d+\.\d+/.test(run.candidate ?? '')) missing.push(`${label}:commit-and-version`)
  if (!meetingScenarios.includes(run.scenario)) missing.push(`${label}:scenario`)
  if (!['Pass', 'Partial', 'Fail', 'Blocked'].includes(run.result)) missing.push(`${label}:result`)
  // The meeting-host runner's rows are Partial at most; a Pass is a person's result and names who recorded it.
  if (!run.diagnostics || (run.result === 'Pass' && (/^n\/a$/i.test(run.diagnostics) || run.tester === 'automated-runner'))) missing.push(`${label}:diagnostics-or-tester`)
  if (!run.notes || !run.tester) missing.push(`${label}:notes-and-tester`)
  // A runner row has no calendar account; a Pass for a calendar scenario must say which one it ran on.
  if (run.result === 'Pass' && meetingCalendars(run.scenario).length > 1 && !run.calendar) missing.push(`${label}:calendar-account-in-notes`)
}
// The last recorded run of a host's scenario (per calendar provider where that applies), optionally for one version.
const latestMeetingRun = (host, scenario, calendar, version) => meetingRuns.filter((run) => run.host === host && run.scenario === scenario && run.calendar === calendar &&
  (!version || run.candidate.split(/[\s/]+/).some((part) => part === version || part === `v${version}`))).at(-1)
const meetingPassed = (host, scenario, version) => meetingCalendars(scenario).every((calendar) => latestMeetingRun(host, scenario, calendar, version)?.result === 'Pass')

// Exchange Server (EWS, E39): the exchange-2016/2019/se rows of "Exchange Server (EWS) coverage". They are Beta, so
// --require-evidence demands nothing for them, but what is recorded in the execution log is checked, a recorded Fail
// blocks until a rerun, and a cell moved to Required needs a Pass. --require-exchange-evidence demands a Pass for
// every cell of these rows and nothing else: run it before moving the rows from Beta to Required.
const exchangeServers = ['exchange-2016', 'exchange-2019', 'exchange-se']
const exchangeOwnScenarios = ['EWS-DISC-01', 'EWS-AUTH-01', 'EWS-SYNC-01', 'EWS-CONFLICT-01']
const exchangeCells = new Map(exchangeServers.map((server) => [server, new Map()]))
for (const scenario of exchangeOwnScenarios) if (!matrix.includes(`\`${scenario}\``)) missing.push(`scenario:${scenario}`)
{
  const table = tableRows('Exchange Server (EWS) coverage')
  const header = table.find((cells) => cells[0] === 'Server')
  if (!header) missing.push('table:Exchange Server (EWS) coverage')
  for (const scenario of header ? exchangeOwnScenarios : []) if (!header.includes(scenario)) missing.push(`coverage-column:${scenario}`)
  for (const server of header ? exchangeServers : []) {
    const row = table.find((cells) => cells[0] === server)
    if (!row || row.length !== header.length) {
      missing.push(`coverage-row:Exchange Server (EWS) coverage:${server}`)
      continue
    }
    header.slice(1).forEach((scenario, index) => {
      const status = row[index + 1]
      if (status === 'Required' || status === 'Beta') exchangeCells.get(server).set(scenario, status)
      else if (!/^N\/A:\s*\S/.test(status)) missing.push(`coverage-status:${server}:${scenario}`)
    })
  }
}
// SHARE-* runs use the same aliases but belong to the shared mailbox table (E40), which is not checked here.
const exchangeRuns = tableRows('Execution log').slice(2)
  .filter((row) => exchangeServers.some((server) => (row[2] ?? '').startsWith(`${server}-`)) && !/^SHARE-/.test(row[3] ?? ''))
  .map(([date, candidate, alias, scenario, result, diagnostics, notes, tester]) => ({
    date, candidate, alias, scenario, result, diagnostics, notes, tester, server: exchangeServers.find((server) => alias.startsWith(`${server}-`))
  }))
for (const run of exchangeRuns) {
  const label = `execution-log:${run.alias}:${run.scenario}`
  const time = /^\d{4}-\d{2}-\d{2}$/.test(run.date ?? '') ? Date.parse(run.date) : NaN
  if (Number.isNaN(time) || time > Date.now()) missing.push(`${label}:date`)
  if (!/\b[0-9a-f]{7,40}\b/i.test(run.candidate ?? '') || !/\d+\.\d+\.\d+/.test(run.candidate ?? '')) missing.push(`${label}:commit-and-version`)
  if (!exchangeCells.get(run.server).has(run.scenario)) missing.push(`${label}:scenario`)
  if (!['Pass', 'Partial', 'Fail', 'Blocked'].includes(run.result)) missing.push(`${label}:result`)
  // The automated runner's rows are Partial at most; a Pass is a person's result and names who recorded it.
  if (!run.diagnostics || (run.result === 'Pass' && (/^n\/a$/i.test(run.diagnostics) || run.tester === 'automated-runner'))) missing.push(`${label}:diagnostics-or-tester`)
  if (!run.notes || !run.tester) missing.push(`${label}:notes-and-tester`)
}
const latestExchangeRun = (server, scenario, version) => exchangeRuns.filter((run) => run.server === server && run.scenario === scenario &&
  (!version || run.candidate.split(/[\s/]+/).some((part) => part === version || part === `v${version}`))).at(-1)

if (missing.length) {
  throw new Error(`Live-provider matrix is incomplete: ${missing.join(', ')}`)
}
console.log(`Live-provider checklist structure covers ${providers.length} providers and ${scenarios.length} scenarios; live results have not been verified.`)
console.log(`Exchange Server rows (Beta, recorded evidence only): ${exchangeServers.map((server) => `${server} ${[...exchangeCells.get(server).keys()].filter((scenario) => latestExchangeRun(server, scenario)?.result === 'Pass').length}/${exchangeCells.get(server).size}`).join(', ')} scenarios have a recorded Pass.`)
console.log(`Online meeting hosts (Beta, recorded evidence only): ${meetingHosts.map((host) => `${host} ${meetingScenarios.filter((scenario) => meetingPassed(host, scenario)).length}/${meetingScenarios.length}`).join(', ')} scenarios have a recorded Pass.`)

if (process.argv.includes('--require-evidence')) {
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  const [, , ...runs] = tableRows('Execution log')
  const failures = []
  for (const [provider, providerScenarios] of required) {
    const accountClasses = provider === 'microsoft' ? ['microsoft-consumer', 'microsoft-365'] : [provider]
    for (const accountClass of accountClasses) {
      for (const scenario of providerScenarios) {
        const latest = runs.filter((row) => {
          const [date, candidate, alias, id] = row
          return /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) &&
            candidate.split(/[\s/]+/).some((part) => part === version || part === `v${version}`) &&
            /\b[0-9a-f]{7,40}\b/i.test(candidate) && alias.startsWith(`${accountClass}-`) && id === scenario
        }).at(-1)
        if (!latest || latest[4] !== 'Pass' || !latest[5] || !latest[7]) failures.push(`${accountClass}:${scenario}`)
      }
    }
  }
  for (const host of meetingHosts) {
    for (const scenario of meetingScenarios) {
      // A recorded failure blocks until a later run of the same kind (same calendar provider, or the runner's
      // rows, which name none) replaces it; a Required cell also needs a Pass for this version.
      for (const calendar of new Set([...meetingCalendars(scenario), ''])) {
        const where = `${host}:${scenario}${calendar ? `:${calendar}-calendar` : ''}`
        const needsPass = meetingRequired.get(host).has(scenario) && meetingCalendars(scenario).includes(calendar)
        if (latestMeetingRun(host, scenario, calendar)?.result === 'Fail' || (needsPass && latestMeetingRun(host, scenario, calendar, version)?.result !== 'Pass')) failures.push(where)
      }
    }
  }
  for (const server of exchangeServers) {
    for (const [scenario, status] of exchangeCells.get(server)) {
      if (status === 'Required' ? latestExchangeRun(server, scenario, version)?.result !== 'Pass' : latestExchangeRun(server, scenario)?.result === 'Fail') failures.push(`${server}:${scenario}`)
    }
  }
  if (failures.length) throw new Error(`Live-provider evidence missing or not passing for ${version}:\n- ${failures.join('\n- ')}`)
  console.log(`Recorded live-provider evidence passes for Aerio ${version}. Review diagnostics and candidate commit before publication.`)
}

if (process.argv.includes('--require-exchange-evidence')) {
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  const failures = exchangeServers.flatMap((server) => [...exchangeCells.get(server).keys()]
    .filter((scenario) => latestExchangeRun(server, scenario, version)?.result !== 'Pass').map((scenario) => `${server}:${scenario}`))
  if (failures.length) throw new Error(`Exchange Server live evidence missing or not passing for ${version}:\n- ${failures.join('\n- ')}`)
  console.log(`Recorded Exchange Server evidence passes for Aerio ${version} on ${exchangeServers.join(', ')}. Review diagnostics and candidate commit before moving the rows to Required.`)
}
