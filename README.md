# node-agent-meeting

A meeting room for several node-agents.

Each endpoint in the room is another node-agent bus. The meeting node registers itself there as
`meeting`, so agents on that bus can call:

```text
meeting.send { text: "..." }
meeting.list_members {}
meeting.messages {}
meeting.settings { action: "list" }
```

The room records the line and forwards it to every other configured endpoint as an
`agent.chat_no_wait` turn. The sending agent does not receive its own line back.

## Build and run

```bash
npm install
npm run build
NODE_AGENT_BUS_URL=ws://127.0.0.1:8788 \
NODE_AGENT_TOKEN=<local-bus-token> \
npm start
```

`NODE_AGENT_TOKEN` here is the token used to join the room's own bus. The UI endpoint token is
separate: use the **private node token** for the remote node-agent (the token that registers a node
inside that user's tenant). A shared bus token only registers a shared node and will not make the
room visible to that user's agent.

## Page

Open the node's `ui` capability in the node-agent web UI:

- add `label`, `url`, `token`, and the agent node name (default `agent`)
- reconnect or remove endpoints
- read the room conversation
- send a line as `webui`

Messages and endpoint configuration are stored in the node's private home directory as
`meeting.json`; the conversation is capped at the newest 1000 lines.

## Test

```bash
npm test
```

The test suite uses an in-memory remote-session double for endpoint/broadcast/persistence logic.
