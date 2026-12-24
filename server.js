'use strict';

/**
 * Ritmo — servidor local
 * ---------------------------------------------------------
 * Serve os arquivos estáticos do site e uma API REST simples.
 * O banco de dados é um arquivo JSON legível em data/tasks.json.
 * Nenhuma dependência externa é necessária (apenas Node.js).
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;

function loadLocalEnvFile() {
  const envFile = path.join(ROOT, '.env');
  if (!fs.existsSync(envFile)) return;

  const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const separator = trimmed.indexOf('=');
    if (separator < 1) continue;

    const key = trimmed.slice(0, separator).trim().replace(/^export\s+/, '');
    let value = trimmed.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadLocalEnvFile();

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const DATA_FILE = path.resolve(process.env.DATA_FILE || path.join(ROOT, 'data', 'tasks.json'));
const DATA_PROVIDER = (process.env.DATA_PROVIDER || 'local').toLowerCase();
const GOOGLE_DRIVE_FILE_ID = process.env.GOOGLE_DRIVE_FILE_ID || '1DG2XqBVOncf0q8Y7gXQjhsqzQe7xWUXf';
const CORS_ORIGINS = new Set(
  (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
);
const APP_PASSWORD = process.env.APP_PASSWORD || '';
const sessions = new Set();
const GOOGLE_SERVICE_ACCOUNT_EMAIL = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '';
const GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || '';
const GOOGLE_SERVICE_ACCOUNT_JSON = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '';
const GOOGLE_SERVICE_ACCOUNT_FILE = process.env.GOOGLE_SERVICE_ACCOUNT_FILE
  ? path.resolve(process.env.GOOGLE_SERVICE_ACCOUNT_FILE)
  : '';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const TITLE_MAX = 90;
const NOTES_MAX = 240;
const LINK_MAX = 500;
const BODY_LIMIT = 64 * 1024;
let googleAccessToken = null;
let googleAccessTokenExpiresAt = 0;
let apiOperationQueue = Promise.resolve();

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ------------------------------------------------------------------ */
/* Banco de dados em JSON                                              */
/* ------------------------------------------------------------------ */

function pad2(value) {
  return String(value).padStart(2, '0');
}

/** Data local no formato AAAA-MM-DD (sem depender de UTC). */
function localDateString(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function addDays(date, amount) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + amount);
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidDateString(value) {
  if (typeof value !== 'string') return false;
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2999) return false;
  const probe = new Date(year, month - 1, day);
  return probe.getFullYear() === year && probe.getMonth() === month - 1 && probe.getDate() === day;
}

function dateFromTimestamp(value) {
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    if (!Number.isNaN(ms)) return localDateString(new Date(ms));
  }
  return localDateString();
}

function parseDate(value) {
  if (!isValidDateString(value)) {
    throw new HttpError(400, 'Informe uma data válida no formato AAAA-MM-DD.');
  }
  return value;
}

/**
 * Valida e normaliza um link http(s). Vazio vira "". Endereços sem protocolo
 * recebem "https://". Qualquer outro esquema (javascript:, data:, etc.) é rejeitado.
 */
function parseLink(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new HttpError(400, 'O link da tarefa deve ser um endereço válido.');
  }
  let raw = value.trim();
  if (!raw) return '';
  if (Array.from(raw).length > LINK_MAX) {
    throw new HttpError(400, `O link deve ter no máximo ${LINK_MAX} caracteres.`);
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^https?:\/\//i.test(raw)) {
    throw new HttpError(400, 'Use um link começando com http:// ou https://.');
  }
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, 'Informe um link válido, como https://exemplo.com.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new HttpError(400, 'Use um link começando com http:// ou https://.');
  }
  if (!url.hostname || (!url.hostname.includes('.') && url.hostname !== 'localhost')) {
    throw new HttpError(400, 'Informe um link válido, como https://exemplo.com.');
  }
  if (url.href.length > LINK_MAX) {
    throw new HttpError(400, `O link deve ter no máximo ${LINK_MAX} caracteres.`);
  }
  return url.href;
}

/** Para dados já gravados: link inválido é descartado em vez de derrubar a leitura. */
function normalizeStoredLink(value) {
  try {
    return parseLink(value);
  } catch {
    return '';
  }
}

function normalizeStoredTask(task) {
  return {
    ...task,
    date: isValidDateString(task.date) ? task.date : dateFromTimestamp(task.createdAt),
    link: normalizeStoredLink(task.link),
  };
}

