// The room's durable state: the endpoints someone configured and the messages they exchanged.
// Tokens are part of the endpoint because the room needs them again after a process restart; the
// public views in `endpointView` deliberately leave them out.

export interface Endpoint {
  readonly id: string;
  readonly label: string;
  readonly url: string;
  readonly token: string;
  readonly agent: string;
}

export interface ChatMessage {
  readonly seq: number;
  readonly at: string;
  readonly from: string;
  readonly text: string;
}

export interface MeetingState {
  readonly version: 1;
  readonly nextSeq: number;
  readonly endpoints: Endpoint[];
  readonly messages: ChatMessage[];
}

export interface EndpointView {
  readonly id: string;
  readonly label: string;
  readonly url: string;
  readonly agent: string;
  readonly connected: boolean;
  readonly error: string | null;
}

/** How many messages are kept on disk. The room is a conversation, not an archive: a bounded tail
 *  keeps a long-running deployment from growing without limit. */
export const MAX_MESSAGES = 1000;

export function emptyState(): MeetingState {
  return { version: 1, nextSeq: 1, endpoints: [], messages: [] };
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

function endpointOf(value: unknown): Endpoint | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id);
  const url = text(raw.url);
  const token = text(raw.token);
  if (id === '' || url === '' || token === '') return null;
  return {
    id,
    url,
    token,
    label: text(raw.label) || labelFromUrl(url),
    agent: text(raw.agent) || 'agent',
  };
}

function messageOf(value: unknown): ChatMessage | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const seq = Number(raw.seq);
  const textValue = text(raw.text);
  if (!Number.isSafeInteger(seq) || seq < 1 || textValue === '') return null;
  const at = text(raw.at);
  return {
    seq,
    at: at === '' ? new Date(0).toISOString() : at,
    from: text(raw.from) || 'unknown',
    text: textValue,
  };
}

/** Read whatever a previous process wrote, keeping only usable entries. A corrupt or older file
 *  must not stop the node from opening its page. */
export function stateOf(value: unknown): MeetingState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return emptyState();
  const raw = value as Record<string, unknown>;
  const endpoints: Endpoint[] = [];
  const seen = new Set<string>();
  for (const one of Array.isArray(raw.endpoints) ? raw.endpoints : []) {
    const endpoint = endpointOf(one);
    if (endpoint !== null && !seen.has(endpoint.id)) {
      seen.add(endpoint.id);
      endpoints.push(endpoint);
    }
  }
  const messages: ChatMessage[] = [];
  const seenSeq = new Set<number>();
  for (const one of Array.isArray(raw.messages) ? raw.messages : []) {
    const message = messageOf(one);
    if (message !== null && !seenSeq.has(message.seq)) {
      seenSeq.add(message.seq);
      messages.push(message);
    }
  }
  messages.sort((a, b) => a.seq - b.seq);
  const highest = messages.at(-1)?.seq ?? 0;
  const savedNext = Number(raw.nextSeq);
  const nextSeq = Math.max(
    Number.isSafeInteger(savedNext) && savedNext > 0 ? savedNext : 1,
    highest + 1,
  );
  return {
    version: 1,
    nextSeq,
    endpoints,
    messages: messages.slice(-MAX_MESSAGES),
  };
}

export function labelFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host || parsed.href;
  } catch {
    return url;
  }
}

export function endpointView(endpoint: Endpoint, status?: { connected: boolean; error: string | null }): EndpointView {
  return {
    id: endpoint.id,
    label: endpoint.label,
    url: endpoint.url,
    agent: endpoint.agent,
    connected: status?.connected ?? false,
    error: status?.error ?? null,
  };
}
