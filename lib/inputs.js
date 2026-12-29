'use strict';

const MAX_BUTTONS = 3;
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE']);
const UNIT_SECONDS = { d: 86400, h: 3600, m: 60, s: 1 };
const SEND_ONLY = ['message', 'actions', 'image', 'send_at', 'delay'];
const ASK_ONLY = ['details', 'options', 'text_placeholder', 'default_answer', 'continue_on'];

const input = (env, name) => env[`INPUT_${name.toUpperCase()}`] ?? '';

function parseBoolean(value, name, fallback) {
  const text = value.trim().toLowerCase();
  if (text === '') return fallback;
  if (text === 'true') return true;
  if (text === 'false') return false;
  throw new Error(`${name} must be true or false, got "${value}"`);
}

/** "30m", "1h30m", "1d" or bare seconds, as a number of seconds. */
function parseDuration(value, name) {
  const text = value.trim().toLowerCase();
  if (/^\d+$/.test(text)) return Number(text);
  if (!/^(\d+[dhms])+$/.test(text)) {
    throw new Error(`${name} must look like 30m, 2h, 1d or a number of seconds, got "${value}"`);
  }
  return [...text.matchAll(/(\d+)([dhms])/g)].reduce(
    (total, [, amount, unit]) => total + Number(amount) * UNIT_SECONDS[unit],
    0,
  );
}

function isHttpUrl(value) {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function parseJsonArray(text, name) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${name} is not valid JSON: ${error.message}`);
  }
  if (!Array.isArray(value)) throw new Error(`${name} must be a JSON array`);
  return value;
}

const lines = (text) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

function parseList(text) {
  const rows = lines(text);
  if (rows.length !== 1) return rows;
  return rows[0].split(',').map((item) => item.trim()).filter(Boolean);
}

function httpButtonValue(value, label) {
  if (value.startsWith('{')) {
    let request;
    try {
      request = JSON.parse(value);
    } catch {
      request = {};
    }
    if (!isHttpUrl(request.url)) {
      throw new Error(`Button "${label}": the JSON value needs an http(s) "url"`);
    }
    return value;
  }
  const [first, ...rest] = value.split(/\s+/);
  const hasMethod = rest.length > 0 && HTTP_METHODS.has(first.toUpperCase());
  const url = hasMethod ? rest.join(' ') : value;
  if (!isHttpUrl(url)) {
    throw new Error(`Button "${label}": the value must be a URL, "METHOD URL" or a JSON object`);
  }
  return JSON.stringify({ url, method: hasMethod ? first.toUpperCase() : 'POST' });
}

function parseButton(line) {
  const match = line.match(/^([^:]+):([^:]+):(.+)$/);
  if (!match) throw new Error(`Invalid button "${line}": expected type:label:value`);
  const [type, label, value] = [match[1].trim().toLowerCase(), match[2].trim(), match[3].trim()];
  switch (type) {
    case 'view':
      if (!isHttpUrl(value)) throw new Error(`Button "${label}": the value must be an http(s) URL`);
      return { type, label, value };
    case 'http':
      return { type, label, value: httpButtonValue(value, label) };
    case 'copy':
      return { type, label, value };
    default:
      throw new Error(`Unknown button type "${type}": use view, http or copy`);
  }
}

function parseActions(text) {
  const trimmed = text.trim();
  const buttons = trimmed.startsWith('[')
    ? parseJsonArray(trimmed, 'actions').map((button) =>
        button && typeof button.value === 'object' ? { ...button, value: JSON.stringify(button.value) } : button,
      )
    : lines(trimmed).map(parseButton);
  if (buttons.length > MAX_BUTTONS) {
    throw new Error(`At most ${MAX_BUTTONS} buttons fit a notification, got ${buttons.length}`);
  }
  return buttons;
}

/** Plain labels ask for an unlocked phone, except the answer that applies anyway. */
function parseOptions(text, defaultAnswer) {
  const trimmed = text.trim();
  if (trimmed.startsWith('[')) return parseJsonArray(trimmed, 'options');
  return parseList(trimmed).map((label) => ({ id: label, label, auth: label !== defaultAnswer }));
}

const optionId = (option) => (typeof option === 'string' ? option : (option.id ?? option.label));

const compact = (object) =>
  Object.fromEntries(Object.entries(object).filter(([, value]) => value !== '' && value !== undefined));

function rejectInputs(env, names, reason) {
  const used = names.filter((name) => input(env, name) !== '');
  if (used.length > 0) throw new Error(`${used.join(', ')} ${reason}`);
}

function readQuestion(env) {
  rejectInputs(env, SEND_ONLY, 'cannot be combined with question; put extra text into details');
  const defaultAnswer = input(env, 'default_answer').trim();
  const options = parseOptions(input(env, 'options'), defaultAnswer);
  const allowText = parseBoolean(input(env, 'allow_text'), 'allow_text', false);
  const timeout = parseDuration(input(env, 'timeout') || '10m', 'timeout');
  if (timeout < 30 || timeout > 86400) throw new Error('timeout must be between 30s and 24h');

  const ids = options.length > 0 ? options.map(optionId) : allowText ? [] : ['approve', 'deny'];
  const wanted = parseList(input(env, 'continue_on'));
  const any = wanted.length === 1 && wanted[0].toLowerCase() === 'any' && !ids.includes(wanted[0]);
  const unknown = any ? [] : wanted.filter((id) => !ids.includes(id));
  if (unknown.length > 0) {
    throw new Error(`continue_on has unknown answers: ${unknown.join(', ')}. Options: ${ids.join(', ')}`);
  }

  return {
    mode: 'ask',
    // Without options the only possible answer is a text reply.
    continueOn: any || ids.length === 0 ? 'any' : wanted.length > 0 ? wanted : [ids[0]],
    payload: compact({
      question: input(env, 'question'),
      details: input(env, 'details'),
      title: input(env, 'title'),
      options: options.length > 0 ? options : undefined,
      allow_text: allowText || undefined,
      text_placeholder: input(env, 'text_placeholder'),
      default_answer: defaultAnswer,
      timeout,
      level: input(env, 'level').trim(),
      application_id: input(env, 'application_id'),
      device_id: input(env, 'device_id'),
    }),
  };
}

function readMessage(env) {
  rejectInputs(env, ASK_ONLY, 'can only be used together with question');
  if (!input(env, 'title')) throw new Error('Title is required');
  if (!input(env, 'message')) throw new Error('Message is required');
  const sendAt = input(env, 'send_at').trim();
  const delay = input(env, 'delay').trim();
  if (sendAt && delay) throw new Error('Use either send_at or delay, not both');
  const actions = parseActions(input(env, 'actions'));

  return {
    mode: 'send',
    image: input(env, 'image').trim(),
    payload: compact({
      title: input(env, 'title'),
      message: input(env, 'message'),
      application_id: input(env, 'application_id'),
      device_id: input(env, 'device_id'),
      level: input(env, 'level').trim(),
      actions: actions.length > 0 ? actions : undefined,
      send_at: sendAt,
      delay: delay && `${parseDuration(delay, 'delay')}s`,
    }),
  };
}

function readInputs(env) {
  const token = input(env, 'token').trim();
  if (!token) throw new Error('Token is required');
  return { token, ...(input(env, 'question').trim() ? readQuestion(env) : readMessage(env)) };
}

module.exports = { input, isHttpUrl, parseActions, parseBoolean, parseDuration, parseOptions, readInputs };
