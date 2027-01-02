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
const commands = (text) => readCalls(text).map(({ input }) => input.command);
const recorded = (name, input, cwd = '/work/app') => JSON.stringify({ type: 'assistant', cwd, message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 't', name, input }] } });

test('reads plain text and the histories of bash, zsh and the history command', () => {
  assert.deepEqual(commands('git status\n\n$ npm test\r\n'), ['git status', 'npm test']);
  assert.deepEqual(commands('#1767312000\ngit push\n'), ['git push']);
  assert.deepEqual(commands(': 1767312000:0;git log\n: 1767312001:2;ls\n'), ['git log', 'ls']);
  assert.deepEqual(commands('  501  git diff\n  502* ls -la\n'), ['git diff', 'ls -la']);
  assert.deepEqual(commands('git log \\\n--oneline\n'), ['git log --oneline']);
});

test('reads the calls out of a recording, with the folder each was made in', () => {
  const text = [
    JSON.stringify({ type: 'user', cwd: '/work/app', message: { role: 'user', content: 'push it' } }),
    recorded('Bash', { command: 'git push' }),
    recorded('Bash', { command: 'ls' }, '/work/other'),
    recorded('Grep', { pattern: 'x' }),
    recorded('Bash', { command: 7 }),
    '{"half a line',
    JSON.stringify({ type: 'summary' }),
    JSON.stringify({ message: { content: [null, { type: 'tool_use' }, { type: 'tool_result', name: 'Bash', input: { command: 'rm -rf /' } }] } }),
  ].join('\n');
  const calls = readCalls(text);
  assert.deepEqual(calls.slice(0, 2), [
    { tool: 'Bash', input: { command: 'git push' }, workspace: '/work/app' },
    { tool: 'Bash', input: { command: 'ls' }, workspace: '/work/other' },
  ]);
  // A broken line isn't dropped in silence: it's judged as a command, and that waits.
  assert.equal(calls.length, 3);
  assert.equal(tryCalls(calls.slice(2), { workspace: '/work/app' }).waits, 1);
});

test('says the same as the gate for every measured command', () => {
  const measured = readFileSync(new URL('../eval/commands.jsonl', import.meta.url), 'utf8').trim().split('\n').map((line) => JSON.parse(line).command);
  const calls = measured.map((command) => ({ tool: 'Bash', input: { command } }));
  const { results, runs, waits } = tryCalls(calls, { workspace: '/work/app' });
  assert.deepEqual(results.map(({ verdict, reason }) => [verdict, reason]), measured.map((command) => Object.values(decide('Bash', { command }, { workspace: '/work/app' }))));
  assert.equal(runs + waits, measured.length);
});

test('groups what would wait by reason, the most frequent first', () => {
  const { results } = tryCalls(readCalls('git push\nls\nrm -rf src\ngit push origin main'), { workspace: '/work/app' });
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
  assert.match(stdout, /^4 calls: \d would run, \d would wait for you\./);
  assert.match(stdout, /git push/);
  assert.ok(!stdout.includes('\u001b'), 'hidden characters are spelled out');
  assert.deepEqual(readdirSync(folder), ['history.txt']);
  assert.equal(run(path.join(folder, 'nothing.txt')).status, 1);
  writeFileSync(file, '');
  assert.match(run(file).stdout, /No calls found/);
});