function createSeedTasks() {
  const now = Date.now();
  const today = new Date();
  // As 5 primeiras ficam em "hoje" (mantêm os contadores do dia).
  // As demais ficam em outros dias para o calendário mostrar movimento.
  const seed = [
    {
      title: 'Enviar proposta revisada para o cliente',
      notes: 'Conferir escopo, prazos e valores antes de enviar.',
      urgent: true,
      done: false,
      dayOffset: 0,
    },
    {
      title: 'Separar os pontos da reunião de alinhamento',
      notes: 'Levar as dúvidas sobre o cronograma do projeto.',
      urgent: false,
      done: false,
      dayOffset: 0,
    },
    {
      title: 'Responder aos e-mails prioritários',
      notes: '',
      urgent: false,
      done: false,
      dayOffset: 0,
    },
    {
      title: 'Confirmar o horário da consulta',
      notes: '',
      urgent: false,
      done: true,
      dayOffset: 0,
    },
    {
      title: 'Organizar a mesa antes de começar',
      notes: 'Só o essencial: caderno, água e fones.',
      urgent: false,
      done: true,
      dayOffset: 0,
    },
    {
      title: 'Confirmar orçamento com o fornecedor',
      notes: 'Ligar antes das 10h e registrar o novo prazo.',
      link: 'https://calendar.google.com',
      urgent: true,
      done: false,
      dayOffset: 1,
    },
    {
      title: 'Montar a pauta da reunião de quarta',
      notes: 'Rascunho da pauta: https://example.com/pauta',
      urgent: false,
      done: false,
      dayOffset: 1,
    },
    {
      title: 'Fechar o relatório mensal',
      notes: 'Revisar os números e enviar para a equipe.',
      link: 'https://docs.google.com/spreadsheets',
      urgent: false,
      done: false,
      dayOffset: 4,
    },
    {
      title: 'Arquivar as notas fiscais do mês',
      notes: '',
      urgent: false,
      done: true,
      dayOffset: -2,
    },
    {
      title: 'Renovar a assinatura da agenda digital',
      notes: 'Conferir o plano anual antes de confirmar.',
      urgent: false,
      done: false,
      dayOffset: 12,
    },
  ];

  return seed.map((item, index) => {
    const timestamp = new Date(now - (seed.length - index) * 60 * 1000).toISOString();
    return {
      id: crypto.randomUUID(),
      title: item.title,
      notes: item.notes,
      link: normalizeStoredLink(item.link),
      urgent: item.urgent,
      done: item.done,
      date: localDateString(addDays(today, item.dayOffset)),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
  });
}

function serializeDatabase(db) {
  const payload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    tasks: db.tasks,
    deliveries: db.deliveries || [],
    sessions: db.sessions || [],
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

function googleErrorMessage(data, fallback) {
  return data && data.error && typeof data.error.message === 'string'
    ? data.error.message
    : fallback;
}

async function getGoogleAccessToken() {
  if (googleAccessToken && Date.now() < googleAccessTokenExpiresAt - 60_000) {
    return googleAccessToken;
  }
  const hasSplitCredentials = GOOGLE_SERVICE_ACCOUNT_EMAIL || GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
  if (
    hasSplitCredentials &&
    (!GOOGLE_SERVICE_ACCOUNT_EMAIL || !GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY)
  ) {
    throw new HttpError(
      500,
      'Configure GOOGLE_SERVICE_ACCOUNT_EMAIL e GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY juntas.',
    );
  }
  if (
    !hasSplitCredentials &&
    !GOOGLE_SERVICE_ACCOUNT_JSON &&
    !GOOGLE_SERVICE_ACCOUNT_FILE
  ) {
    throw new HttpError(
      500,
      'Configure GOOGLE_SERVICE_ACCOUNT_EMAIL e GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY, GOOGLE_SERVICE_ACCOUNT_JSON ou GOOGLE_SERVICE_ACCOUNT_FILE.',
    );
  }

  let credentials;
  try {
    if (hasSplitCredentials) {
      credentials = {
        client_email: GOOGLE_SERVICE_ACCOUNT_EMAIL,
        private_key: GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY.replace(/\\n/g, '\n'),
      };
    } else {
      credentials = GOOGLE_SERVICE_ACCOUNT_JSON
        ? JSON.parse(GOOGLE_SERVICE_ACCOUNT_JSON)
        : JSON.parse(fs.readFileSync(GOOGLE_SERVICE_ACCOUNT_FILE, 'utf8'));
    }
  } catch (error) {
    console.error('[drive] Não foi possível ler as credenciais da conta de serviço:', error.message);
    throw new HttpError(500, 'Não foi possível interpretar as credenciais da conta de serviço.');
  }
  if (
    !credentials ||
    typeof credentials.client_email !== 'string' ||
    typeof credentials.private_key !== 'string'
  ) {
    throw new HttpError(500, 'O arquivo da conta de serviço não contém client_email e private_key.');
  }

  const issuedAt = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsignedToken = [
    encode({ alg: 'RS256', typ: 'JWT' }),
    encode({
      iss: credentials.client_email,
      scope: GOOGLE_DRIVE_SCOPE,
      aud: GOOGLE_TOKEN_URL,
      iat: issuedAt,
      exp: issuedAt + 3600,
    }),
  ].join('.');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsignedToken);
  signer.end();
  const assertion = `${unsignedToken}.${signer.sign(credentials.private_key, 'base64url')}`;
  let response;
  try {
    response = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    console.error('[drive] Falha de comunicação com o serviço de autenticação do Google:', error.message);
    throw new HttpError(502, 'Não foi possível conectar ao serviço de autenticação do Google.');
  }

  let data;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok || !data || typeof data.access_token !== 'string') {
    console.error('[drive] Falha ao autenticar a conta de serviço:', googleErrorMessage(data, response.statusText));
    throw new HttpError(502, 'Não foi possível autenticar com o Google Drive. Confira a conta de serviço e a API Drive.');
  }

  googleAccessToken = data.access_token;
  googleAccessTokenExpiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
  return googleAccessToken;
}

