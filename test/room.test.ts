import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MeetingRoom, normalizeUrl } from '../src/room.ts';
import { remoteManifest } from '../src/manifest.ts';
import type { RemoteFactory, RemoteSession } from '../src/remote.ts';
import type { Endpoint } from '../src/state.ts';

class FakeRemote implements RemoteSession {
  readonly calls: string[] = [];
  connected = true;
  handler: ((text: string) => Promise<unknown>) | null = null;
  closed = false;

  async connect(_manifest: unknown, handler: (text: string) => Promise<unknown>): Promise<void> {
    this.handler = handler;
    this.connected = true;
  }

  async callAgent(text: string): Promise<void> {
    this.calls.push(text);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.connected = false;
  }

  async receive(text: string): Promise<unknown> {
    assert.notEqual(this.handler, null);
    return await this.handler!(text);
  }
}

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'meeting-test-'));
  const remotes = new Map<string, FakeRemote>();
  const factory: RemoteFactory = (endpoint: Endpoint) => {
    const remote = new FakeRemote();
    remotes.set(endpoint.id, remote);
    return remote;
  };
  return { home, remotes, factory, room: new MeetingRoom(home, undefined, factory) };
}

test('adds endpoints and broadcasts to every configured agent', async () => {
  const { home, remotes, room } = fixture();
  try {
    await room.addEndpoint({ label: 'A', url: 'ws://127.0.0.1:8001', token: 'a', agent: 'agent' });
    await room.addEndpoint({ label: 'B', url: 'ws://127.0.0.1:8002', token: 'b', agent: 'agent' });
    const endpoints = room.listEndpoints();
    assert.equal(endpoints.length, 2);
    assert.equal(endpoints[0]?.connected, true);
    assert.equal('token' in (endpoints[0] ?? {}), false);

    const result = await room.send('hello', 'webui');
    assert.equal(result.delivered, 2);
    assert.deepEqual(result.failed, []);
    assert.equal(result.message.from, 'webui');
    assert.deepEqual([...remotes.values()].map((one) => one.calls), [
      ['[meeting] webui: hello'],
      ['[meeting] webui: hello'],
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('does not echo a remote message back to its sender', async () => {
  const { home, remotes, room } = fixture();
  try {
    await room.addEndpoint({ label: 'A', url: 'ws://127.0.0.1:8001', token: 'a' });
    await room.addEndpoint({ label: 'B', url: 'ws://127.0.0.1:8002', token: 'b' });
    const [aId, bId] = room.listEndpoints().map((one) => one.id);
    assert.ok(aId);
    assert.ok(bId);
    const result = await room.receive(aId, 'from A');
    assert.equal(result.delivered, 1);
    assert.equal(result.message.from, 'A');
    assert.deepEqual(remotes.get(aId)?.calls, []);
    assert.deepEqual(remotes.get(bId)?.calls, ['[meeting] A: from A']);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('broadcasts to the agent on the room own bus and skips it for its own send', async () => {
  const home = mkdtempSync(join(tmpdir(), 'meeting-test-'));
  const remotes = new Map<string, FakeRemote>();
  const local: string[] = [];
  const factory: RemoteFactory = (endpoint) => {
    const remote = new FakeRemote();
    remotes.set(endpoint.id, remote);
    return remote;
  };
  const room = new MeetingRoom(home, undefined, factory, async (message) => {
    local.push(`${message.from}:${message.text}`);
  });
  try {
    await room.addEndpoint({ label: 'A', url: 'ws://127.0.0.1:8001', token: 'a' });
    const first = await room.send('from ui', 'webui');
    assert.equal(first.delivered, 2);
    assert.deepEqual(local, ['webui:from ui']);
    assert.equal(remotes.values().next().value?.calls.length, 1);

    const second = await room.send('from agent', 'agent', true);
    assert.equal(second.delivered, 1);
    assert.deepEqual(local, ['webui:from ui']);

    const [aId] = room.listEndpoints().map((one) => one.id);
    assert.ok(aId);
    await room.receive(aId, 'remote line');
    assert.deepEqual(local, ['webui:from ui', 'A:remote line']);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('persists endpoints and the conversation tail', async () => {
  const home = mkdtempSync(join(tmpdir(), 'meeting-test-'));
  try {
    const remotes = new Map<string, FakeRemote>();
    const factory: RemoteFactory = (endpoint) => {
      const remote = new FakeRemote();
      remotes.set(endpoint.id, remote);
      return remote;
    };
    const first = new MeetingRoom(home, undefined, factory);
    await first.addEndpoint({ label: 'A', url: 'ws://127.0.0.1:8001', token: 'secret' });
    await first.send('remember me', 'webui');

    const second = new MeetingRoom(home, undefined, factory);
    await second.ready();
    assert.equal(second.listEndpoints().length, 1);
    assert.equal(second.listEndpoints()[0]?.label, 'A');
    const page = second.listMessages();
    assert.equal(page.latest, 1);
    assert.equal(page.messages[0]?.text, 'remember me');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('lists the local agent and every configured endpoint as members', async () => {
  const home = mkdtempSync(join(tmpdir(), 'meeting-test-'));
  try {
    const remotes = new Map<string, FakeRemote>();
    const factory: RemoteFactory = (endpoint) => {
      const remote = new FakeRemote();
      remotes.set(endpoint.id, remote);
      return remote;
    };
    const room = new MeetingRoom(home, undefined, factory, async () => undefined);
    await room.addEndpoint({ label: 'A', url: 'ws://127.0.0.1:8001', token: 'a', agent: 'agent-a' });
    const members = room.listMembers('local-agent');
    assert.equal(members.length, 2);
    assert.deepEqual(members[0], {
      id: 'local',
      label: 'local agent',
      url: '',
      agent: 'local-agent',
      connected: true,
      error: null,
      local: true,
    });
    assert.equal(members[1]?.label, 'A');
    assert.equal(members[1]?.agent, 'agent-a');
    assert.equal(members[1]?.local, false);
    assert.equal('token' in (members[1] ?? {}), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('remote manifest exposes the room page and member tools', () => {
  assert.deepEqual(Object.keys(remoteManifest('0.1.3').caps).sort(), [
    'list_members',
    'messages',
    'send',
    'settings',
    'ui',
  ]);
});

test('normalizes bus addresses', () => {
  assert.equal(normalizeUrl('http://127.0.0.1:8788'), 'ws://127.0.0.1:8788/');
  assert.equal(normalizeUrl('127.0.0.1:8788'), 'ws://127.0.0.1:8788/');
  assert.throws(() => normalizeUrl('ftp://example.com/bus'), /ws/);
});
