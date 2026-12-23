'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { readDriveDatabase } = require('../server');

const ROOT = path.resolve(__dirname, '..');
const DELIVERY_DATA_FILE = path.resolve(ROOT, '..', 'entregas', 'dados.json');
const OUTPUT_FILE = path.join(ROOT, 'data', 'ritmo-merged.json');

function assertUniqueDeliveries(deliveries) {
  const ids = new Set();
  for (const delivery of deliveries) {
    const id = Number(delivery.idContagem);
    if (!Number.isSafeInteger(id) || !Number.isSafeInteger(Number(delivery.numContagem))) {
      throw new Error('Uma entrega não possui idContagem/numContagem válidos.');
    }
    if (ids.has(id)) {
      throw new Error('Há IDs de entrega duplicados; o merge foi interrompido.');
    }
    ids.add(id);
  }
}

async function main() {
  const rawDatabase = await readDriveDatabase();
  let driveData;
  try {
    driveData = JSON.parse(rawDatabase);
  } catch {
    throw new Error('O arquivo atual do Drive não contém JSON válido.');
  }

  const database = Array.isArray(driveData) ? { tasks: driveData } : driveData;
  if (!database || typeof database !== 'object' || !Array.isArray(database.tasks)) {
    throw new Error('O JSON atual do Drive não contém uma lista de tarefas compatível.');
  }

  const legacyData = JSON.parse(await fs.readFile(DELIVERY_DATA_FILE, 'utf8'));
  if (!legacyData || !Array.isArray(legacyData.Contagem)) {
    throw new Error('O JSON de Entregas não contém a lista "Contagem".');
  }

  const existingDeliveries = Array.isArray(database.deliveries)
    ? database.deliveries
    : [];
  assertUniqueDeliveries(existingDeliveries);
  const mergedDeliveries = [...existingDeliveries];
  for (const delivery of legacyData.Contagem) {
    const sameIdentity = mergedDeliveries.find((existing) =>
      Number(existing.idContagem) === Number(delivery.idContagem));
    if (!sameIdentity) {
      mergedDeliveries.push(delivery);
      continue;
    }
    if (JSON.stringify(sameIdentity) !== JSON.stringify(delivery)) {
      throw new Error(
        `Conflito na entrega id ${delivery.idContagem} / número ${delivery.numContagem}; ` +
        'o merge foi interrompido.',
      );
    }
  }
  assertUniqueDeliveries(mergedDeliveries);

  const output = {
    ...database,
    version: Number.isInteger(database.version) ? database.version : 1,
    updatedAt: new Date().toISOString(),
    tasks: database.tasks,
    deliveries: mergedDeliveries,
  };
  delete output.Contagem;
  delete output.Mes;

  await fs.mkdir(path.dirname(OUTPUT_FILE), { recursive: true });
  const temporaryFile = `${OUTPUT_FILE}.${process.pid}.tmp`;
  try {
    await fs.writeFile(temporaryFile, `${JSON.stringify(output, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await fs.rename(temporaryFile, OUTPUT_FILE);
  } catch (error) {
    await fs.rm(temporaryFile, { force: true });
    throw error;
  }

  console.log(
    `JSON local criado: ${path.relative(ROOT, OUTPUT_FILE)} ` +
    `(${output.tasks.length} tarefas, ${output.deliveries.length} entregas). ` +
    'O arquivo do Google Drive não foi alterado.',
  );
}

main().catch((error) => {
  console.error(`Não foi possível gerar o JSON combinado: ${error.message}`);
  process.exitCode = 1;
});
