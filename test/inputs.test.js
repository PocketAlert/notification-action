'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { parseActions, parseBoolean, parseDuration, parseOptions, readInputs } = require('../lib/inputs');

const read = (inputs) =>
  readInputs(Object.fromEntries(Object.entries({ token: 'key', ...inputs }).map(([k, v]) => [`INPUT_${k.toUpperCase()}`, v])));

test('durations', () => {
  assert.equal(parseDuration('90', 'delay'), 90);
  assert.equal(parseDuration('30m', 'delay'), 1800);
  assert.equal(parseDuration('1d12h', 'delay'), 129600);
  assert.throws(() => parseDuration('soon', 'delay'), /delay must look like/);
});

test('booleans', () => {
  assert.equal(parseBoolean('', 'x', true), true);
  assert.equal(parseBoolean('False', 'x', true), false);
  assert.throws(() => parseBoolean('yes', 'x', true), /must be true or false/);
});

test('buttons, one per line', () => {
  assert.deepEqual(parseActions('view:Open run:https://ci.example.com/run/1\nhttp:Retry:https://ci.example.com/retry\n\ncopy:Copy SHA:4f2c:9e1'), [
    { type: 'view', label: 'Open run', value: 'https://ci.example.com/run/1' },
    { type: 'http', label: 'Retry', value: '{"url":"https://ci.example.com/retry","method":"POST"}' },
    { type: 'copy', label: 'Copy SHA', value: '4f2c:9e1' },
  ]);
  assert.equal(parseActions('http:Ping:get https://example.com')[0].value, '{"url":"https://example.com","method":"GET"}');
  assert.equal(parseActions('http:Go:{"url":"https://example.com","body":"x"}')[0].value, '{"url":"https://example.com","body":"x"}');
});

test('buttons as JSON accept an object value', () => {
  assert.deepEqual(parseActions('[{"type":"http","label":"Go","value":{"url":"https://example.com"}}]'), [
    { type: 'http', label: 'Go', value: '{"url":"https://example.com"}' },
  ]);
});

test('invalid buttons are refused', () => {
  assert.throws(() => parseActions('view:Open'), /expected type:label:value/);
  assert.throws(() => parseActions('view:Open:ftp://example.com'), /http\(s\) URL/);
  assert.throws(() => parseActions('http:Go:PATCH https://example.com'), /METHOD URL/);
  assert.throws(() => parseActions('call:Me:123'), /Unknown button type/);
  assert.throws(() => parseActions('[{'), /not valid JSON/);
  assert.throws(() => parseActions(Array(4).fill('copy:A:b').join('\n')), /At most 3/);
});

test('plain options need an unlocked phone, except the default one', () => {
  assert.deepEqual(parseOptions('restart, skip', 'skip'), [
    { id: 'restart', label: 'restart', auth: true },
    { id: 'skip', label: 'skip', auth: false },
  ]);
  assert.deepEqual(parseOptions('Yes, now\nNo', '').map((o) => o.id), ['Yes, now', 'No']);
});

test('required inputs', () => {
  assert.throws(() => read({ token: '' }), /Token is required/);
  assert.throws(() => read({ message: 'm' }), /Title is required/);
  assert.throws(() => read({ title: 't' }), /Message is required/);
});

test('conflicting inputs are refused', () => {
  assert.throws(() => read({ title: 't', message: 'm', send_at: '1', delay: '1' }), /not both/);
  assert.throws(() => read({ title: 't', message: 'm', continue_on: 'yes' }), /only be used together with question/);
  assert.throws(() => read({ question: 'q', message: 'm' }), /cannot be combined with question/);
  assert.throws(() => read({ question: 'q', timeout: '10s' }), /between 30s and 24h/);
});

test('only the first option continues unless told otherwise', () => {
  assert.deepEqual(read({ question: 'q' }).continueOn, ['approve']);
  assert.deepEqual(read({ question: 'q', options: 'ship,wait' }).continueOn, ['ship']);
  assert.deepEqual(read({ question: 'q', options: 'a,b,c', continue_on: 'a,b' }).continueOn, ['a', 'b']);
  assert.equal(read({ question: 'q', options: 'a,b', continue_on: 'any' }).continueOn, 'any');
  assert.equal(read({ question: 'q', allow_text: 'true' }).continueOn, 'any');
  assert.throws(() => read({ question: 'q', continue_on: 'yes' }), /unknown answers: yes/);
});
