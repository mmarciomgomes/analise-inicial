// scripts/empresa-contratos.mjs — grava em ficha.canaisContratos[n].empresa a empresa do grupo pelo CNPJ do contrato do cliente,
// nas análises extraídas antes dessa leitura existir (a extração nova já grava). Mesmo alvo da retriagem-regras:
// triagens aguardando revisão e ainda não aprovadas. Rode antes da retriagem-regras.
//
//   node scripts/empresa-contratos.mjs [--escritorio <id>]            # simulação: só conta
//   node scripts/empresa-contratos.mjs [--escritorio <id>] --apply    # grava
import 'dotenv/config';
import { MongoClient, ObjectId } from 'mongodb';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const E = require('../shared/esteira.js');
const C = require('../shared/canal-contratacao.js');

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
  'ficha.contratosDoCliente.0': { $exists: true },
  ...(esc ? { codigoEscritorio: new ObjectId(esc) } : {}),
};
const pacotes = new Map();
const pacoteDe = async (chave) => {
  if (!pacotes.has(chave)) pacotes.set(chave, await db.collection('pacotesAnalise').findOne({ chave, codigoEscritorio: null }));
  return pacotes.get(chave);
};
const alvos = await db.collection('analiseInicial').find(filtro).project({ ingestao: 1, ficha: 1, pacoteChave: 1 }).toArray();
let comEmpresa = 0; let contratos = 0;
const porEmpresa = {};
for (const a of alvos) {
  const pacote = await pacoteDe(a.pacoteChave || 'crefisa-2026.2');
  if (!pacote?.canalContratacao) continue;
  const docRe = new RegExp(pacote.documentosDoCliente, 'i');
  const docs = [];
  for (const d of a.ingestao?.documentos || []) {
    const nome = d.nome || d.arquivo || '';
    if (!docRe.test(nome)) continue;
    // como na extração: as 3 primeiras páginas bastam (o CNPJ vem no cabeçalho do contrato)
    const pags = await db.collection('analiseTextos').find({ docId: new ObjectId(String(d.docId || d._id || d.id)), pagina: { $lte: 3 } }).toArray();
    docs.push({ nome, texto: pags.map((x) => x.texto).join(' ') });
  }
  const lidos = C.canaisDosContratos(docs, pacote.canalContratacao, pacote.empresas);
  const set = {};
  for (const [n, o] of Object.entries(lidos)) {
    if (!o.empresa || a.ficha?.canaisContratos?.[n]?.empresa === o.empresa) continue;
    set[`ficha.canaisContratos.${n}.empresa`] = o.empresa;
    porEmpresa[o.empresa] = (porEmpresa[o.empresa] || 0) + 1;
  }
  if (!Object.keys(set).length) continue;
  comEmpresa++; contratos += Object.keys(set).length;
  if (APPLY) await db.collection('analiseInicial').updateOne({ _id: a._id }, { $set: set });
}
console.log(`${APPLY ? '*** APLICANDO ***' : '*** SIMULAÇÃO ***'} análises: ${alvos.length} | com empresa a gravar: ${comEmpresa} | contratos: ${contratos}`, porEmpresa);
if (!APPLY) console.log('Simulação: nada foi gravado. Rode com --apply.');
await client.close();
