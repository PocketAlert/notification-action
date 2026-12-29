'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');

const { startMockServer } = require('./mock-server');

const ENTRY = path.resolve(__dirname, '../index.js');

function parseOutputs(text) {
  const outputs = {};
  for (const [, name, , value] of text.matchAll(/^(\w+)<<(ghadelimiter_\S+)\n([\s\S]*?)\n\2$/gm)) outputs[name] = value;
  return outputs;
}

async function run(t, inputs, handler, { onSpawn } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'action-'));
  const server = await startMockServer(handler);
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true });
  });
  writeFileSync(path.join(dir, 'output'), '');
  writeFileSync(path.join(dir, 'chart.png'), 'PNGDATA');
  const env = { PATH: process.env.PATH, GITHUB_OUTPUT: path.join(dir, 'output'), GITHUB_WORKSPACE: dir, POCKETALERT_BASE_URL: server.url };
  for (const [name, value] of Object.entries({ token: 'secret-key', ...inputs })) env[`INPUT_${name.toUpperCase()}`] = value;

  const child = spawn(process.execPath, [ENTRY], { env });
  let log = '';
  child.stdout.on('data', (chunk) => (log += chunk));
  child.stderr.on('data', (chunk) => (log += chunk));
  onSpawn?.(child, server);
  const code = await new Promise((resolve) => child.on('close', resolve));
  return { code, log, calls: server.calls, outputs: parseOutputs(readFileSync(env.GITHUB_OUTPUT, 'utf8')) };
}

const created = (body = {}) => ({ status: 201, body: { tid: 'm1', priority: 0, ...body } });
const message = { title: 'Build', message: 'Done' };
const pending = { tid: 'q1', message_tid: 'm2', status: 'pending', answer: null };
const answering = (final) => ({ method, url }) =>
  method === 'POST' && url === '/v1/ask' ? { status: 201, body: pending } : { body: { ...pending, ...final } };