async function requestGoogleDrive(method, url, body) {
  const accessToken = await getGoogleAccessToken();
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
      },
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    console.error('[drive] Falha de comunicação com o Google Drive:', error.message);
    throw new HttpError(502, 'Não foi possível conectar ao Google Drive.');
  }

  if (!response.ok) {
    let data;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    console.error(
      `[drive] A API do Google Drive respondeu ${response.status}:`,
      googleErrorMessage(data, response.statusText),
    );
    if (response.status === 404 || response.status === 403) {
      throw new HttpError(
        502,
        'O arquivo do Google Drive não foi encontrado ou não foi compartilhado com a conta de serviço como editor.',
      );
    }
    throw new HttpError(502, 'Não foi possível acessar o arquivo no Google Drive.');
  }
  return response;
}

async function readDriveDatabase() {
  const response = await requestGoogleDrive(
    'GET',
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(GOOGLE_DRIVE_FILE_ID)}?alt=media`,
  );
  return response.text();
}

async function writeDriveDatabase(content) {
  await requestGoogleDrive(
    'PATCH',
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(GOOGLE_DRIVE_FILE_ID)}?uploadType=media`,
    content,
  );
}

async function writeDatabase(db) {
  const content = serializeDatabase(db);
  if (DATA_PROVIDER === 'google-drive') {
    try {
      await writeDriveDatabase(content);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      console.error('[drive] Falha inesperada ao salvar o arquivo:', error);
      throw new HttpError(502, 'Não foi possível salvar os dados no Google Drive.');
    }
    return;
  }

  if (DATA_PROVIDER !== 'local') {
    throw new HttpError(500, `DATA_PROVIDER inválido: "${DATA_PROVIDER}". Use "local" ou "google-drive".`);
  }

  const directory = path.dirname(DATA_FILE);
  const tempFile = `${DATA_FILE}.${process.pid}.${Date.now()}.tmp`;

  fs.mkdirSync(directory, { recursive: true });
  try {
    // Escrita atômica: grava em um arquivo temporário e depois renomeia.
    fs.writeFileSync(tempFile, content, 'utf8');
    fs.renameSync(tempFile, DATA_FILE);
  } catch (error) {
    try {
      fs.unlinkSync(tempFile);
    } catch {
      /* ignora falha ao remover o temporário */
    }
    console.error('[banco] Falha ao salvar o arquivo JSON:', error);
    throw new HttpError(500, 'Não foi possível salvar os dados no arquivo JSON.');
  }
}

async function ensureDatabase() {
  if (DATA_PROVIDER === 'google-drive') {
    await readDatabase();
    return;
  }
  if (DATA_PROVIDER !== 'local') {
    throw new HttpError(500, `DATA_PROVIDER inválido: "${DATA_PROVIDER}". Use "local" ou "google-drive".`);
  }
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  if (!fs.existsSync(DATA_FILE)) {
    console.log(`[banco] Criando arquivo de dados com tarefas de exemplo: ${DATA_FILE}`);
    await writeDatabase({ tasks: createSeedTasks() });
  }
}

