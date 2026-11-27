// meeting: a room shared by several node-agents. The page configures remote bus URL + token pairs;
// every configured bus gets a `meeting` node, so its agent can call `meeting.send`. A send is
// recorded once and then fanned out to the other agents with `agent.chat_no_wait`.
import { readFileSync } from 'node:fs';
import {
  Node,
  requireBindings,
  type NodeContext,
  type NodeHandlers,
  type ToolArgs,
} from '@node-agent/sdk';
import { MeetingRoom } from './room.ts';

const NODE_ID = 'meeting';
const PANEL = 'ui';
const LOCAL_AGENT = 'agent';
const PAGE = readFileSync(new URL('./ui.html', import.meta.url), 'utf8');

export class MeetingNode extends Node {
  constructor(ctx: NodeContext) {
    super(ctx);
  }

  #room(): MeetingRoom {
    return requireBindings(this.ctx).bind(
      'room',
      (scope) =>
        new MeetingRoom(
          scope.home,
          (topic, value) => scope.publish(topic, value),
          undefined,
          async (message) => {
            await this.ctx.call(LOCAL_AGENT, 'chat_no_wait', {
              msg: {
                role: 'user',
                content: `[meeting] ${message.from}: ${message.text}`,
              },
              priority: 'queue',
            });
          },
        ),
    );
  }

  async #settings(args: ToolArgs): Promise<unknown> {
    const room = this.#room();
    await room.ready();
    const action = typeof args.action === 'string' ? args.action : 'list';
    if (action === 'list') return { endpoints: room.listEndpoints() };
    if (action === 'add') return { endpoints: await room.addEndpoint(args) };
    if (action === 'remove') return { endpoints: await room.removeEndpoint(args.id) };
    if (action === 'reconnect') return { endpoints: await room.reconnect(args.id) };
    throw new Error(`unknown settings action: ${action}`);
  }

  async #messages(args: ToolArgs): Promise<unknown> {
    const room = this.#room();
    await room.ready();
    return room.listMessages(args.after, args.limit);
  }

  async #members(): Promise<unknown> {
    const room = this.#room();
    await room.ready();
    return { members: room.listMembers(LOCAL_AGENT) };
  }

  readonly handlers: NodeHandlers = {
    send: async (args: ToolArgs) => {
      const room = this.#room();
      await room.ready();
      return await room.send(args.text, this.ctx.from, this.ctx.from === LOCAL_AGENT);
    },
    settings: (args: ToolArgs) => this.#settings(args),
    messages: (args: ToolArgs) => this.#messages(args),
    list_members: () => this.#members(),
    [PANEL]: () => PAGE.replace('__MEETING_NODE__', () => NODE_ID),
  };
}

export default MeetingNode;
