'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const APP_PASSWORD = 'test-password-for-persistent-sessions';

test('login sessions survive server restarts and are revoked on logout', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ritmo-auth-'));
  const dataFile = path.join(directory, 'database.json');
  await fs.writeFile(dataFile, JSON.stringify({
    version: 1,
    updatedAt: new Date().toISOString(),
    tasks: [],
    deliveries: [],
  }));

  const port = await getAvailablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const startServer = () => spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      APP_PASSWORD,
      DATA_FILE: dataFile,
      DATA_PROVIDER: 'local',
      HOST: '127.0.0.1',
      NODE_ENV: 'test',
      PORT: String(port),
    },
    stdio: 'ignore',
  });
  let server = startServer();
  context.after(async () => {
    await stopServer(server);
    await fs.rm(directory, { recursive: true, force: true });
  });

  await waitForServer(baseUrl, server);
  const loginResponse = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: APP_PASSWORD }),
  });
  assert.equal(loginResponse.status, 200);
  const { token } = await loginResponse.json();
  assert.equal(typeof token, 'string');

  const tokenHash = crypto.createHash('sha256')
    .update(APP_PASSWORD)
    .update(':')
    .update(token)
    .digest('hex');
  const storedDatabase = JSON.parse(await fs.readFile(dataFile, 'utf8'));
  assert.deepEqual(storedDatabase.sessions, [tokenHash]);
  assert.equal(JSON.stringify(storedDatabase).includes(token), false);

  await stopServer(server);
  server = startServer();
  await waitForServer(baseUrl, server);

  const authorization = { Authorization: `Bearer ${token}` };
  const afterRestart = await fetch(`${baseUrl}/api/tasks`, { headers: authorization });
  assert.equal(afterRestart.status, 200);

  const logout = await fetch(`${baseUrl}/api/logout`, {
    method: 'POST',
    headers: authorization,
  });
  assert.equal(logout.status, 200);

  const afterLogout = await fetch(`${baseUrl}/api/tasks`, { headers: authorization });
  assert.equal(afterLogout.status, 401);
  const revokedDatabase = JSON.parse(await fs.readFile(dataFile, 'utf8'));
  assert.deepEqual(revokedDatabase.sessions, []);
});

async function getAvailablePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function waitForServer(baseUrl, server) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (server.exitCode !== null) throw new Error('O servidor encerrou antes de ficar pronto.');
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error('O servidor não ficou disponível a tempo.');
}

async function stopServer(server) {
  if (server.exitCode !== null) return;
  const exited = new Promise((resolve) => server.once('exit', resolve));
  server.kill('SIGTERM');
  await exited;
}
