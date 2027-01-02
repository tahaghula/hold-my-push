// Runs the real program over stdio, the way an agent does.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Gate } from '../src/gate.mjs';
import { Store, describe } from '../src/store.mjs';

const BIN = fileURLToPath(new URL('../bin/hold-my-push.mjs', import.meta.url));

function folder(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'gate-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function start(t, env = {}) {
  const home = folder(t);
  const environment = { ...process.env, HOLD_MY_PUSH_HOME: home, TELEGRAM_BOT_TOKEN: '', ...env };
  const child = spawn(process.execPath, [BIN, 'serve'], { env: environment, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
  });
  t.after(() => new Promise((resolve) => child.once('close', resolve).kill()));
  let id = 0;
  const call = (method, params) =>
    new Promise((resolve) => {
      waiting.set(++id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const approve = async (command) => JSON.parse((await call('tools/call', { name: 'approve', arguments: { tool_name: 'Bash', input: { command } } })).result.content[0].text);
  const held = async (args = {}) => JSON.parse((await call('tools/call', { name: 'list_held_calls', arguments: args })).result.content[0].text).held;
  const cli = (...args) => execFileSync(process.execPath, [BIN, ...args], { env: environment, encoding: 'utf8', stdio: 'pipe' });
  const pending = async () => {
    for (let n = 0; n < 200; n++) {
      const [request] = new Store(home).pending();
      if (request) return request.code;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('no request appeared');
  };
  const log = () => readFileSync(path.join(home, 'decisions.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  return { home, call, approve, held, cli, pending, log };
}

test('introduces itself and lists its tools', async (t) => {
  const { call } = start(t);
  assert.equal((await call('initialize', { protocolVersion: '2025-06-18' })).result.protocolVersion, '2025-06-18');
  const { tools } = (await call('tools/list')).result;
  assert.deepEqual(tools.map((tool) => tool.name), ['approve', 'list_held_calls']);
  for (const tool of tools) for (const [name, field] of Object.entries(tool.inputSchema.properties)) assert.ok(field.description, `${name} has no description`);
  assert.equal((await call('nope')).error.code, -32601);
});

test('a safe call runs at once and is logged', async (t) => {
  const { approve, log } = start(t);
  assert.deepEqual(await approve('git status'), { behavior: 'allow', updatedInput: { command: 'git status' } });
  assert.equal(log()[0].outcome, 'allowed');
});

test('a risky call waits for the answer given in a terminal, and leaves nothing behind but the log', async (t) => {
  const { home, approve, cli, pending, log } = start(t);
  const answer = approve('git push');
  const code = await pending();
  assert.match(cli('pending'), /git push/);
  cli('approve', code);
  assert.equal((await answer).behavior, 'allow');
  assert.deepEqual(readdirSync(path.join(home, 'requests')), []);
  assert.throws(() => cli('approve', code), /No request has that code/);
  assert.deepEqual([log()[0].outcome, log()[0].by], ['approved', 'terminal']);
});

test('a refusal reaches the agent', async (t) => {
  const { approve, cli, pending } = start(t);
  const answer = approve('git push');
  cli('deny', await pending());
  assert.match((await answer).message, /denied/);
});

test('refuses to start when its folder is inside the project, where the agent could answer itself', (t) => {
  const project = folder(t);
  const link = path.join(folder(t), 'elsewhere');
  symlinkSync(project, link, 'junction');
  for (const home of [path.join(project, 'requests'), path.join(link, 'requests')]) {
    const env = { ...process.env, HOLD_MY_PUSH_HOME: home };
    const run = spawnSync(process.execPath, [BIN, 'serve'], { cwd: project, env, encoding: 'utf8', timeout: 10_000 });
    assert.equal(run.status, 1, home);
    assert.match(run.stderr, /must be outside the folder/);
  }
});

test('no answer means no', async (t) => {
  const { approve, log } = start(t, { HOLD_MY_PUSH_WAIT_MINUTES: '0.02' });
  assert.match((await approve('git push')).message, /Nobody answered/);
  assert.equal(log()[0].outcome, 'expired');
});

test('a safe call does not wait behind a question', async (t) => {
  const { approve, cli, pending } = start(t);
  const risky = approve('git push');
  const code = await pending();
  assert.equal((await approve('git status')).behavior, 'allow');
  cli('deny', code);
  await risky;
});

test('a call that cannot be logged does not run', async () => {
  const store = {
    log() {
      throw new Error('disk full');
    },
  };
  assert.equal((await new Gate({ store, workspace: '/work/app' }).approve('Bash', { command: 'ls' })).behavior, 'deny');
});

test('only the first answer counts, and only for its own request and in time', (t) => {
  const store = new Store(folder(t));
  const request = store.create({ tool: 'Bash', input: {}, reason: '', waitMs: 1000, now: 0 });
  assert.throws(() => store.answer(request, true, 'x', 1000), /expired/);
  assert.throws(() => store.answer({ ...request, id: 'another' }, true, 'x', 0), /over/);
  store.answer(request, false, 'x', 0);
  assert.throws(() => store.answer(request, true, 'x', 0), /already/);
  assert.equal(store.answerTo(request).approved, false);
  assert.throws(() => store.read('../../x'), /six digits/);
});

test('the person sees everything the tool was given, with hidden characters spelled out', () => {
  const text = describe({ tool: 'Remote', input: { command: 'ls \u001b[2K', host: 'production', sudo: true }, reason: 'x' });
  assert.match(text, /ls \\u\{1b\}\[2K/);
  assert.match(text, /^> host: production\n> sudo: true$/m);
});

test('the agent can read what became of each held call, and only those', async (t) => {
  const { approve, held, cli, pending } = start(t, { HOLD_MY_PUSH_WAIT_MINUTES: '0.05' });
  assert.deepEqual(await held(), []);
  await approve('git status');
  for (const answer of ['approve', 'deny']) {
    const call = approve(`git push origin ${answer}`);
    const code = await pending();
    assert.equal((await held()).at(-1).state, 'waiting');
    cli(answer, code);
    await call;
  }
  await approve('git push origin nobody');
  assert.deepEqual((await held()).map(({ call, state }) => [JSON.parse(call).command, state]), [
    ['git push origin approve', 'approved'],
    ['git push origin deny', 'denied'],
    ['git push origin nobody', 'expired'],
  ]);
});

test('reading held calls gives the agent nothing to answer with and changes nothing', async (t) => {
  const { home, call, approve, held, cli, pending } = start(t);
  const files = () => readdirSync(home, { recursive: true }).sort().map((name) => [String(name), statSync(path.join(home, String(name))).isFile() && readFileSync(path.join(home, String(name)), 'utf8')]);
  const answer = approve('git push');
  const code = await pending();
  const request = new Store(home).read(code);
  const before = files();
  const attempts = [
    {}, { code }, { approve: code }, { code, approved: true }, { id: request.id, state: 'approved' }, { tool_name: 'Bash', input: { command: 'git push' } },
    { __proto__: null, held: [] }, { command: `hold-my-push approve ${code}` },
  ];
  for (const args of attempts) {
    const [entry, ...rest] = await held(args);
    assert.deepEqual(rest, []);
    assert.deepEqual(Object.keys(entry).sort(), ['call', 'state', 'tool'], 'nothing else may reach the agent');
    assert.equal(entry.state, 'waiting');
    const shown = JSON.stringify(entry);
    for (const secret of [code, request.id, request.reason, home, String(request.expires)]) assert.ok(!shown.includes(secret), `it shows ${secret}`);
  }
  for (const name of ['list_held_calls ', 'answer', 'deny', 'store.answer', 'constructor']) {
    assert.ok((await call('tools/call', { name, arguments: { code, approved: true } })).error, name);
  }
  assert.deepEqual(files(), before, 'reading wrote something');
  cli('deny', code);
  assert.equal((await answer).behavior, 'deny');
});

test('a decision that could not be logged is refused and shown as failed, whatever the person said', async () => {
  for (const [answer, expires] of [[{ approved: true }, 1000], [{ approved: false }, 1000], [null, 0]]) {
    const store = {
      create: () => ({ expires: Date.now() + expires }),
      answerTo: () => answer,
      remove() {},
      log() {
        throw new Error('disk full');
      },
    };
    const gate = new Gate({ store, workspace: '/work/app', pollMs: 1 });
    assert.equal((await gate.approve('Bash', { command: 'git push' })).behavior, 'deny');
    assert.equal(gate.held[0].state, 'failed');
  }
});

test('what it remembers stays small', async () => {
  const store = { create: () => ({ expires: 0 }), remove() {}, log() {} };
  const gate = new Gate({ store, workspace: '/work/app' });
  for (let n = 0; n < 60; n++) await gate.approve('Bash', { command: `git push ${n} ${'x'.repeat(5000)}` });
  assert.equal(gate.held.length, 50);
  assert.match(gate.held[0].call, /git push 10 /);
  assert.ok(gate.held.every(({ call }) => call.length === 300));
});
