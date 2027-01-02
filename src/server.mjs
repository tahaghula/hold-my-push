// MCP over stdio: one JSON-RPC message per line.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const APPROVE = {
  name: 'approve',
  description: [
    "Decides whether one tool call of a coding agent may run, and asks a person when the call isn't on the safe list. It never runs the call itself.",
    "The client uses it as its permission prompt (Claude Code: --permission-prompt-tool), for calls its own settings don't already allow or refuse. An agent doesn't need to call it, and calling it doesn't answer a held call: only a person does.",
    'A safe call is allowed at once. Any other call blocks until the person answers. They see one question at a time and have 10 minutes for each, unless set otherwise. No answer, or any fault on the way, means deny.',
    'Returns JSON as text: {"behavior":"allow","updatedInput":{...}} with the input unchanged, or {"behavior":"deny","message":"the reason"}. The decision is logged first; if that fails, the answer is deny.',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      tool_name: { type: 'string', description: 'The tool the agent wants to use, by its name in the client, such as Bash or Write.' },
      input: { type: 'object', description: 'The full input of that tool call, such as {"command":"git push"}. The person sees every field.' },
      tool_use_id: { type: 'string', description: "The client's id for the call. Accepted because clients send it; it doesn't affect the decision." },
    },
    required: ['tool_name', 'input'],
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};
const LIST = {
  name: 'list_held_calls',
  description: [
    'Lists the last 50 tool calls held for a person since this server started, and what became of each. All agents that use this server share one list.',
    'Use it before reporting back, to say truthfully which steps waited, were denied or got no answer, or when the client gave up on a call that was still waiting. Calls allowed at once are not listed.',
    "It only reads. It doesn't answer, change or repeat a request, and it doesn't remind the person.",
    'Returns JSON as text, oldest first: {"held":[{"tool":"Bash","call":"{\\"command\\":\\"git push\\"}","state":"waiting"}]}. "call" is the input, cut at 300 characters. "state" is waiting (asked, or still in line behind another question), approved, denied, expired (no answer in time) or failed (asking or logging did not work). Only approved calls were allowed to run; whether one did is for its own result to say.',
  ].join('\n'),
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};
const VERSION = '2025-06-18';
const PACKAGE = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export function serve(gate, { input = process.stdin, output = process.stdout } = {}) {
  const send = (message) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const lines = createInterface({ input });
  lines.on('line', async (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return send({ id: null, error: { code: -32700, message: 'Parse error' } });
    }
    const { id, method, params } = message ?? {};
    if (id === undefined) return; // a notification needs no reply
    if (method === 'initialize') {
      return send({ id, result: { protocolVersion: VERSION, capabilities: { tools: {} }, serverInfo: { name: 'hold-my-push', version: PACKAGE.version } } });
    }
    if (method === 'ping') return send({ id, result: {} });
    if (method === 'tools/list') return send({ id, result: { tools: [APPROVE, LIST] } });
    const reply = (value) => send({ id, result: { content: [{ type: 'text', text: JSON.stringify(value) }] } });
    if (method === 'tools/call' && params?.name === LIST.name) return reply({ held: gate.held });
    if (method === 'tools/call' && params?.name === APPROVE.name) {
      const { tool_name: tool, input: args } = params.arguments ?? {};
      const result = typeof tool === 'string' && args && typeof args === 'object' ? await gate.approve(tool, args) : { behavior: 'deny', message: 'The request had no tool name or input.' };
      return reply(result);
    }
    send({ id, error: { code: -32601, message: 'Method not found' } });
  });
  return lines;
}
