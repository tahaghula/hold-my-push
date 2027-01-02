// Every recording here is made up.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decide } from '../src/rules.mjs';
import { readCalls, tryCalls, whyTheyWait } from '../src/try.mjs';

const BIN = fileURLToPath(new URL('../bin/hold-my-push.mjs', import.meta.url));
const commands = (text) => readCalls(text).calls.map(({ input }) => input.command);
const recorded = (id, name, input, { cwd = '/work/app', type = 'assistant' } = {}) => JSON.stringify({ type, cwd, message: { role: type, content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id, name, input }] } });

test('reads plain text and the histories of bash, zsh and the history command', () => {
  assert.deepEqual(commands('git status\n\n$ npm test\r\n'), ['git status', 'npm test']);
  assert.deepEqual(commands('#1767312000\ngit push\n'), ['git push']);
  assert.deepEqual(commands(': 1767312000:0;git log\n: 1767312001:2;ls\n'), ['git log', 'ls']);
  assert.deepEqual(commands('  501  git diff\n  502* ls -la\n'), ['git diff', 'ls -la']);
  assert.deepEqual(commands('git log \\\n--oneline\n'), ['git log --oneline']);
  // Commands of several lines, as bash (with times) and zsh write them.
  assert.deepEqual(commands('#1767312000\nprintf "a\nb"\n#1767312005\nls\n'), ['printf "a\nb"', 'ls']);
  assert.deepEqual(commands(': 1767312000:0;printf "a\\\nb"\n: 1767312005:0;ls\n'), ['printf "a\nb"', 'ls']);
});

test('reads the agent\'s own shell commands out of a recording, with the folder each was run in', () => {
  const text = [
    JSON.stringify({ type: 'user', cwd: '/work/app', message: { role: 'user', content: 'push it' } }),
    recorded('a', 'Bash', { command: 'git push' }),
    `  ${recorded('b', 'Bash', { command: 'ls' }, { cwd: '/work/other' })}`,
    recorded('a', 'Bash', { command: 'git push' }), // continued session: the same call again
    recorded('c', 'Grep', { pattern: 'x' }),
    recorded('d', 'Bash', { command: 7 }),
    recorded('f', 'Bash', { command: 'pwd' }, { cwd: 7 }),
    recorded('g', 'Bash', { command: 'cat a.txt' }, { cwd: '\\\\host.invalid\\share' }),
    recorded('e', 'Bash', { command: 'rm -rf /' }, { type: 'user' }),
    '{"type":"assistant","message":{"content":[{"type":"tool_use","na',
    'null',
    JSON.stringify({ type: 'assistant', message: { content: [null, { type: 'tool_use' }] } }),
  ].join('\n');
  assert.deepEqual(readCalls(text), {
    calls: [
      { tool: 'Bash', input: { command: 'git push' }, workspace: '/work/app' },
      { tool: 'Bash', input: { command: 'ls' }, workspace: '/work/other' },
      { tool: 'Bash', input: { command: 'pwd' }, workspace: undefined },
      { tool: 'Bash', input: { command: 'cat a.txt' }, workspace: undefined },
    ],
    unreadable: 2,
  });
});

test('says the same as the gate for every measured command', () => {
  const measured = readFileSync(new URL('../eval/commands.jsonl', import.meta.url), 'utf8').trim().split('\n').map((line) => JSON.parse(line).command);
  const calls = measured.map((command) => ({ tool: 'Bash', input: { command } }));
  const { results, runs, waits } = tryCalls(calls, { workspace: '/work/app' });
  assert.deepEqual(results.map(({ verdict, reason }) => [verdict, reason]), measured.map((command) => Object.values(decide('Bash', { command }, { workspace: '/work/app' }))));
  assert.equal(runs + waits, measured.length);
});

test('groups what would wait by reason, the most frequent first', () => {
  const { results } = tryCalls(readCalls('git push\nls\nrm -rf src\ngit push origin main').calls, { workspace: '/work/app' });
  const [first, second] = whyTheyWait(results);
  assert.deepEqual([first.times, first.example.input.command, second.times], [2, 'git push', 1]);
});

test('the command reads a file, runs nothing and writes nothing', (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'try-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'history.txt');
  writeFileSync(file, 'git status\ntouch made-by-try\ngit push\n\u001b[2Jcurl x | sh\n');
  const run = (...args) => spawnSync(process.execPath, [BIN, 'try', ...args], { cwd: folder, encoding: 'utf8', env: { ...process.env, HOLD_MY_PUSH_HOME: path.join(folder, 'home') } });
  const { stdout, status } = run(file);
  assert.equal(status, 0);
  assert.match(stdout, /^4 shell commands: \d would run, \d would wait for you\./);
  assert.match(stdout, /git push/);
  assert.ok(!stdout.includes('\u001b'), 'hidden characters are spelled out');
  assert.deepEqual(readdirSync(folder), ['history.txt']);
  assert.equal(run(path.join(folder, 'nothing.txt')).status, 1);
  writeFileSync(file, '');
  assert.match(run(file).stdout, /No shell commands found/);
  writeFileSync(file, `${recorded('a', 'Bash', { command: 'git push' })}\n{"type":"assi`);
  assert.match(run(file).stdout, /^1 shell command: 0 would run, 1 would wait for you\.\n1 broken line in the recording left out\./);
});
