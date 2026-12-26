/**
 * Sign-in rate limits (middleware/loginRateLimiter.js)
 *
 * The old limiter counted per IP (5 / 15 min, then a 20-minute block), so
 * colleagues behind one office IP locked each other out. The per-email limit
 * must count each email separately and answer with a readable message.
 */

import { describe, it, expect } from 'vitest';
import http from 'node:http';

const express = require('express');
const { loginEmailRateLimiter, loginIpRateLimiter } = require('../middleware/loginRateLimiter');

function startApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.post('/login', loginIpRateLimiter, loginEmailRateLimiter, (req, res) => res.json({ status: true }));
  return new Promise((resolve) => {
    const server = app.listen(0, () => resolve(server));
  });
}

function post(server, email) {
  const { port } = server.address();
  const body = JSON.stringify({ email });
  return new Promise((resolve, reject) => {
    const req = http.request({ port, path: '/login', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

describe('login rate limits', () => {
  it('limits per email, not per shared IP', async () => {
    const server = await startApp();
    try {
      // 10 attempts for one account are allowed, the 11th is limited...
      for (let i = 0; i < 10; i++) {
        expect((await post(server, 'A@payflow.local')).status).toBe(200);
      }
      const limited = await post(server, ' a@payflow.local ');
      expect(limited.status).toBe(429);
      expect(limited.body).toMatchObject({ status: false, error: 'RATE_LIMIT_EXCEEDED' });
      expect(limited.body.msg).toMatch(/for this account\. Please try again in \d+ minutes?\./);

      // ...while a colleague on the same IP can still sign in.
      expect((await post(server, 'b@payflow.local')).status).toBe(200);
    } finally {
      server.close();
    }
  });
});
