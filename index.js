'use strict';

const { randomUUID } = require('node:crypto');
const { appendFileSync } = require('node:fs');
const { readFile, stat } = require('node:fs/promises');
const path = require('node:path');

const { input, isHttpUrl, parseBoolean, readInputs } = require('./lib/inputs');
const { version } = require('./package.json');

const BASE_URL = (process.env.POCKETALERT_BASE_URL || 'https://api.pocketalert.app').replace(/\/+$/, '');
const REQUEST_TIMEOUT_MS = 30_000;
const CANCEL_TIMEOUT_MS = 5_000;
// Proxies cut requests held much longer than this.
const POLL_WAIT_S = 25;
const MIN_POLL_INTERVAL_MS = 1_000;
// The server expires the question itself; the grace lets that final state reach us.
const EXPIRY_GRACE_MS = 30_000;
const MAX_RETRY_AFTER_S = 60;
const MAX_RATE_LIMIT_RETRIES = 2;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = { '.gif': 'image/gif', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(ms, 0)));

class ApiError extends Error {
  constructor(status, text, retryAfter) {
    super(`${describeError(text)} (HTTP ${status})`);
    this.status = status;
    this.text = text;
    this.retryAfter = retryAfter;
  }
}

function describeError(text) {
  try {
    const { error } = JSON.parse(text);
    if (typeof error === 'string' && error) return error;
  } catch {
    // Not an API error body, e.g. an HTML page from a proxy.
  }
  return 'Pocket Alert refused the request';
}

function setOutput(name, value) {
  if (!process.env.GITHUB_OUTPUT || value === undefined || value === null) return;
  // A random delimiter keeps multi-line answers from injecting other outputs.
  const delimiter = `ghadelimiter_${randomUUID()}`;
  appendFileSync(process.env.GITHUB_OUTPUT, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}

/** Text from outside must not reach the runner as a workflow command (`::name::` or `##[name]`). */
const printable = (text) => String(text).replace(/[\r\n]+/g, ' ').replaceAll('##[', '## [');

function annotate(level, message) {
  const escaped = message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(`::${level}::${escaped}`);
}

async function request(token, method, pathname, { json, form, timeout = REQUEST_TIMEOUT_MS } = {}) {
  const headers = { Token: token, 'User-Agent': `pocketalert-github-action/${version}` };
  if (json) headers['Content-Type'] = 'application/json; charset=utf-8';

  for (let attempt = 0; ; attempt++) {
    // Redirects are not followed: another host would receive the API key.
    const response = await fetch(`${BASE_URL}${pathname}`, {
      method,
      headers,
      body: form ?? (json && JSON.stringify(json)),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeout),
    });
    const text = await response.text();
    if (response.ok) return text;

    const retryAfter = Number(response.headers.get('retry-after')) || null;
    // Only a 429 is safe to repeat: after other failures the push may already be out.
    const canRetry = response.status === 429 && retryAfter && retryAfter <= MAX_RETRY_AFTER_S;
    if (!canRetry || attempt >= MAX_RATE_LIMIT_RETRIES) throw new ApiError(response.status, text, retryAfter);
    await sleep(retryAfter * 1000);
  }
}

async function messageBody(payload, image) {
  if (!image) return { json: payload };
  if (isHttpUrl(image) || image.startsWith('data:')) return { json: { ...payload, image } };

  const file = path.resolve(process.env.GITHUB_WORKSPACE || '.', image);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new Error(`Image not found: ${image}`);
  if (info.size > MAX_IMAGE_BYTES) throw new Error('Image is larger than 10 MB');

  const form = new FormData();
  for (const [name, value] of Object.entries(payload)) {
    form.append(name, typeof value === 'string' ? value : JSON.stringify(value));
  }
  const type = IMAGE_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  form.append('image', new Blob([await readFile(file)], { type }), path.basename(file));
  return { form };
}

