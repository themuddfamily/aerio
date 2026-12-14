# Zoom and Webex live checks

This page is how to run `MEET-01` to `MEET-05` of the [live-provider matrix](live-provider-test-matrix.md#online-meeting-coverage) against real Zoom and Webex accounts. No run has been recorded yet. Unit tests mock both providers and prove nothing about the real services.

There are two parts:

1. An opt-in runner (`npm run test:live:meetings`) that drives Aerio's own vault, connectors, coordinator, and link store against the provider. It uses no calendar account and no Aerio window, so its best result is **Partial**.
2. A manual procedure in the Aerio app for what the runner cannot see: Settings, the event editor, the calendar event, the invitation, and the host's web portal. Only this part can produce a **Pass**.

## What you need

| | Zoom | Webex |
| --- | --- | --- |
| Test account | A disposable Zoom user. A free (Basic) user is enough. | A disposable Webex user with a Meetings license on a site. |
| App to create | Zoom App Marketplace › Develop › Build App › **General App**, managed by the **user** (not the account administrator) | developer.webex.com › My Webex Apps › Create a New App › **Integration** |
| Redirect URL (exact) | `http://localhost:47817/oauth/zoom` (enter it in the allow list too, if the app form has one) | `http://localhost:47818/oauth/webex` |
| Scopes | `meeting:write:meeting`, `meeting:read:meeting`, `meeting:update:meeting`, `meeting:delete:meeting`, `user:read:user` | `meeting:schedules_write`, `meeting:schedules_read`, `spark:people_read` |
| Publishing | Should not be needed for a user of the account that owns the app. Whether Zoom accepts the `http://localhost` redirect for an unpublished or a published app is one of the things this run establishes. | Not needed |
| Environment variables | `AERIO_LIVE_ZOOM_CLIENT_ID`, `AERIO_LIVE_ZOOM_CLIENT_SECRET` | `AERIO_LIVE_WEBEX_CLIENT_ID`, `AERIO_LIVE_WEBEX_CLIENT_SECRET` |

Ports 47817 and 47818 must be free on the test machine, and its default browser must be signed in to the test account (or ready to sign in). For `MEET-05` you also need a second account that may not host: a Webex user without a Meetings license, or a Zoom or Webex user whose administrator blocks the app. For the manual procedure you need a Google and a Microsoft calendar account from the matrix, each connected in Aerio with Calendar editing enabled, and a second mailbox to receive invitations.

Keep the client secrets in the process environment or a secret manager. Never put them in a file in the repository, in command arguments, or in evidence.

## Runner

```powershell
$env:AERIO_LIVE_TESTS = '1'
$env:AERIO_LIVE_ZOOM_CLIENT_ID = '<client id>';  $env:AERIO_LIVE_ZOOM_CLIENT_SECRET = '<client secret>'
$env:AERIO_LIVE_WEBEX_CLIENT_ID = '<client id>'; $env:AERIO_LIVE_WEBEX_CLIENT_SECRET = '<client secret>'
npm run test:live:meetings -- --run --output live-test-evidence
```

The runner opens the provider's consent page in the browser once per host. Approve it within five minutes. Options:

- `--host zoom` or `--host webex`: run one host. The default is both, and every selected host must have its two variables.
- `--alias-suffix b`: record the account as `zoom-b` / `webex-b` instead of `-a`.
- `--revoke-check`: also run `MEET-04`. After the lifecycle checks the runner pauses and asks you to remove Aerio's access in the provider (Zoom: remove the app under App Marketplace › Manage › Added Apps; Webex: remove the integration's access in the account's integration settings. The menu names are the providers' and may have moved.). Press Enter, and approve the second consent page when it opens.
- `--no-host-permission`: the signed-in account is the one that may not host. Only `MEET-01` and `MEET-05` run.

Without `AERIO_LIVE_TESTS=1` and `--run`, or without the variables for a selected host, the runner exits with status 1, says which variables are missing, contacts nothing, and writes nothing.

What it does on the account:

| Scenario | Runner check | Not covered (manual) |
| --- | --- | --- |
| `MEET-01` | The OAuth code flow with PKCE over the loopback redirect, the scope check on the token response, the profile read, then Disconnect. For Zoom it confirms the old token is refused afterwards. | The consent page's scope list, what Settings shows, and the refusal for a registration that lacks a scope. |
| `MEET-02` | Creates one meeting a week ahead through the coordinator, searches for it by its marker, counts meetings with that marker (must be 1), changes its title and time, and cancels it, reading the meeting back after each step. For Webex it confirms the integration tag was stored. | The calendar event, the invitation, the host portal, Remove, and Delete with the option off. |
| `MEET-03` | Sends the create request, drops the response, reopens the link store, and saves twice more. Exactly one create request may be sent and exactly one meeting may carry the marker. | The same against a real calendar save, with the network cut by hand. |
| `MEET-04` | With `--revoke-check`: the next save is refused as revoked, the account shows the reconnect state, and reconnecting restores the search. | The messages in the editor and Settings, and that existing events keep their links. |
| `MEET-05` | With `--no-host-permission`: the create is refused definitely (not "unconfirmed"), no attempt record remains, and no meeting was created. | The message in the editor, and that no calendar event was written. |