async function readDatabase() {
  let raw;
  if (DATA_PROVIDER === 'google-drive') {
    raw = await readDriveDatabase();
  } else if (DATA_PROVIDER === 'local') {
    try {
      raw = fs.readFileSync(DATA_FILE, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') {
        await ensureDatabase();
        raw = fs.readFileSync(DATA_FILE, 'utf8');
      } else {
        console.error('[banco] Falha ao ler o arquivo JSON:', error);
        throw new HttpError(500, 'Não foi possível ler o arquivo de dados.');
      }
    }
  } else {
    throw new HttpError(500, `DATA_PROVIDER inválido: "${DATA_PROVIDER}". Use "local" ou "google-drive".`);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.error('[banco] O arquivo JSON está inválido:', error.message);
    throw new HttpError(
      500,
      DATA_PROVIDER === 'google-drive'
        ? 'O arquivo do Google Drive não contém JSON válido.'
        : 'O arquivo de dados está corrompido. Corrija ou restaure data/tasks.json.',
    );
  }

  const list = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.tasks) ? parsed.tasks : null;
  if (!list) {
    throw new HttpError(500, 'O arquivo de dados está em um formato inesperado.');
  }

  const deliveries = !Array.isArray(parsed) && Array.isArray(parsed.deliveries)
    ? parsed.deliveries.filter((delivery) => delivery && typeof delivery === 'object' && !Array.isArray(delivery))
    : [];
  const storedSessions = !Array.isArray(parsed) && Array.isArray(parsed.sessions)
    ? parsed.sessions.filter((tokenHash) => typeof tokenHash === 'string' && /^[a-f0-9]{64}$/.test(tokenHash))
    : [];
  return {
    tasks: list.filter((task) => task && typeof task === 'object' && !Array.isArray(task)).map(normalizeStoredTask),
    deliveries,
    sessions: storedSessions,
  };
}

/** Garante que tarefas antigas tenham data e link no formato atual do JSON. */
async function migrateDatabase() {
  const db = await readDatabase();
  sessions.clear();
  db.sessions.forEach((tokenHash) => sessions.add(tokenHash));

  let changed = false;
  const tasks = db.tasks.map((task) => {
    const date = isValidDateString(task.date) ? task.date : dateFromTimestamp(task.createdAt);
    const link = normalizeStoredLink(task.link);
    if (date === task.date && link === task.link) return task;
    changed = true;
    return { ...task, date, link };
  });

  if (changed) {
    console.log('[banco] Atualizando campos de tarefas antigas...');
    await writeDatabase({ ...db, tasks });
  }
}

/* ------------------------------------------------------------------ */
/* Validação                                                           */
/* ------------------------------------------------------------------ */

function parseTitle(value) {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'Informe o nome da tarefa.');
  }
  const title = value.replace(/\s+/g, ' ').trim();
  if (!title) {
    throw new HttpError(400, 'O nome da tarefa é obrigatório.');
  }
  if (Array.from(title).length > TITLE_MAX) {
    throw new HttpError(400, `O nome da tarefa deve ter no máximo ${TITLE_MAX} caracteres.`);
  }
  return title;
}

function parseNotes(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new HttpError(400, 'Os detalhes da tarefa devem ser um texto.');
  }
  const notes = value
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .trim();

  if (Array.from(notes).length > NOTES_MAX) {
    throw new HttpError(400, `Os detalhes devem ter no máximo ${NOTES_MAX} caracteres.`);
  }
  return notes;
}

function parseBoolean(value, field) {
  if (typeof value !== 'boolean') {
    throw new HttpError(400, `O campo "${field}" deve ser verdadeiro ou falso.`);
  }
  return value;
}

const DELIVERY_MONTHS = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];
const DELIVERY_LINK_PREFIX =
  'https://s2clmg01/ccm/web/projects/%5BPA%5D%20Gest%C3%A3o%20de%20Contratos#action=com.ibm.team.workitem.viewWorkItem&id=';

function isValidDeliveryMonthThroughNextMonth(value) {
  if (typeof value !== 'string') return false;
  const [name, yearValue, extra] = value.split('/');
  const month = DELIVERY_MONTHS.indexOf(name) + 1;
  const year = Number(yearValue);
  if (extra !== undefined || month < 1 || !Number.isInteger(year) || year < 1) return false;
  const now = new Date();
  return year * 12 + month <= now.getFullYear() * 12 + now.getMonth() + 2;
}

function requiredDeliveryInteger(value, field) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new HttpError(400, `"${field}" precisa ser um número inteiro não negativo.`);
  }
  return parsed;
}

