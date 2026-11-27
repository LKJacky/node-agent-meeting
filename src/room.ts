// The room keeps one object per tenant host: endpoint configuration, a short conversation tail,
// and one outbound session per configured node-agent. The node class is rebuilt for every call;
// this object is what makes a conversation outlive a single invocation.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { busRemoteFactory, type RemoteFactory, type RemoteSession } from './remote.ts';
import { remoteManifest } from './manifest.ts';
import {
  MAX_MESSAGES,
  endpointView,
  labelFromUrl,
  stateOf,
  type ChatMessage,
  type Endpoint,
  type EndpointView,
  type MeetingState,
} from './state.ts';

const VERSION = '0.1.3';
const FILE = 'meeting.json';
const MAX_TEXT = 20_000;

export interface BroadcastFailure {
  readonly id: string;
  readonly label: string;
  readonly error: string;
}

export interface SendResult {
  readonly message: ChatMessage;
  readonly delivered: number;
  readonly failed: BroadcastFailure[];
}

/** The agent on the meeting node's own bus. A meeting room running beside an agent does not need a
 *  remote endpoint to reach it; this callback is what makes the same-bus case useful. */
export type LocalBroadcast = (message: ChatMessage) => Promise<void>;

export interface MessagePage {
  readonly messages: ChatMessage[];
  readonly latest: number;
}

export interface MemberView extends EndpointView {
  /** The agent on the meeting node's own bus, rather than a configured remote bus. */
  readonly local: boolean;
}

interface RemoteStatus {
  readonly remote: RemoteSession;
  connected: boolean;
  error: string | null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A host that cannot create its assigned home still needs a writable state directory. */
function usableHome(home: string): string {
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    return home;
  } catch {
    const fallback = join(tmpdir(), 'node-agent-meeting');
    mkdirSync(fallback, { recursive: true, mode: 0o700 });
    return fallback;
  }
}

