/**
 * Local type declarations for `@xmpp/client` 0.14, which ships no types of its own.
 * Only the surface Aerio uses is declared (electron/chat/providers/xmpp.ts and its tests);
 * extend it here when the adapter starts using more of the library.
 */
declare module '@xmpp/client' {
  import type { EventEmitter } from 'node:events'

  /** An XML element (ltx). */
  export interface Element {
    name: string
    // Attribute values arrive from the network; ltx itself types them loosely.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    attrs: Record<string, any>
    children: Array<Element | string>
    parent: Element | null
    is(name: string, xmlns?: string): boolean
    getName(): string
    getNS(): string | undefined
    getChild(name: string, xmlns?: string): Element | undefined
    getChildren(name: string, xmlns?: string): Element[]
    getChildElements(): Element[]
    getChildText(name: string, xmlns?: string): string | null
    getText(): string
    text(): string
    append(...nodes: Array<Element | string>): void
    toString(): string
  }

  /** A parsed XMPP address. */
  export interface JID {
    local: string
    domain: string
    resource: string
    getLocal(unescape?: boolean): string
    getDomain(): string
    getResource(): string
    bare(): JID
    equals(other: JID): boolean
    toString(unescape?: boolean): string
  }

  export interface Credentials { username?: string; password?: string; token?: string }

  /** Called once the server has advertised its SASL mechanisms; `authenticate` sends the chosen credentials. */
  export type CredentialsFactory = (
    authenticate: (credentials: Credentials, mechanism: string, userAgent?: Element) => Promise<void>,
    mechanisms: string[],
    fast: unknown,
    entity: Client
  ) => Promise<void>

  export interface Options {
    service?: string
    domain?: string
    lang?: string
    timeout?: number
    resource?: string
    username?: string
    password?: string
    credentials?: Credentials | CredentialsFactory
  }

  export interface Reconnect extends EventEmitter {
    delay: number
    start(): void
    stop(): void
  }

  export interface IQCaller {
    request(stanza: Element, timeout?: number): Promise<Element>
    get(child: Element, to?: string, timeout?: number): Promise<Element>
    set(child: Element, to?: string, timeout?: number): Promise<Element>
  }

  export interface StreamManagement {
    enabled: boolean
    id: string
    inbound: number
    outbound: number
    allowResume: boolean
  }

  export type Status = 'online' | 'offline' | 'connecting' | 'connect' | 'opening' | 'open' | 'closing' | 'close' | 'disconnecting' | 'disconnect'

  export interface Client extends EventEmitter {
    options: Options
    status: Status
    jid: JID | null
    socket: unknown
    reconnect: Reconnect
    iqCaller: IQCaller
    streamManagement: StreamManagement
    isSecure(): boolean
    connect(service: string): Promise<void>
    start(): Promise<JID>
    stop(): Promise<void>
    send(element: Element): Promise<void>
  }

  export function client(options?: Options): Client
  export function jid(address: string): JID
  export function jid(local: string, domain: string, resource?: string): JID
  export function xml(name: string, attrs?: Record<string, unknown> | null, ...children: Array<Element | string | number | null | undefined | false>): Element
}