function requiredDeliveryNumber(value, field) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new HttpError(400, `"${field}" precisa ser um número não negativo.`);
  }
  return parsed;
}

function requiredDeliveryText(value, field, maxLength = 160) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw new HttpError(400, `"${field}" é obrigatório e deve ter até ${maxLength} caracteres.`);
  }
  return value.trim();
}

function parseDeliveryLink(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.trim().length > 2000) {
    throw new HttpError(400, 'O link deve ter até 2000 caracteres.');
  }
  const link = value.trim();
  let url;
  try {
    url = new URL(link);
  } catch {
    throw new HttpError(400, 'Informe um link http:// ou https:// válido.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) {
    throw new HttpError(400, 'O link deve usar http:// ou https://.');
  }
  return link;
}

function parseDelivery(body, current = null) {
  const countNumber = requiredDeliveryInteger(
    body.numContagem ?? current?.numContagem,
    'numContagem',
  );
  const delivery = {
    idContagem: current?.idContagem ?? 0,
    numCard: requiredDeliveryInteger(body.numCard ?? current?.numCard, 'numCard'),
    numContagem: countNumber,
    pontosDeFuncao: requiredDeliveryNumber(
      body.pontosDeFuncao ?? current?.pontosDeFuncao,
      'pontosDeFuncao',
    ),
    sistema: requiredDeliveryText(body.sistema ?? current?.sistema ?? 'S635', 'sistema', 32),
    validado: parseBoolean(body.validado ?? current?.validado, 'validado'),
    entregue: parseBoolean(body.entregue ?? current?.entregue, 'entregue'),
    link: current
      ? parseDeliveryLink(body.link ?? current.link ?? '')
      : `${DELIVERY_LINK_PREFIX}${countNumber}`,
    mes: requiredDeliveryText(body.mes ?? current?.mes, 'mes', 40),
  };
  if (delivery.validado && !delivery.entregue) {
    throw new HttpError(400, 'Marque a entrega antes de validá-la.');
  }
  if (!isValidDeliveryMonthThroughNextMonth(delivery.mes)) {
    throw new HttpError(400, 'Selecione um mês/ano válido até o próximo mês.');
  }
  return delivery;
}

function nextDeliveryId(deliveries) {
  return deliveries.reduce(
    (max, delivery) => Math.max(max, Number(delivery.idContagem) || 0),
    0,
  ) + 1;
}

function normalizeRestoreTask(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'Os dados da tarefa para restauração são inválidos.');
  }
  const title = parseTitle(value.title);
  const notes = parseNotes(value.notes);
  const urgent = value.urgent === undefined ? false : parseBoolean(value.urgent, 'urgent');
  const done = value.done === undefined ? false : parseBoolean(value.done, 'done');
  const validId = typeof value.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value.id);
  const id = validId ? value.id : crypto.randomUUID();
  const createdMs = typeof value.createdAt === 'string' ? Date.parse(value.createdAt) : NaN;
  const createdAt = Number.isNaN(createdMs) ? new Date().toISOString() : new Date(createdMs).toISOString();
  const date = value.date === undefined ? dateFromTimestamp(createdAt) : parseDate(value.date);
  const link = parseLink(value.link);

  return {
    id,
    title,
    notes,
    link,
    urgent,
    done,
    date,
    createdAt,
    updatedAt: new Date().toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* Utilidades HTTP                                                     */
/* ------------------------------------------------------------------ */

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function passwordsMatch(candidate) {
  const expectedHash = crypto.createHash('sha256').update(APP_PASSWORD).digest();
  const candidateHash = crypto.createHash('sha256').update(candidate).digest();
  return crypto.timingSafeEqual(expectedHash, candidateHash);
}

function bearerToken(req) {
  const match = /^Bearer ([A-Za-z0-9_-]+)$/.exec(req.headers.authorization || '');
  return match ? match[1] : '';
}

function validSession(req) {
  return sessions.has(hashSessionToken(bearerToken(req)));
}

function hashSessionToken(token) {
  return crypto.createHash('sha256').update(APP_PASSWORD).update(':').update(token).digest('hex');
}

async function createSession() {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(token);
  const db = await readDatabase();
  db.sessions.push(tokenHash);
  await writeDatabase(db);
  sessions.add(tokenHash);
  return token;
}

async function revokeSession(req) {
  const tokenHash = hashSessionToken(bearerToken(req));
  if (!sessions.has(tokenHash)) return;

  const db = await readDatabase();
  db.sessions = db.sessions.filter((storedHash) => storedHash !== tokenHash);
  await writeDatabase(db);
  sessions.delete(tokenHash);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (tooLarge) {
        reject(new HttpError(413, 'A requisição é muito grande.'));
        return;
      }
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      let data;
      try {
        data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        reject(new HttpError(400, 'O corpo da requisição não é um JSON válido.'));
        return;
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        reject(new HttpError(400, 'O corpo da requisição deve ser um objeto JSON.'));
        return;
      }
      resolve(data);
    });

    req.on('error', () => {
      reject(new HttpError(400, 'Não foi possível ler a requisição.'));
    });
  });
}

