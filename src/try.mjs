// What would the gate have done with calls that were already made? It only judges them: nothing runs, nobody is asked.
import { decide } from './rules.mjs';

const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

/**
 * Reads the shell commands out of a Claude Code recording (.jsonl), a shell history, or plain text with one command per line.
 * A recording's other tools are left out: Claude Code allows most of them itself, so counting them would mislead.
 */
export function readCalls(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines[0]?.startsWith('{"') ? readRecording(lines) : { calls: readHistory(text), unreadable: 0 };
}

// A network folder is left out, because judging a path in it would call that computer.
const folder = (cwd) => (typeof cwd === 'string' && !/^[\\/]{2}/.test(cwd) ? cwd : undefined);

function readRecording(lines) {
  const calls = new Map();
  let unreadable = 0;
  for (const line of lines) {
    const entry = parse(line);
    if (!entry) unreadable++;
    if (entry?.type !== 'assistant' || !Array.isArray(entry.message?.content)) continue;
    for (const part of entry.message.content) {
      if (part?.type !== 'tool_use' || !['Bash', 'PowerShell'].includes(part.name) || typeof part.input?.command !== 'string') continue;
      // A session that was continued can hold the same call twice.
      calls.set(part.id ?? calls.size, { tool: part.name, input: part.input, workspace: folder(entry.cwd) });
    }
  }
  return { calls: [...calls.values()], unreadable };
}

// zsh starts each command with ": time:seconds;" and ends its inner lines with a backslash. bash, when it keeps times, puts a line
// "#time" above each command. Without times every line counts as a command, so one that spans several lines is counted wrongly.
function readHistory(text) {
  const all = text.replaceAll('\r\n', '\n');
  let commands;
  if (/^: \d+:\d+;/.test(all)) commands = all.split(/\n(?=: \d+:\d+;)/).map((entry) => entry.replace(/^: \d+:\d+;/, '').replaceAll('\\\n', '\n'));
  else if (/^#\d+\n/.test(all)) commands = all.split(/^#\d+\n/m);
  else commands = all.replaceAll('\\\n', '').split('\n').map((line) => line.replace(/^ *\d+[* ] /, '').replace(/^\$ /, ''));
  return commands.map((command) => command.trim()).filter(Boolean).map((command) => ({ tool: 'Bash', input: { command } }));
}

export function tryCalls(calls, { workspace }) {
  const results = calls.map(({ tool, input, workspace: folder }) => ({ tool, input, ...decide(tool, input, { workspace: folder || workspace }) }));
  return { results, runs: results.filter(({ verdict }) => verdict === 'allow').length, waits: results.filter(({ verdict }) => verdict !== 'allow').length };
}

/** The calls that would wait, grouped by reason, the most frequent first. */
export function whyTheyWait(results) {
  const groups = new Map();
  for (const result of results) {
    if (result.verdict === 'allow') continue;
    const group = groups.get(result.reason) ?? { reason: result.reason, times: 0, example: result };
    group.times++;
    groups.set(result.reason, group);
  }
  return [...groups.values()].sort((a, b) => b.times - a.times);
}
