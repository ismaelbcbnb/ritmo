'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');

test('delivery API shares the JSON without changing existing tasks', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ritmo-deliveries-'));
  const dataFile = path.join(directory, 'database.json');
  await fs.writeFile(dataFile, JSON.stringify({
    version: 1,
    updatedAt: new Date().toISOString(),
    tasks: [{
      id: 'existing-task',
      title: 'Tarefa já existente',
      notes: '',
      link: '',
      urgent: false,
      done: false,
      date: '2026-12-22',
      createdAt: '2026-12-22T12:00:00.000Z',
      updatedAt: '2026-12-22T12:00:00.000Z',
    }],
    deliveries: [{
      idContagem: 8,
      numCard: 128,
      numContagem: 1001,
      pontosDeFuncao: 2.5,
      sistema: 'S033',
      validado: false,
      entregue: false,
      link: '',
      mes: 'Dezembro/2026',
    }],
  }));

  const port = await getAvailablePort();
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      APP_PASSWORD: '',
      DATA_FILE: dataFile,
      DATA_PROVIDER: 'local',
      HOST: '127.0.0.1',
      NODE_ENV: 'test',
      PORT: String(port),
    },
    stdio: 'ignore',
  });
  context.after(async () => {
    server.kill('SIGTERM');
    await new Promise((resolve) => server.once('exit', resolve));
    await fs.rm(directory, { recursive: true, force: true });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForServer(baseUrl, server);
  const request = async (route, options = {}) => {
    const response = await fetch(`${baseUrl}${route}`, {
      method: options.method || 'GET',
      headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    return { status: response.status, data: await response.json() };
  };

  const before = await request('/api/tasks');
  assert.equal(before.status, 200);
  assert.equal(before.data.tasks[0].id, 'existing-task');

  const now = new Date();
  const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const beyondNextMonth = new Date(now.getFullYear(), now.getMonth() + 2, 1);
  const monthNames = [
    'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
    'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
  ];
  const monthLabel = (date) => `${monthNames[date.getMonth()]}/${date.getFullYear()}`;
  const payload = {
    numCard: 99,
    numContagem: 2002,
    pontosDeFuncao: 3.75,
    sistema: 'S635 - Kaspper',
    mes: monthLabel(nextMonth),
    entregue: false,
    validado: false,
  };

  const created = await request('/api/deliveries', { method: 'POST', body: payload });
  assert.equal(created.status, 201);
  assert.equal(created.data.delivery.idContagem, 9);
  assert.equal(created.data.delivery.sistema, 'S635 - Kaspper');
  assert.match(created.data.delivery.link, /id=2002$/);

  const repeatedDeliveryNumber = await request('/api/deliveries', {
    method: 'POST',
    body: { ...payload, numCard: 100, mes: 'Novembro/2026' },
  });
  assert.equal(repeatedDeliveryNumber.status, 201);
  assert.equal(repeatedDeliveryNumber.data.delivery.idContagem, 10);

  const invalidMonth = await request('/api/deliveries', {
    method: 'POST',
    body: { ...payload, numCard: 100, numContagem: 2003, mes: monthLabel(beyondNextMonth) },
  });
  assert.equal(invalidMonth.status, 400);

  const invalidValidation = await request('/api/deliveries/9', {
    method: 'PATCH',
    body: { ...payload, validado: true },
  });
  assert.equal(invalidValidation.status, 400);

  const updated = await request('/api/deliveries/9', {
    method: 'PATCH',
    body: { ...payload, sistema: 'S635 - Engesoftware', entregue: true, validado: true },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.delivery.sistema, 'S635 - Engesoftware');
  assert.equal(updated.data.delivery.validado, true);

  const savedDatabase = JSON.parse(await fs.readFile(dataFile, 'utf8'));
  assert.equal(savedDatabase.tasks[0].id, 'existing-task');
  assert.equal(savedDatabase.deliveries.length, 3);

  const deleted = await request('/api/deliveries/9', { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  const after = await request('/api/tasks');
  assert.equal(after.data.tasks[0].id, 'existing-task');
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

async function waitForServer(baseUrl, processHandle) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (processHandle.exitCode !== null) {
      throw new Error(`Ritmo server exited with code ${processHandle.exitCode}.`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('Ritmo server did not start in time.');
}
