export const desktopAuditVisible = process.env.AERIO_TEST_VISIBLE === '1'

export function desktopAuditEnvironment() {
  return {
    ...process.env,
    NODE_ENV: 'test',
    AERIO_TEST_HIDDEN: desktopAuditVisible ? '0' : '1'
  }
}

// The chat service self-test runs in short-lived hidden webContents that Playwright also
// reports as windows; on a fresh profile one of them can be the "first" window and then
// close. This waits for a real application window instead.
export async function firstAppWindow(application, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    for (const page of application.windows()) {
      if (page.isClosed()) continue
      const url = page.url()
      if (url && url !== 'about:blank' && !url.startsWith('aerio-chat-service:')) return page
    }
    if (Date.now() > deadline) throw new Error('No application window opened')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