The report also records how long the provider took to list a new meeting (`listedOnFirstSearch`, `searchesUntilListed`, `millisecondsUntilListed`) and whether the token response listed scopes. Those answer two of the open questions in [online-meetings.md](../features/meetings/online-meetings.md#verification-and-limits).

Every meeting the runner creates is titled `Aerio live check …` and is deleted before it exits, including a meeting whose response was dropped and any created by a failed check. If a deletion fails, the runner says so and exits with status 1; delete the remaining `Aerio live check` meetings in the provider's web portal. The temporary vault is encrypted with a key that exists only in the runner's process and is deleted with the temporary profile. The runner also disconnects (and, for Zoom, revokes) its grant at the end.

The output directory gets a JSON report and Markdown rows in the execution-log column order. Both contain only aliases, the version and commit, the operating system, timestamps, fixed result codes, counts, booleans, and durations. They contain no tokens, client values, account identity, meeting ids, join links, or provider messages. Rows are `Partial` or `Fail` with tester `automated-runner`; the runner never writes `Pass` and never edits the matrix.

## Manual procedure

Use a build of the candidate commit. In **Settings › Online meetings**, enter the same client ID and secret (unless the build includes a registration). Run every step once per host. Run `MEET-02` and `MEET-03` once on a Google calendar and once on a Microsoft calendar. Export diagnostics after each scenario.

### MEET-01 Meeting-host connection

1. Click **Connect**. On the consent page, compare the listed permissions with the scopes above.
2. Back in Settings, confirm the connected account's name or address is shown.
3. Create a second app registration without `meeting:delete:meeting` (Zoom) or `meeting:schedules_read` (Webex), enter it, and connect. Expected: the connection is refused. Zoom names the missing scope; note what Webex shows.
4. Restore the full registration, connect, schedule one meeting (`MEET-02` step 1), then click **Disconnect**. Expected: Settings shows the host as not connected and the meeting still exists in the host portal. That Zoom refuses the old token afterwards is checked by the runner.

### MEET-02 Hosted meeting lifecycle

1. Create an event next week with one attendee (the second mailbox), click **Add Zoom** or **Add Webex**, and save.
2. In the host's web portal, confirm exactly one meeting exists for that time and that its description/agenda contains `Scheduled from Aerio (reference aerio-…)`.
3. Confirm the event in Aerio, the event in the calendar provider's web client, and the attendee's invitation all show the join link, meeting number, passcode, and dial-in numbers (where the account has audio conferencing).
4. Change the title and the time and save. Confirm the portal meeting changed and there is still one.
5. Synchronize, restart Aerio, and confirm the event still shows the meeting.
6. Click **Remove** on the meeting and save. Confirm the portal meeting is gone and the event has no join block.
7. Add a meeting again and delete the event with *Cancel the meeting* on. Confirm the portal meeting is gone.
8. Add a meeting again, turn *Cancel the meeting* off, and delete the event. Confirm the portal meeting remains. Delete it in the portal.

### MEET-03 Duplicate prevention after an uncertain outcome

1. Create an event with a meeting. Click **Save** and cut the network immediately (disable the adapter, or block `api.zoom.us` / `webexapis.com` with a firewall rule a moment after the click). If the save fails before the request left, the error is not "did not confirm"; repeat until it is.
2. Expected: *"… did not confirm whether the meeting was created … Save again"*, and the event is not saved.
3. Restore the network and save again. Then quit Aerio, reopen it, open the event, and save a third time.
4. In the portal, count the meetings with this event's title and time. Expected: exactly one.
5. For the failed calendar write: create another event with a meeting, and make the calendar write fail (revoke the calendar account's access in Google or Microsoft just before saving, then reconnect). Save again. Expected: one meeting, reused.

### MEET-04 Revoked meeting-host credential

1. With an event that already has a meeting, remove Aerio's access in the provider (see `--revoke-check` above).
2. Edit that event's time and save; add a meeting to a new event and save; delete a third event that has a meeting. Expected: each explains that access was revoked and tells you to reconnect, and the edited event is unchanged.
3. Settings shows **Reconnect**. Reconnect, and repeat the save. Expected: it works, and events that already had meetings still show their links.

### MEET-05 Host permissions

1. Connect the account that may not host and add a meeting to a new event.
2. Expected: a refusal that mentions host permission, a license, or a scope. No event is created, and the portal shows no new meeting.

## Recording results

Add one row per scenario and host to the [execution log](live-provider-test-matrix.md#execution-log), with the alias (`zoom-a`, `webex-a`), the commit and version, the diagnostics filename, and your initials. For `MEET-02` and `MEET-03` add one row per calendar provider and name the calendar account alias (`gmail-a`, `microsoft-365-a`) in the notes.

- Record **Pass** only when the manual procedure met every pass criterion of the scenario on the candidate commit. The runner's rows may be added as they are; they stay `Partial`.
- Record **Fail** with an issue link when any step failed, including a runner failure such as `second-create-request-sent`.
- Change a coverage cell from `Beta` only as a deliberate decision to make the scenario a release gate.

`npm run test:live-matrix` rejects a Zoom or Webex row that is incomplete, dated in the future, a `Pass` without a diagnostics file, a `Pass` attributed to `automated-runner`, or a calendar-scenario `Pass` that names no calendar account. It prints how many scenarios have a recorded Pass per host. `npm run verify:live-evidence` fails while the latest recorded run of any Zoom or Webex scenario is a `Fail`, and requires a Pass for the current version for every cell marked `Required`.
