'use strict';

const { createServer } = require('node:http');

/** A stand-in for the API. `handler(request, calls)` returns { status, body, headers }. */
async function startMockServer(handler, port = 0) {
  const calls = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString();
      const isJson = req.headers['content-type']?.includes('application/json');
      const call = { method: req.method, url: req.url, headers: req.headers, raw, json: isJson ? JSON.parse(raw) : null };
      calls.push(call);
      const { status = 200, body = {}, headers = {} } = handler(call, calls);
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { calls, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

module.exports = { startMockServer };

// `node test/mock-server.js 8787` backs the end-to-end job in CI: it accepts every message and approves every question.
if (require.main === module) {
  const question = { tid: 'q1', message_tid: 'm2', status: 'pending', answer: null };
  startMockServer(({ method, url }) => {
    if (url === '/v1/messages') return { status: 201, body: { tid: 'm1', priority: 0 } };
    if (method === 'POST' && url === '/v1/ask') return { status: 201, body: question };
    return { body: { ...question, status: 'answered', answer: { option: 'approve', label: 'Approve', text: null } } };
  }, Number(process.argv[2])).then(({ url }) => console.log(url));
}