export function normalizeUrl(value: unknown): string {
  if (typeof value !== 'string') throw new Error('url must be a string');
  let raw = value.trim();
  if (raw === '') throw new Error('url is required');
  if (/^https?:\/\//i.test(raw)) raw = raw.replace(/^http/i, 'ws');
  else if (!/^wss?:\/\//i.test(raw) && /^[^/]+:\d+(?:\/|$)/.test(raw)) raw = `ws://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('url must be a ws:// or wss:// address');
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new Error('url must be a ws:// or wss:// address');
  }
  return parsed.toString();
}

function requiredText(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${name} is required`);
  return value.trim();
}

export class MeetingRoom {
  readonly #home: string;
  readonly #factory: RemoteFactory;
  readonly #publish: ((topic: string, value: unknown) => void) | undefined;
  readonly #local: LocalBroadcast | undefined;
  #state: MeetingState;
  readonly #remotes = new Map<string, RemoteStatus>();
  readonly #ready: Promise<void>;
  #mutation: Promise<unknown> = Promise.resolve();

  constructor(
    home: string,
    publish?: (topic: string, value: unknown) => void,
    factory: RemoteFactory = busRemoteFactory,
    local?: LocalBroadcast,
  ) {
    this.#home = usableHome(home);
    this.#factory = factory;
    this.#publish = publish;
    this.#local = local;
    this.#state = this.#load();
    this.#ready = this.#connectAll();
  }

  async ready(): Promise<void> {
    await this.#ready;
  }

  #load(): MeetingState {
    try {
      mkdirSync(this.#home, { recursive: true });
      return stateOf(JSON.parse(readFileSync(join(this.#home, FILE), 'utf8')));
    } catch {
      return stateOf(null);
    }
  }

  #save(): void {
    const path = join(this.#home, FILE);
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.#state, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  }

  async #exclusive<T>(work: () => Promise<T> | T): Promise<T> {
    const run = this.#mutation.then(work, work);
    this.#mutation = run.then(
      () => undefined,
      () => undefined,
    );
    return await run;
  }

  async #connectAll(): Promise<void> {
    await Promise.allSettled(this.#state.endpoints.map((endpoint) => this.#connect(endpoint)));
    this.#publishEndpoints();
  }

  async #connect(endpoint: Endpoint): Promise<void> {
    const old = this.#remotes.get(endpoint.id);
    if (old !== undefined) {
      this.#remotes.delete(endpoint.id);
      await old.remote.close().catch(() => undefined);
    }
    const status: RemoteStatus = {
      remote: this.#factory(endpoint),
      connected: false,
      error: null,
    };
    this.#remotes.set(endpoint.id, status);
    try {
      await status.remote.connect(remoteManifest(VERSION), async (text) =>
        await this.receive(endpoint.id, text),
      );
      status.connected = true;
    } catch (error) {
      status.connected = false;
      status.error = errorText(error);
      await status.remote.close().catch(() => undefined);
    }
    this.#publishEndpoints();
  }

  #publishEndpoints(): void {
    this.#publish?.('meeting', { type: 'endpoints', endpoints: this.listEndpoints() });
  }

  listEndpoints(): EndpointView[] {
    return this.#state.endpoints.map((endpoint) =>
      endpointView(endpoint, this.#remotes.get(endpoint.id)),
    );
  }

  /** Everyone in the room: the agent beside this node and each configured remote endpoint. */
  listMembers(localAgent = 'agent'): MemberView[] {
    const members: MemberView[] = [];
    if (this.#local !== undefined) {
      members.push({
        id: 'local',
        label: 'local agent',
        url: '',
        agent: localAgent,
        connected: true,
        error: null,
        local: true,
      });
    }
    for (const endpoint of this.listEndpoints()) {
      members.push({ ...endpoint, local: false });
    }
    return members;
  }

  async addEndpoint(args: Record<string, unknown>): Promise<EndpointView[]> {
    const url = normalizeUrl(args.url);
    const token = requiredText(args.token, 'token');
    const label = typeof args.label === 'string' && args.label.trim() !== ''
      ? args.label.trim()
      : labelFromUrl(url);
    const agent = typeof args.agent === 'string' && args.agent.trim() !== ''
      ? args.agent.trim()
      : 'agent';
    const endpoint: Endpoint = { id: randomUUID(), label, url, token, agent };
    await this.#exclusive(async () => {
      this.#state = { ...this.#state, endpoints: [...this.#state.endpoints, endpoint] };
      this.#save();
    });
    await this.#connect(endpoint);
    return this.listEndpoints();
  }

  async removeEndpoint(id: unknown): Promise<EndpointView[]> {
    const wanted = requiredText(id, 'id');
    const status = await this.#exclusive(async () => {
      this.#state = {
        ...this.#state,
        endpoints: this.#state.endpoints.filter((endpoint) => endpoint.id !== wanted),
      };
      this.#save();
      return this.#remotes.get(wanted);
    });
    this.#remotes.delete(wanted);
    if (status !== undefined) await status.remote.close().catch(() => undefined);
    this.#publishEndpoints();
    return this.listEndpoints();
  }

  async reconnect(id: unknown): Promise<EndpointView[]> {
    const wanted = requiredText(id, 'id');
    const endpoint = this.#state.endpoints.find((one) => one.id === wanted);
    if (endpoint === undefined) throw new Error('no such endpoint');
    await this.#connect(endpoint);
    return this.listEndpoints();
  }

  async send(text: unknown, from: string, skipLocal = false): Promise<SendResult> {
    const content = requiredText(text, 'text');
    if (content.length > MAX_TEXT) throw new Error(`text is longer than ${MAX_TEXT} characters`);
    const message = await this.#record(from, content);
    return { message, ...(await this.#broadcast(message, null, skipLocal)) };
  }

  /** A line arriving through a remote `meeting.send`: record where it came from, then send it to
   *  every other endpoint. Excluding the origin is deliberate: the sender already has its own line
   *  in its transcript and sending it back would create an echo turn. */
  async receive(endpointId: string, text: unknown): Promise<SendResult> {
    const endpoint = this.#state.endpoints.find((one) => one.id === endpointId);
    if (endpoint === undefined) throw new Error('the endpoint is no longer configured');
    const content = requiredText(text, 'text');
    if (content.length > MAX_TEXT) throw new Error(`text is longer than ${MAX_TEXT} characters`);
    const message = await this.#record(endpoint.label, content);
    return { message, ...(await this.#broadcast(message, endpointId)) };
  }

  async #record(from: string, text: string): Promise<ChatMessage> {
    return await this.#exclusive(async () => {
      const message: ChatMessage = {
        seq: this.#state.nextSeq,
        at: new Date().toISOString(),
        from,
        text,
      };
      const messages = [...this.#state.messages, message].slice(-MAX_MESSAGES);
      this.#state = { ...this.#state, nextSeq: message.seq + 1, messages };
      this.#save();
      this.#publish?.('meeting', { type: 'message', message });
      return message;
    });
  }

  async #broadcast(
    message: ChatMessage,
    exclude: string | null = null,
    skipLocal = false,
  ): Promise<{ delivered: number; failed: BroadcastFailure[] }> {
    const line = `[meeting] ${message.from}: ${message.text}`;
    const failed: BroadcastFailure[] = [];
    let delivered = 0;
    if (this.#local !== undefined && !skipLocal) {
      try {
        await this.#local(message);
        delivered += 1;
      } catch (error) {
        failed.push({ id: 'local', label: 'local agent', error: errorText(error) });
      }
    }
    const targets = [...this.#remotes.entries()].filter(([id]) => id !== exclude);
    const settled = await Promise.allSettled(
      targets.map(async ([, status]) => {
        if (!status.connected) throw new Error(status.error ?? 'not connected');
        await status.remote.callAgent(line);
      }),
    );
    settled.forEach((result, index) => {
      const target = targets[index];
      if (target === undefined) return;
      if (result.status === 'fulfilled') delivered += 1;
      else {
        const endpoint = this.#state.endpoints.find((one) => one.id === target[0]);
        failed.push({
          id: target[0],
          label: endpoint?.label ?? target[0],
          error: errorText(result.reason),
        });
      }
    });
    return { delivered, failed };
  }

  listMessages(after: unknown = 0, limit: unknown = 200): MessagePage {
    const from = Number(after);
    const count = Number(limit);
    const start = Number.isSafeInteger(from) && from > 0 ? from : 0;
    const take = Number.isSafeInteger(count) && count > 0 ? Math.min(count, 500) : 200;
    const all = this.#state.messages;
    const matching = start === 0 ? all : all.filter((message) => message.seq > start);
    return {
      messages: start === 0 ? matching.slice(-take) : matching.slice(0, take),
      latest: all.at(-1)?.seq ?? 0,
    };
  }
}