/* ------------------------------------------------------------------ */
/* API REST                                                            */
/* ------------------------------------------------------------------ */

async function handleApi(req, res, url) {
  const { pathname } = url;

  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { status: 'ok' });
  }

  if (pathname === '/api/login') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return sendError(res, 405, 'Método não permitido.');
    }
    if (!APP_PASSWORD) {
      return sendError(res, 503, 'O login ainda não foi configurado.');
    }
    const body = await readJsonBody(req);
    if (typeof body.password !== 'string' || !passwordsMatch(body.password)) {
      return sendError(res, 401, 'Senha incorreta.');
    }
    return sendJson(res, 200, { token: await createSession() });
  }

  if (pathname === '/api/logout' && req.method === 'POST') {
    await revokeSession(req);
    return sendJson(res, 200, { status: 'ok' });
  }

  if (pathname === '/api/deliveries') {
    if (req.method === 'GET') {
      const db = await readDatabase();
      return sendJson(res, 200, { deliveries: db.deliveries });
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const db = await readDatabase();
      const delivery = {
        ...parseDelivery(body),
        idContagem: nextDeliveryId(db.deliveries),
      };
      db.deliveries.unshift(delivery);
      await writeDatabase(db);
      return sendJson(res, 201, { delivery, deliveries: db.deliveries });
    }

    res.setHeader('Allow', 'GET, POST');
    return sendError(res, 405, 'Método não permitido.');
  }

  const deliveryMatch = pathname.match(/^\/api\/deliveries\/(\d+)$/);
  if (deliveryMatch) {
    const id = Number(deliveryMatch[1]);
    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      const db = await readDatabase();
      const index = db.deliveries.findIndex((item) => Number(item.idContagem) === id);
      if (index < 0) throw new HttpError(404, 'Entrega não encontrada.');
      db.deliveries[index] = {
        ...parseDelivery(body, db.deliveries[index]),
        idContagem: db.deliveries[index].idContagem,
      };
      await writeDatabase(db);
      return sendJson(res, 200, { delivery: db.deliveries[index] });
    }

    if (req.method === 'DELETE') {
      const db = await readDatabase();
      const index = db.deliveries.findIndex((item) => Number(item.idContagem) === id);
      if (index < 0) throw new HttpError(404, 'Entrega não encontrada.');
      const [delivery] = db.deliveries.splice(index, 1);
      await writeDatabase(db);
      return sendJson(res, 200, { delivery, deliveries: db.deliveries });
    }

    res.setHeader('Allow', 'PATCH, DELETE');
    return sendError(res, 405, 'Método não permitido.');
  }

  // GET /api/tasks — lista todas as tarefas na ordem salva
  // POST /api/tasks — cria uma nova tarefa no topo da lista
  if (pathname === '/api/tasks') {
    if (req.method === 'GET') {
      const db = await readDatabase();
      return sendJson(res, 200, { tasks: db.tasks });
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const title = parseTitle(body.title);
      const notes = parseNotes(body.notes);
      const link = parseLink(body.link);
      const urgent = body.urgent === undefined ? false : parseBoolean(body.urgent, 'urgent');
      // Sem data informada, a tarefa fica no dia de hoje (horário local do servidor).
      const date = body.date === undefined ? localDateString() : parseDate(body.date);
      const db = await readDatabase();
      const now = new Date().toISOString();
      const task = {
        id: crypto.randomUUID(),
        title,
        notes,
        link,
        urgent,
        done: false,
        date,
        createdAt: now,
        updatedAt: now,
      };
      db.tasks.unshift(task);
      await writeDatabase(db);
      return sendJson(res, 201, { task, tasks: db.tasks });
    }

    res.setHeader('Allow', 'GET, POST');
    return sendError(res, 405, 'Método não permitido.');
  }

  // PUT /api/tasks/reorder — salva a ordem manual completa
  if (pathname === '/api/tasks/reorder') {
    if (req.method !== 'PUT') {
      res.setHeader('Allow', 'PUT');
      return sendError(res, 405, 'Método não permitido.');
    }

    const body = await readJsonBody(req);
    if (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== 'string')) {
      throw new HttpError(400, 'A ordem informada é inválida.');
    }

    const db = await readDatabase();
    if (body.ids.length !== db.tasks.length) {
      throw new HttpError(409, 'A lista de tarefas mudou. Recarregue a página e tente novamente.');
    }

    const byId = new Map(db.tasks.map((task) => [task.id, task]));
    const unique = new Set(body.ids);
    if (unique.size !== body.ids.length || body.ids.some((id) => !byId.has(id))) {
      throw new HttpError(409, 'A lista de tarefas mudou. Recarregue a página e tente novamente.');
    }

    db.tasks = body.ids.map((id) => byId.get(id));
    await writeDatabase(db);
    return sendJson(res, 200, { tasks: db.tasks });
  }

  // POST /api/tasks/restore — desfaz uma exclusão, recolocando a tarefa no lugar
  if (pathname === '/api/tasks/restore') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return sendError(res, 405, 'Método não permitido.');
    }

    const body = await readJsonBody(req);
    const db = await readDatabase();
    const task = normalizeRestoreTask(body.task);

    if (db.tasks.some((item) => item.id === task.id)) {
      throw new HttpError(409, 'Não foi possível restaurar: a tarefa já existe.');
    }

    const index = Math.max(0, Math.min(Number.isInteger(body.index) ? body.index : 0, db.tasks.length));
    db.tasks.splice(index, 0, task);
    await writeDatabase(db);
    return sendJson(res, 201, { task, tasks: db.tasks });
  }

  // PATCH /api/tasks/:id — atualiza título, detalhes, urgência e/ou conclusão
  // DELETE /api/tasks/:id — exclui uma tarefa
  const match = pathname.match(/^\/api\/tasks\/([A-Za-z0-9_-]{1,64})$/);
  if (match) {
    const id = match[1];

    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      const db = await readDatabase();
      const index = db.tasks.findIndex((task) => task.id === id);
      if (index === -1) {
        throw new HttpError(404, 'Tarefa não encontrada.');
      }

      const updates = {};
      if (Object.prototype.hasOwnProperty.call(body, 'title')) updates.title = parseTitle(body.title);
      if (Object.prototype.hasOwnProperty.call(body, 'notes')) updates.notes = parseNotes(body.notes);
      if (Object.prototype.hasOwnProperty.call(body, 'link')) updates.link = parseLink(body.link);
      if (Object.prototype.hasOwnProperty.call(body, 'urgent')) updates.urgent = parseBoolean(body.urgent, 'urgent');
      if (Object.prototype.hasOwnProperty.call(body, 'done')) updates.done = parseBoolean(body.done, 'done');
      if (Object.prototype.hasOwnProperty.call(body, 'date')) updates.date = parseDate(body.date);

      if (Object.keys(updates).length === 0) {
        throw new HttpError(400, 'Nenhum campo válido foi informado.');
      }

      const task = { ...db.tasks[index], ...updates, updatedAt: new Date().toISOString() };
      db.tasks[index] = task;
      await writeDatabase(db);
      return sendJson(res, 200, { task, tasks: db.tasks });
    }

    if (req.method === 'DELETE') {
      const db = await readDatabase();
      const index = db.tasks.findIndex((task) => task.id === id);
      if (index === -1) {
        throw new HttpError(404, 'Tarefa não encontrada.');
      }

      const [task] = db.tasks.splice(index, 1);
      await writeDatabase(db);
      return sendJson(res, 200, { task, index, tasks: db.tasks });
    }

    res.setHeader('Allow', 'PATCH, DELETE');
    return sendError(res, 405, 'Método não permitido.');
  }

  return sendError(res, 404, 'Rota não encontrada.');
}

