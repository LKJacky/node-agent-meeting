import type { NodeManifest, ToolArgs } from '@node-agent/sdk';

/** The capability a remote agent uses to put a line into the room. The room registers under the
 *  same name on every configured bus, so `meeting.send` means the same thing everywhere. */
export const SEND_SCHEMA: ToolArgs = {
  type: 'object',
  properties: {
    text: {
      type: 'string',
      minLength: 1,
      maxLength: 20000,
      description: 'the message to put in the room',
    },
  },
  required: ['text'],
  description:
    'Send one message to the meeting room and broadcast it to every other configured node-agent',
};

const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="#4f46e5" d="M4 5h16v11H7l-3 3V5Z"/><path stroke="#22c55e" d="M8 9h8M8 12h5"/></svg>';

/** What the room registers as on a remote bus. It intentionally exposes only `send`: the remote
 *  agent needs one way to speak, not the room's local configuration surface. */
export function remoteManifest(version: string): NodeManifest {
  return {
    packageId: 'meeting',
    name: 'meeting',
    caps: { send: SEND_SCHEMA },
    desc: 'A shared room where configured node-agents exchange messages',
    version,
    publisher: 'node-agent',
    icon: ICON,
  };
}
