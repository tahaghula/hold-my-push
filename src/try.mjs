// What would the gate have done with calls that were already made? It only judges them: nothing runs, nobody is asked.
import { decide } from './rules.mjs';

const json = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

/**
 * Reads the shell commands out of a Claude Code recording (.jsonl), a shell history, or plain text with one command per line.
 * A recording's other tools are left out: Claude Code allows most of them itself, so counting them would mislead.
 */
export function readCalls(text) {
  const calls = [];
  for (const line of text.replace(/\\\r?\n/g, '').split(/\r?\n/)) {
    const entry = line.startsWith('{') ? json(line) : null;
    if (entry) {
      const content = entry.message?.content;
      for (const part of Array.isArray(content) ? content : []) {
        if (part?.type === 'tool_use' && ['Bash', 'PowerShell'].includes(part.name) && typeof part.input?.command === 'string') calls.push({ tool: part.name, input: part.input, workspace: entry.cwd });
      }
      continue;
    }
    // zsh writes ": time:seconds;" in front, bash a line "#time" above, and the history command a number.
    const command = line.replace(/^: \d+:\d+;/, '').replace(/^ *\d+[* ] /, '').replace(/^\$ /, '').trim();
    if (command && !/^#\d+$/.test(command)) calls.push({ tool: 'Bash', input: { command } });
  }
  return calls;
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
