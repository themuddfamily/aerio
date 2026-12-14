# Exchange Server (EWS) live validation

This is the procedure for the Exchange rows of the [live-provider test matrix](live-provider-test-matrix.md#exchange-server-ews-coverage): what to prepare, one command for the automated checks, the manual steps that complete each `EWS-*` scenario, and how to record the results. The feature is described in [exchange-ews.md](../features/mail/exchange-ews.md).

**Status: not run.** No live Exchange result has been recorded. The unit suites and this runner's own tests use the in-process fixture on `127.0.0.1`, which is not a server and proves nothing about real Exchange. The runner refuses loopback addresses for that reason.

## What you need

One on-premises server for each matrix row, reachable over HTTPS from the test machine with a certificate that machine trusts:

| Row | Server | Reported build |
| --- | --- | --- |
| `exchange-2016` | Exchange Server 2016 | 15.1.x |
| `exchange-2019` | Exchange Server 2019 | 15.2.x below 15.2.2562 |
| `exchange-se` | Exchange Server Subscription Edition | 15.2.2562 or later |

The runner compares the build the server reports with the row and fails `EWS-AUTH-01` on a mismatch. A build of 15.2.2562 or later can also be Exchange 2019 CU15, so confirm the edition on the server before recording an `exchange-se` result.

On each server:

- A disposable mailbox that nothing else uses during the run. Never use a personal mailbox: `EWS-CONFLICT-01` creates and deletes items.
- More than 512 messages in the Inbox (or the folder named by `syncFolder`), with no mail arriving during the run.
- The default Calendar and Contacts folders, writable by the test user.
- Autodiscover published for the mailbox's domain.
- NTLM or Basic enabled on the EWS virtual directory. Extended Protection must be off for NTLM (see the limitations in exchange-ews.md).

The manual steps also need:

- Outlook and Outlook on the web (OWA) signed in to the same mailbox.
- For `EWS-DISC-01`: test domains that publish Autodiscover only at `https://<domain>/autodiscover`, only at `autodiscover.<domain>`, only by the HTTP redirect method, only by the `_autodiscover._tcp` SRV record, one whose redirect or SRV target is in another domain, and one with no Autodiscover.
- For `EWS-AUTH-01`: administrator access to turn Basic and NTLM on and off on the EWS virtual directory and to reset the mailbox password, a Kerberos-only virtual directory, an Exchange 2010 server (or a recorded reason why none is available), and for the hybrid case a tenant that issues OAuth tokens for the on-premises EWS resource.
- For `EWS-SYNC-01`: administrator access to move the mailbox to another database.

## Automated checks

1. Copy [live-exchange-config.example.json](live-exchange-config.example.json) to `.env.exchange-live.local.json` in the repository root (ignored by Git) and keep one account per server you have. The file holds aliases and variable names only.

   | Field | Meaning |
   | --- | --- |
   | `alias` | Starts with the account class and a hyphen, for example `exchange-2019-a` |
   | `accountClass` | `exchange-2016`, `exchange-2019`, or `exchange-se` |
   | `credentialEnv` | Name of the environment variable with this account's credential JSON; must start with `AERIO_LIVE_EXCHANGE_` |
   | `scenarios` | Optional subset of `EWS-DISC-01`, `EWS-AUTH-01`, `EWS-SYNC-01`, `EWS-CONFLICT-01`; all four by default |
   | `syncFolder` | Optional: `inbox` (default), `sentitems`, `drafts`, `deleteditems`, `junkemail`, or `archive` |
   | `expectDiscovery` | Optional: `found` (default), `confirm-redirect`, or `not-found`, for the extra discovery test domains |
   | `expectSource` | Optional: `domain`, `autodiscover-host`, `http-redirect`, or `srv` |
   | `expectAuth` | Optional: `ntlm`, `basic`, or `bearer`; the method the connection must end up using |

2. Set each account's variable to its credential JSON. Keep credentials in the process environment or your secret manager, never in the account file, command arguments, evidence, or the repository.

   ```json
   {"type":"exchange","email":"test-mailbox@example.test","username":"EXAMPLE\\test-mailbox","password":"TEST_MAILBOX_PASSWORD","ewsUrl":"https://mail.example.test/EWS/Exchange.asmx","auth":"auto"}
   ```

   `auth` is `auto`, `ntlm`, `basic`, or `bearer`. `username` defaults to the email address. A hybrid account uses `"auth":"bearer"` with `"bearerToken"` instead of `password`. `trustedHosts` optionally lists hosts outside the email domain that Autodiscover may send the password to; leave it out to check that discovery stops and asks first.

3. Run:

   ```powershell
   $env:AERIO_LIVE_TESTS = '1'
   $env:AERIO_LIVE_EXCHANGE_ACCEPT_MUTATIONS = '1'   # only for EWS-CONFLICT-01, on a disposable mailbox
   npm run test:live:exchange -- --run
   ```

   `--config <file>` and `--output <directory>` replace the defaults (`.env.exchange-live.local.json` and `live-test-evidence/`). Without the opt-in variable, `--run`, the account file, or a credential variable, the command prints "No Exchange server is configured for live checks", contacts nothing, writes nothing, and exits with status 2. It exits with status 1 when a check fails.

What each check does, through the same Autodiscover and EWS client code Aerio uses:

| Scenario | Automated check | Changes the mailbox |
| --- | --- | --- |
| `EWS-DISC-01` | Runs Autodiscover for the address and compares the outcome with `expectDiscovery`/`expectSource`; a found EWS host must match the configured one | No |
| `EWS-AUTH-01` | Connects with the configured method, reads the Inbox, and checks the negotiated method and that the reported build matches the row | No |
| `EWS-SYNC-01` | Lists the folder with `SyncFolderItems` in pages of 100, requires more than 512 items with none duplicated and the folder's total count, resumes from the checkpoint saved after page 2 on a new connection and compares the result, then confirms an invalid sync state is refused with `ErrorInvalidSyncStateData` | No |
| `EWS-CONFLICT-01` | Creates one contact and one event named `Aerio live check <random>`, changes each, sends a second change with the old `ChangeKey` and `NeverOverwrite`, requires `ErrorIrresolvableConflict` and an unchanged server copy, then hard-deletes both | Yes; skipped (Blocked) without `AERIO_LIVE_EXCHANGE_ACCEPT_MUTATIONS=1` |

The event is created in 2035 without attendees, and nothing is sent. If the clean-up fails, the check fails and the JSON report gives the marker so you can delete the two items by hand.

The output directory receives a JSON report and a Markdown file of execution-log rows. They contain aliases, version and commit, operating system, timestamps, counts, the authentication method, the server build, and fixed result categories. They do not contain credentials, addresses, host names, item identities or content, or raw server errors.

**The automated result is Partial at most.** Each scenario's pass criteria include behavior in Aerio's own windows and in Outlook that the runner does not exercise. A Partial row can be added to the execution log as supporting evidence, but it does not complete the scenario, and the matrix validator rejects a Pass whose tester is `automated-runner`.

## Manual steps for each scenario

Use a packaged or `npm run build` build of the commit you will record. Export diagnostics before and after each scenario as in the matrix's clean-room procedure.

### EWS-DISC-01 Autodiscover

1. For each of the four single-method test domains: **Add mail account › Connect Exchange Server**, enter the address and password, choose **Find my server**. Pass: the EWS URL is found and **Connect** succeeds with it.
2. Cross-domain domain: choose **Find my server**. Pass: Aerio stops and shows the other host before anything is sent to it (confirm in that host's IIS log that no authenticated request arrived). **Trust … and continue** then completes discovery.
3. Domain without Autodiscover: Pass: the screen lists every attempt with its reason, and **Enter the EWS URL instead** connects with the URL typed by hand.

### EWS-AUTH-01 Authentication matrix

1. With NTLM and Basic both enabled, connect with **Automatic**. Pass: **Settings › Mail account › Exchange server** shows NTLM.
2. Connect a fresh profile with **NTLM (Windows)**, then against a virtual directory offering only Negotiate, then with **Basic over HTTPS**. Pass: each connects and syncs mail.
3. Refusals. Pass: each of these is refused before an account is stored, with its own message rather than a wrong-password message: a Kerberos-only virtual directory; **Basic** chosen while Basic is turned off; an `http://` EWS URL; an Exchange 2010 server.
4. Expiry. With the account syncing and one Calendar edit made while offline, reset the mailbox password on the server (or let the hybrid token expire) and reconnect. Pass: the account shows **Sign-in needed**, local mail stays readable, and the queued edit stays queued. Enter the new password or token in **Settings › Mail account › Exchange server**. Pass: sync resumes and the queued edit reaches the server once.

### EWS-SYNC-01 Large folders and checkpoints

1. Record the Inbox item count from OWA. Connect the account and let the first sync finish. Pass: Aerio's Inbox count equals the server's and the health check reports no missing or duplicate messages.
2. Remove the account, connect again, and end the Aerio process from Task Manager while the Inbox is still listing. Reopen Aerio. Pass: sync continues without starting the folder over (in the server's IIS log, the first `SyncFolderItems` request after the restart is not followed by a second full listing; the request count for the folder stays near the item count divided by 100), and the final count again equals the server's.
3. Move the mailbox to another database (`New-MoveRequest`) or restore it, then send one new message and delete one old message in OWA. Choose **Sync now**. Pass: the folder is listed again, the new message appears once, the deleted one is gone, and the count equals the server's.

### EWS-CONFLICT-01 ChangeKey conflicts

1. Create an event and a contact in Aerio and wait for them to appear in Outlook.
2. Disconnect the test machine from the network. Edit the event's title and the contact's company in Aerio. Edit the same two items differently in Outlook on another machine. Reconnect.
3. Pass: both changes appear under **Settings › Mail account › Exchange server › changes to review** with the server's version shown, and neither item changed on the server.
4. Choose **Keep my version** for the event and **Keep server version** for the contact. Pass: Outlook and OWA show Aerio's title on the event and Outlook's company on the contact, and Aerio shows the same after **Sync now**.
5. Repeat steps 2 to 4 with a delete in Aerio instead of an edit. Pass: the delete reaches review instead of removing the item that Outlook changed, and both resolutions converge in Outlook and OWA.

The other columns of the Exchange table (`AUTH-02`, `SYNC-02` to `SYNC-05`, `SYNC-09`, `DRAFT-01`, `DRAFT-04`, `SEND-01`, `SEND-02`, the `CAL-*`, `CONTACT-*`, and `PROD-*` scenarios) are run by hand against the same mailbox with the pass criteria in the matrix's scenario table. The runner has no check for them.

## Recording results

Add one row per server and scenario to the matrix's execution log, with the alias, the package version and commit, the diagnostics filename, a note, and your initials:

```text
| 2027-01-15 | 0123abc / 0.5.0 | exchange-2019-a | EWS-SYNC-01 | Pass | exchange-2019-a-sync.zip | 2,140 items; kill and mailbox move steps done | AB |
```

Record `Pass` only when every step of the scenario's manual procedure passed on that server. Record `Fail` with an issue link, or `Blocked` with the reason, otherwise. Do not edit the `Beta` cells of the coverage table to record a result; the execution log is the record.

Then check the log:

| Command | Checks |
| --- | --- |
| `npm run test:live-matrix` | The Exchange table's structure and every recorded Exchange row (date, commit and version, known scenario, result word, diagnostics, tester). Prints how many scenarios per server have a recorded Pass. |
| `npm run verify:live-evidence:exchange` | Every cell of the three Exchange rows has a Pass for the current package version as its latest result. Fails and lists what is missing otherwise. |
| `npm run verify:live-evidence` | The release gate. Exchange cells marked `Beta` are not required, but a recorded Exchange `Fail` blocks it until a rerun passes. A cell changed to `Required` needs a Pass. |

When `verify:live-evidence:exchange` passes, change the three rows from `Beta` to `Required` in the coverage table and in the test-accounts table, and update the "not run" statements in the matrix and in exchange-ews.md.