async function send({ token, payload, image }) {
  console.log('Sending notification to Pocket Alert...');
  const text = await request(token, 'POST', '/v1/messages', await messageBody(payload, image));
  const result = JSON.parse(text);

  setOutput('response', JSON.stringify(text));
  setOutput('message_id', result.tid);
  setOutput('scheduled', Boolean(result.scheduled));
  setOutput('deliver_at', result.deliver_at_utc);

  if (['critical', 'max', 'urgent', '2'].includes(payload.level?.toLowerCase()) && result.priority === 1) {
    annotate('warning', 'Critical alerts need a paid plan, so the notification was sent as high.');
  }
  console.log(result.scheduled ? `Scheduled for ${printable(result.deliver_at_utc)}` : 'Notification sent');
  setOutput('success', true);
}

const isTransient = (error) => !(error instanceof ApiError) || error.status === 429 || error.status >= 500;

async function waitForAnswer(token, created, timeoutSeconds) {
  const pathname = `/v1/ask/${encodeURIComponent(created.tid)}`;
  const cancel = async () => {
    try {
      return JSON.parse(await request(token, 'POST', `${pathname}/cancel`, { timeout: CANCEL_TIMEOUT_MS }));
    } catch {
      // Best effort: the question expires on its own.
      return null;
    }
  };
  // The runner sends SIGINT when the workflow is cancelled, then kills the process.
  const onSignal = async () => {
    await cancel();
    process.exit(1);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  let question = created;
  const deadline = Date.now() + timeoutSeconds * 1000 + EXPIRY_GRACE_MS;
  try {
    while (question.status === 'pending' && Date.now() < deadline) {
      const started = Date.now();
      const wait = Math.max(1, Math.min(POLL_WAIT_S, Math.ceil((deadline - started) / 1000)));
      let pause = MIN_POLL_INTERVAL_MS;
      try {
        question = JSON.parse(await request(token, 'GET', `${pathname}?wait=${wait}`, { timeout: (wait + 15) * 1000 }));
      } catch (error) {
        if (!isTransient(error)) throw error;
        pause = Math.max(pause, Math.min(error.retryAfter ?? 0, MAX_RETRY_AFTER_S) * 1000);
      }
      if (question.status === 'pending') await sleep(started + pause - Date.now());
    }
    if (question.status === 'pending') question = (await cancel()) ?? question;
    return question;
  } catch (error) {
    await cancel();
    throw error;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

async function ask({ token, payload, continueOn }) {
  const created = JSON.parse(await request(token, 'POST', '/v1/ask', { json: payload }));
  console.log(`Waiting for an answer: ${printable(payload.question)}`);
  const question = await waitForAnswer(token, created, payload.timeout);
  const { answer, status } = question;

  setOutput('response', JSON.stringify(JSON.stringify(question)));
  setOutput('message_id', question.message_tid);
  setOutput('status', status);
  setOutput('answer', answer?.option);
  setOutput('answer_text', answer?.text);

  const answered = Boolean(answer) && (status === 'answered' || (status === 'expired' && answer.default === true));
  if (!answered) {
    throw new Error(status === 'cancelled' ? 'The question was cancelled' : 'Nobody answered in time');
  }
  const label = answer.option ? (answer.label ?? answer.option) : 'text reply';
  const suffix = answer.default ? ' (default, nobody answered in time)' : '';
  if (continueOn !== 'any' && !continueOn.includes(answer.option)) {
    throw new Error(`Stopped by the answer: ${label}${suffix}`);
  }
  console.log(`Answer: ${printable(label)}${suffix}`);
  setOutput('success', true);
}

async function main() {
  let failOnError = true;
  try {
    const inputs = readInputs(process.env);
    // An approval that could not be asked for must never count as given.
    failOnError = parseBoolean(input(process.env, 'fail_on_error'), 'fail_on_error', true) || inputs.mode === 'ask';
    await (inputs.mode === 'ask' ? ask(inputs) : send(inputs));
  } catch (error) {
    if (error instanceof ApiError) setOutput('response', JSON.stringify(error.text));
    setOutput('success', false);
    const cause = error.cause?.message ? `: ${error.cause.message}` : '';
    annotate(failOnError ? 'error' : 'warning', `${error.message}${cause}`);
    if (failOnError) process.exitCode = 1;
  }
}

main();