/* ------------------------------------------------------------------ */
/* Arquivos estáticos                                                  */
/* ------------------------------------------------------------------ */

const STATIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/config.js', ['config.js', 'text/javascript; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/deliveries.js', ['deliveries.js', 'text/javascript; charset=utf-8']],
  ['/theme.js', ['theme.js', 'text/javascript; charset=utf-8']],
  ['/deliveries.css', ['deliveries.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml; charset=utf-8']],
]);

const ASSET_TYPES = {
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function sendText(res, status, text) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return sendText(res, 405, 'Método não permitido.');
  }

  let relativePath = null;
  let contentType = null;

  if (STATIC_FILES.has(pathname)) {
    [relativePath, contentType] = STATIC_FILES.get(pathname);
  } else if (pathname.startsWith('/assets/')) {
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return sendText(res, 400, 'Endereço inválido.');
    }

    // Allowlist: só arquivos dentro de assets/, sem traversal.
    if (decoded.includes('\0') || decoded.split('/').includes('..')) {
      return sendText(res, 404, 'Página não encontrada.');
    }

    const normalized = path.posix.normalize(decoded);
    if (!normalized.startsWith('/assets/')) {
      return sendText(res, 404, 'Página não encontrada.');
    }

    const extension = path.extname(normalized).toLowerCase();
    const assetType = ASSET_TYPES[extension];
    if (!assetType) {
      return sendText(res, 404, 'Página não encontrada.');
    }

    const relative = normalized.slice(1);
    const absolute = path.join(ROOT, relative);
    const assetsRoot = path.join(ROOT, 'assets');
    if (!absolute.startsWith(assetsRoot + path.sep)) {
      return sendText(res, 404, 'Página não encontrada.');
    }

    relativePath = relative;
    contentType = assetType;
  }

  if (!relativePath) {
    return sendText(res, 404, 'Página não encontrada.');
  }

  const absolute = path.join(ROOT, relativePath);
  let stat;
  try {
    stat = fs.statSync(absolute);
  } catch {
    return sendText(res, 404, 'Página não encontrada.');
  }
  if (!stat.isFile()) {
    return sendText(res, 404, 'Página não encontrada.');
  }

  const headers = {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': relativePath.startsWith('assets/') ? 'public, max-age=86400' : 'no-cache',
  };

  if (relativePath === 'index.html') {
    headers['Content-Security-Policy'] =
      "default-src 'self'; img-src 'self' data:; font-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
  }

  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(absolute);
  stream.on('error', () => {
    if (!res.headersSent) sendText(res, 500, 'Não foi possível ler o arquivo.');
    else res.destroy();
  });
  stream.pipe(res);
}

