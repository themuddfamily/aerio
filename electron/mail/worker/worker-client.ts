import { Worker } from 'node:worker_threads'
import type { MailWorkerEvent } from '@shared/types/mail-types'
import type {
  MailWorkerCommand,
  MailWorkerResult,
  WorkerEventMessage,
  WorkerResponse,
  WorkerCredentialRequest,
  WorkerOpenPgpRequest,
  AccountCredential
} from './mail-protocol'

type WorkerMessage = WorkerResponse | WorkerEventMessage | WorkerCredentialRequest | WorkerOpenPgpRequest
export type OpenPgpProtector = (request: Omit<WorkerOpenPgpRequest, 'kind' | 'id'>) => Promise<string>

export class MailWorkerClient {
  private readonly worker: Worker
  private pending = new Map<string, { resolve: (value: MailWorkerResult) => void; reject: (error: Error) => void }>()

  constructor(
    workerPath: string,
    private readonly credentialProvider: (accountId: string) => Promise<AccountCredential>,
    private readonly eventHandler: (event: MailWorkerEvent) => void,
    private readonly openPgpProtector?: OpenPgpProtector
  ) {
    this.worker = new Worker(workerPath)
    this.worker.on('message', (message: WorkerMessage) => void this.onMessage(message))
    this.worker.on('error', (error) => {
      const reason = new Error(error instanceof Error ? error.message : String(error), { cause: error })
      for (const request of this.pending.values()) request.reject(reason)
      this.pending.clear()
    })
    this.worker.on('exit', (code) => {
      if (code === 0) return
      const error = new Error(`The mail worker stopped unexpectedly (${code})`)
      for (const request of this.pending.values()) request.reject(error)
      this.pending.clear()
    })
  }

  private async onMessage(message: WorkerMessage) {
    if (message.kind === 'event') {
      this.eventHandler(message.event)
      return
    }
    if (message.kind === 'credential-request') {
      try {
        const credential = await this.credentialProvider(message.accountId)
        this.worker.postMessage({ kind: 'credential-response', id: message.id, credential })
      } catch (error) {
        this.worker.postMessage({ kind: 'credential-response', id: message.id, error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    if (message.kind === 'openpgp-request') {
      try {
        if (!this.openPgpProtector) throw new Error('OpenPGP is not available. The message was not sent; your draft is kept.')
        const { kind: _kind, id: _id, ...request } = message
        this.worker.postMessage({ kind: 'openpgp-response', id: message.id, message: await this.openPgpProtector(request) })
      } catch (error) {
        this.worker.postMessage({ kind: 'openpgp-response', id: message.id, error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    const request = this.pending.get(message.id)
    if (!request) return
    this.pending.delete(message.id)
    if (message.error) request.reject(new Error(message.error.message))
    else request.resolve(message.result)
  }

  request<T extends MailWorkerResult = void>(command: MailWorkerCommand) {
    const id = crypto.randomUUID()
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject
      })
      this.worker.postMessage({ kind: 'request', id, command })
    })
  }

  async close() {
    try { await this.request({ type: 'shutdown' }) } finally { await this.worker.terminate() }
  }

  async terminate() {
    for (const request of this.pending.values()) request.reject(new Error('The mail worker was closed'))
    this.pending.clear()
    await this.worker.terminate()
  }
}
