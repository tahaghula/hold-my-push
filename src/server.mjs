// MCP over stdio: one JSON-RPC message per line.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const TOOL = {
  name: 'approve',
  description: [
    "Decides whether one tool call of a coding agent may run, and asks a person when the call isn't on the safe list. It never runs the call itself.",
    "The client uses it as its permission prompt (Claude Code: --permission-prompt-tool), for calls its own settings don't already allow or refuse. An agent doesn't need to call it, and calling it doesn't answer a held call: only a person does, from a terminal or Telegram.",
    'A safe call is allowed at once. Any other call blocks until the person answers, 10 minutes by default. No answer, or nobody to ask, means deny.',
    'Returns JSON as text: {"behavior":"allow","updatedInput":{...}} with the input unchanged, or {"behavior":"deny","message":"the reason"}. Each decision is logged.',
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
    if (method === 'tools/list') return send({ id, result: { tools: [TOOL] } });
    if (method === 'tools/call' && params?.name === TOOL.name) {
      const { tool_name: tool, input: args } = params.arguments ?? {};
      const result = typeof tool === 'string' && args && typeof args === 'object' ? await gate.approve(tool, args) : { behavior: 'deny', message: 'The request had no tool name or input.' };
      return send({ id, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
    }
    send({ id, error: { code: -32601, message: 'Method not found' } });
  });
  return lines;
}