/* ------------------------------------------------------------------ */
/* Servidor                                                            */
/* ------------------------------------------------------------------ */

async function handleRequest(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');

  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    return sendText(res, 400, 'Endereço inválido.');
  }

  const origin = req.headers.origin;
  if (origin && origin !== url.origin) {
    if (!CORS_ORIGINS.has(origin)) {
      return sendError(res, 403, 'Origem não autorizada.');
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
  }

  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    const isPublicRoute =
      (url.pathname === '/api/health' && req.method === 'GET') ||
      (url.pathname === '/api/login' && req.method === 'POST');
    if (APP_PASSWORD && !isPublicRoute && !validSession(req)) {
      return sendError(res, 401, 'Sua sessão expirou. Entre novamente.');
    }

    try {
      await queueApiOperation(() => handleApi(req, res, url));
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof HttpError) {
        return sendError(res, error.status, error.message);
      }
      console.error('[api] Erro inesperado:', error);
      return sendError(res, 500, 'Erro interno do servidor.');
    }
    return;
  }

  serveStatic(req, res, url.pathname);
}

function queueApiOperation(operation) {
  const result = apiOperationQueue.then(operation, operation);
  apiOperationQueue = result.catch(() => {});
  return result;
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((error) => {
    console.error('[servidor] Erro inesperado:', error);
    if (!res.headersSent) sendError(res, 500, 'Erro interno do servidor.');
    else res.destroy();
  });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`[servidor] A porta ${PORT} já está em uso. Tente: PORT=3001 npm start`);
  } else {
    console.error('[servidor] Erro ao iniciar:', error);
  }
  process.exit(1);
});

async function startServer() {
  if (process.env.NODE_ENV === 'production' && APP_PASSWORD.length < 16) {
    console.error('[servidor] Configure APP_PASSWORD com pelo menos 16 caracteres antes de iniciar em produção.');
    process.exit(1);
    return;
  }

  try {
    await ensureDatabase();
    await migrateDatabase();
  } catch (error) {
    console.error('[servidor] Não foi possível inicializar o banco de dados:', error.message);
    process.exit(1);
    return;
  }

  server.listen(PORT, HOST, () => {
    console.log(`\n  Ritmo — tarefas diárias\n`);
    console.log(`  Site:  http://localhost:${PORT}`);
    console.log(
      `  Banco: ${DATA_PROVIDER === 'google-drive' ? `Google Drive (${GOOGLE_DRIVE_FILE_ID})` : DATA_FILE}\n`,
    );
  });
}

if (require.main === module) {
  startServer();
}

module.exports = { readDriveDatabase };

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
