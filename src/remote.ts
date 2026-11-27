// One outbound connection to another node-agent bus. The room registers itself there as the
// `meeting` node, so that bus's agent can call `meeting.send`; the same session then carries the
// room's broadcast back to that bus's `agent.chat_no_wait`.
import { randomUUID } from 'node:crypto';
import {
  WebSocketBusSession,
  type CallEnvelope,
  type NodeManifest,
  type Outcome,
} from '@node-agent/sdk';
import type { Endpoint } from './state.ts';

export interface RemoteSession {
  connect(manifest: NodeManifest, handler: (text: string) => Promise<unknown>): Promise<void>;
  callAgent(text: string): Promise<void>;
  close(): Promise<void>;
  readonly connected: boolean;
}

export type RemoteFactory = (endpoint: Endpoint) => RemoteSession;

const CALL_DEADLINE_MS = 60_000;
const CONNECT_TIMEOUT_MS = 10_000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class BusRemote implements RemoteSession {
  readonly #endpoint: Endpoint;
  #session: WebSocketBusSession | null = null;
  #connected = false;

  constructor(endpoint: Endpoint) {
    this.#endpoint = endpoint;
  }

  get connected(): boolean {
    return this.#connected;
  }

  async connect(manifest: NodeManifest, handler: (text: string) => Promise<unknown>): Promise<void> {
    if (this.#session !== null) throw new Error('remote session already connected');
    const session = new WebSocketBusSession({
      registerTimeoutMs: CONNECT_TIMEOUT_MS,
      reconnectDelayMs: 1_000,
      reconnectMaxDelayMs: 10_000,
    });
    this.#session = session;
    try {
      await session.connect(this.#endpoint.url, this.#endpoint.token);
      session.onCall((call) => this.#handleCall(session, call, handler));
      const scope = await session.register(manifest);
      if (scope !== 'private') {
        throw new Error(
          'the token registered a shared node; use the private node token for that user',
        );
      }
      this.#connected = true;
    } catch (error) {
      this.#connected = false;
      session.close().catch(() => undefined);
      this.#session = null;
      throw error;
    }
  }

  async #handleCall(
    session: WebSocketBusSession,
    call: CallEnvelope,
    handler: (text: string) => Promise<unknown>,
  ): Promise<void> {
    if (call.payload.cap !== 'send') {
      await session.reply(call, { ok: false, error: `unknown capability: ${call.payload.cap}` });
      return;
    }
    let outcome: Outcome;
    try {
      const raw = call.payload.args?.text;
      if (typeof raw !== 'string' || raw.trim() === '') throw new Error('meeting.send needs text');
      outcome = { ok: true, value: await handler(raw.trim()) };
    } catch (error) {
      outcome = { ok: false, error: errorText(error) };
    }
    await session.reply(call, outcome);
  }

  async callAgent(text: string): Promise<void> {
    const session = this.#session;
    if (session === null || !this.#connected) throw new Error('remote bus is not connected');
    const answer = await session.call({
      id: randomUUID(),
      type: 'call',
      to: this.#endpoint.agent,
      tenantId: '*',
      deadline: Date.now() + CALL_DEADLINE_MS,
      payload: {
        cap: 'chat_no_wait',
        args: { msg: { role: 'user', content: text }, priority: 'queue' },
      },
    });
    if (!answer.payload.ok) throw new Error(answer.payload.error ?? 'remote agent refused the message');
  }

  async close(): Promise<void> {
    this.#connected = false;
    const session = this.#session;
    this.#session = null;
    if (session !== null) await session.close();
  }
}

export const busRemoteFactory: RemoteFactory = (endpoint) => new BusRemote(endpoint);
