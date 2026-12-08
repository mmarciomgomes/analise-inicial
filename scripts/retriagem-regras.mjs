// scripts/retriagem-regras.mjs — refaz a triagem SÓ com as regras do pacote (sem LLM: reaproveita a leitura gravada)
// nas análises que aguardam revisão da triagem e ainda não foram aprovadas. Use depois de mudar regras/políticas do pacote.
// Triagem já aprovada fica de fora: lá a releitura só gera aviso e pode reabrir o rascunho de subsídios.
//
//   node scripts/retriagem-regras.mjs [--escritorio <id>]            # simulação: só conta
//   node scripts/retriagem-regras.mjs [--escritorio <id>] --apply    # enfileira (prioridade 3, atrás do trabalho do dia)
import 'dotenv/config';
import { MongoClient, ObjectId } from 'mongodb';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const E = require('../shared/esteira.js');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const esc = args.includes('--escritorio') ? args[args.indexOf('--escritorio') + 1] : null;

const client = new MongoClient(process.env.MONGO_URI);
await client.connect();
const db = client.db(process.env.DB_NAME);
const filtro = {
  estado: E.ESTADOS.AGUARDANDO_REVISAO_TRIAGEM,
  'triagem.llm': { $exists: true },
  'triagem.aprovada': { $exists: false },
  ...(esc ? { codigoEscritorio: new ObjectId(esc) } : {}),
};
const alvos = await db.collection('analiseInicial').find(filtro).project({ idProcesso: 1, codigoEscritorio: 1 }).toArray();
console.log(`${APPLY ? '*** APLICANDO ***' : '*** SIMULAÇÃO ***'} triagens aguardando revisão (não aprovadas): ${alvos.length}`);
if (APPLY) {
  let novos = 0; let jaNaFila = 0;
  for (const a of alvos) {
    const r = await E.enfileirar(db, { codigoEscritorio: a.codigoEscritorio, idProcesso: a.idProcesso, etapa: 'triagem', payload: { somenteRegras: true, motivo: 'regras do pacote atualizadas' }, prioridade: 3 });
    if (r.duplicado) jaNaFila++; else novos++;
  }
  console.log(`enfileirados ${novos} | já havia triagem na fila ${jaNaFila}`);
} else {
  console.log('Simulação: nada foi enfileirado. Rode com --apply.');
}
await client.close();