describe('notifications', { concurrency: true }, () => {
  test('v1.0.0 inputs send the same request', async (t) => {
    const result = await run(t, { ...message, application_id: 'app', device_id: 'dev' }, () => created());
    assert.equal(result.code, 0, result.log);
    const [call] = result.calls;
    assert.equal(`${call.method} ${call.url}`, 'POST /v1/messages');
    assert.equal(call.headers.token, 'secret-key');
    assert.deepEqual(call.json, { ...message, application_id: 'app', device_id: 'dev' });
    assert.equal(result.outputs.success, 'true');
    assert.equal(result.outputs.message_id, 'm1');
    assert.equal(JSON.parse(JSON.parse(result.outputs.response)).tid, 'm1');
    assert.ok(!result.log.includes('secret-key'));
  });

  test('level, buttons and schedule', async (t) => {
    const result = await run(
      t,
      { ...message, level: 'high', actions: 'view:Open:https://example.com', delay: '1d' },
      () => created({ scheduled: true, deliver_at_utc: '2027-01-01T00:00:00Z' }),
    );
    assert.deepEqual(result.calls[0].json, {
      ...message,
      level: 'high',
      actions: [{ type: 'view', label: 'Open', value: 'https://example.com' }],
      delay: '86400s',
    });
    assert.equal(result.outputs.scheduled, 'true');
    assert.equal(result.outputs.deliver_at, '2027-01-01T00:00:00Z');
  });

  test('image URL goes as JSON, a file as multipart', async (t) => {
    const byUrl = await run(t, { ...message, image: 'https://example.com/a.png' }, () => created());
    assert.equal(byUrl.calls[0].json.image, 'https://example.com/a.png');

    const byFile = await run(t, { ...message, image: 'chart.png', actions: 'copy:A:b' }, () => created());
    assert.match(byFile.calls[0].headers['content-type'], /^multipart\/form-data/);
    assert.match(byFile.calls[0].raw, /filename="chart\.png"\r\nContent-Type: image\/png\r\n\r\nPNGDATA/);
    assert.match(byFile.calls[0].raw, /name="actions"\r\n\r\n\[\{"type":"copy"/);

    const missing = await run(t, { ...message, image: 'nope.png' }, () => created());
    assert.equal(missing.code, 1);
    assert.match(missing.log, /::error::Image not found: nope\.png/);
  });

  test('warns when critical is delivered as high', async (t) => {
    const result = await run(t, { ...message, level: 'critical' }, () => created({ priority: 1 }));
    assert.equal(result.code, 0);
    assert.match(result.log, /::warning::Critical alerts need a paid plan/);
  });

  test('an API error fails the step once, without a retry', async (t) => {
    const result = await run(t, message, () => ({ status: 500, body: { error: 'boom' } }));
    assert.equal(result.code, 1);
    assert.equal(result.calls.length, 1);
    assert.match(result.log, /::error::boom \(HTTP 500\)/);
    assert.equal(result.outputs.success, 'false');
  });

  test('fail_on_error: false keeps the job green', async (t) => {
    const limit = { status: 429, body: { error: 'Daily message limit reached' }, headers: { 'Retry-After': '30142' } };
    const result = await run(t, { ...message, fail_on_error: 'false' }, () => limit);
    assert.equal(result.code, 0);
    assert.equal(result.calls.length, 1);
    assert.match(result.log, /::warning::Daily message limit reached/);
    assert.equal(result.outputs.success, 'false');
  });

  test('a short 429 is retried', async (t) => {
    const result = await run(t, message, (_, calls) =>
      calls.length === 1 ? { status: 429, body: {}, headers: { 'Retry-After': '1' } } : created(),
    );
    assert.equal(result.code, 0, result.log);
    assert.equal(result.calls.length, 2);
  });

  test('redirects are not followed', async (t) => {
    const result = await run(t, message, () => ({ status: 302, headers: { Location: '/elsewhere' } }));
    assert.equal(result.code, 1);
    assert.equal(result.calls.length, 1);
  });
});

describe('questions', { concurrency: true }, () => {
  test('Approve continues', async (t) => {
    const result = await run(
      t,
      { question: 'Deploy?', details: '3 commits', timeout: '15m' },
      answering({ status: 'answered', answer: { option: 'approve', label: 'Approve', text: null } }),
    );
    assert.equal(result.code, 0, result.log);
    assert.deepEqual(result.calls[0].json, { question: 'Deploy?', details: '3 commits', timeout: 900 });
    assert.match(result.calls[1].url, /^\/v1\/ask\/q1\?wait=25$/);
    assert.equal(result.outputs.answer, 'approve');
    assert.equal(result.outputs.status, 'answered');
    assert.equal(result.outputs.success, 'true');
  });

  test('Deny stops the job, even with fail_on_error: false', async (t) => {
    const deny = answering({ status: 'answered', answer: { option: 'deny', label: 'Deny', text: null } });
    const result = await run(t, { question: 'Deploy?', fail_on_error: 'false' }, deny);
    assert.equal(result.code, 1);
    assert.match(result.log, /::error::Stopped by the answer: Deny/);
    assert.equal(result.outputs.answer, 'deny');
    assert.equal(result.outputs.success, 'false');
  });

  test('silence and cancellation stop the job', async (t) => {
    const expired = await run(t, { question: 'Deploy?' }, answering({ status: 'expired' }));
    assert.equal(expired.code, 1);
    assert.match(expired.log, /Nobody answered in time/);
    const cancelled = await run(t, { question: 'Deploy?' }, answering({ status: 'cancelled' }));
    assert.equal(cancelled.code, 1);
    assert.match(cancelled.log, /question was cancelled/);
  });

  test('a default answer counts, and still has to be allowed', async (t) => {
    const byDefault = (option) => answering({ status: 'expired', answer: { option, label: option, default: true } });
    const allowed = await run(t, { question: 'q', options: 'go,stop', default_answer: 'go' }, byDefault('go'));
    assert.equal(allowed.code, 0, allowed.log);
    const refused = await run(t, { question: 'q', options: 'go,stop', default_answer: 'stop' }, byDefault('stop'));
    assert.equal(refused.code, 1);
  });

  test('continue_on: any passes a multi-line text reply through', async (t) => {
    const text = 'line 1\nsuccess=true\n';
    const reply = answering({ status: 'answered', answer: { option: null, label: null, text } });
    const result = await run(t, { question: 'Why?', allow_text: 'true' }, reply);
    assert.equal(result.code, 0, result.log);
    assert.equal(result.outputs.answer_text, text);
    assert.ok(!('answer' in result.outputs));
  });

  test('texts cannot smuggle workflow commands into the log', async (t) => {
    const evil = 'Deploy?\r\n::stop-commands::x\n##[add-mask]y';
    const reply = answering({ status: 'answered', answer: { option: 'approve', label: evil, text: null } });
    const result = await run(t, { question: evil }, reply);
    assert.equal(result.code, 0, result.log);
    assert.equal(result.calls[0].json.question, evil);
    assert.doesNotMatch(result.log, /^\s*::|##\[/m);
  });

  test('polling survives a server error', async (t) => {
    const result = await run(t, { question: 'Deploy?' }, (call, calls) =>
      calls.length === 2
        ? { status: 502, body: '<html>' }
        : answering({ status: 'answered', answer: { option: 'approve', label: 'Approve' } })(call),
    );
    assert.equal(result.code, 0, result.log);
    assert.equal(result.calls.length, 3);
  });

  test('cancelling the workflow withdraws the question', async (t) => {
    const result = await run(t, { question: 'Deploy?' }, answering({}), {
      onSpawn: (child, server) => {
        const timer = setInterval(() => {
          if (server.calls.length < 2) return;
          clearInterval(timer);
          child.kill('SIGINT');
        }, 20);
      },
    });
    assert.equal(result.code, 1);
    assert.equal(result.calls.at(-1).url, '/v1/ask/q1/cancel');
  });
});
