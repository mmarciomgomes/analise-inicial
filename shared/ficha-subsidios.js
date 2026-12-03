// shared/ficha-subsidios.js — o "SUBSÍDIOS.txt" que a equipe anexa em Documentos como roteiro da contestação
// (pasta, fatal, modelo, contratos, preliminares, mérito, documentos pedidos e quem analisou).
'use strict';

const D = require('./decisao');

const v = (x) => (x && typeof x === 'object' && 'valor' in x ? x.valor : x);
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
// fuso do escritório pela UF (mesma regra do jur.js): a equipe escreve a hora da audiência no horário dela
const TZ_UF = { AC: 'America/Rio_Branco', AM: 'America/Manaus', RO: 'America/Porto_Velho', RR: 'America/Boa_Vista', MT: 'America/Cuiaba', MS: 'America/Campo_Grande' };
const fusoDaUf = (uf) => TZ_UF[String(uf || '').trim().toUpperCase()] || 'America/Sao_Paulo';

const MERITO = [
  [['dano_moral'], 'DANO MORAL'],
  [['repeticao_indebito', 'repeticao_em_dobro'], 'REPETIÇÃO DO INDÉBITO'],
  [['revisao_juros'], 'REVISÃO DE JUROS'],
  [['exclusao_negativacao'], 'NEGATIVAÇÃO'],
];

// "Fraude (modalidade a definir pela trilha)" => "FRAUDE": o parêntese é explicação interna, não o nome do modelo
const rotulo = (nome) => String(nome).replace(/\s*\([^)]*\)/g, '').trim().toUpperCase();

function dataBR(d, tz) {
  return new Date(d).toLocaleDateString('pt-BR', { timeZone: tz });
}

// Date => "10 de dezembro de 2026 às 14:15 h" no fuso informado
function porExtenso(data, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('pt-BR', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(new Date(data)).map((q) => [q.type, q.value]));
  return `${Number(p.day)} de ${MESES[Number(p.month) - 1]} de ${p.year} às ${p.hour}:${p.minute} h`;
}

// a inicial às vezes é endereçada à "Vara Cível" e o tribunal a distribui ao juizado: vale também o órgão da capa
const ehJuizado = (processo, ficha, capa) => /juizado|\bjec|\bjecc|\bjef\b/i.test(`${v(ficha?.processo?.juizo) || ''} ${processo?.comarca || ''} ${processo?.orgaoJulgador || ''} ${capa?.orgaoJulgador || ''}`);

function fatal({ processo, ficha, capa, audiencia, prazoContestacao, tz }) {
  if (audiencia) return `AUD.${ehJuizado(processo, ficha, capa) ? ' JUIZADO' : ''} ${porExtenso(audiencia.data || audiencia.dataLimite, tz)}`;
  if (prazoContestacao) return dataBR(prazoContestacao, tz);
  return 'A CONFIRMAR';
}

function contratos(ficha) {
  const id = v(ficha?.contratoIdentificado?.numero);
  if (id) return [id];
  if ((ficha?.contratosDoCliente || []).length) return ficha.contratosDoCliente;
  return [...new Set((ficha?.contratos || []).map((c) => v(c?.numero)).filter(Boolean))];
}

function merito(ficha, decisao) {
  const tipos = new Set((ficha?.pedidos || []).map((p) => p?.tipo));
  const itens = MERITO.filter(([ts]) => ts.some((t) => tipos.has(t))).map(([, nome]) => nome);
  const texto = `${v(ficha?.fatos?.resumo) || ''} ${(decisao?.teses || []).map((t) => t.motivo || '').join(' ')}`;
  if (/analfabet|a rogo/i.test(texto)) itens.push('TESE ANALFABETO');
  return itens;
}

// solicitacao: o pedido de subsídios ativo (itens ainda não recebidos); sem ele, o que a triagem manda pedir
function documentos(decisao, solicitacao) {
  if (solicitacao?.itens?.length) return solicitacao.itens.filter((i) => !i.recebido).map((i) => i.item);
  return (decisao?.subsidiosSolicitar || []).map((x) => x.item || x).filter(Boolean);
}

function gerarFichaSubsidios({ pacote, processo, analise, audiencia, prazoContestacao, solicitacao, analista, ufEscritorio }) {
  const tz = fusoDaUf(ufEscritorio);
  const ficha = analise?.ficha || {};
  const decisao = analise?.triagem?.aprovada || analise?.triagem?.decisao || {};
  const teses = [...(decisao.teses || [])].sort((a, b) => (a.papel === 'principal' ? 0 : 1) - (b.papel === 'principal' ? 0 : 1));
  const cts = contratos(ficha);
  const prel = (decisao.preliminares || []).map((p) => rotulo(D.nomePreliminar(pacote, p.preliminar)));
  const mer = merito(ficha, decisao);
  const docs = documentos(decisao, solicitacao);
  const linhas = [
    `PASTA: ${processo?.novaPasta || ''}`,
    `FATAL: ${fatal({ processo, ficha, capa: analise?.diligencias?.capa, audiencia, prazoContestacao, tz })}`,
    `ASSUNTO/MODELO: ${teses.map((t) => rotulo(D.nomeTese(pacote, t.tese))).join(' + ') || '-'}`,
    `CONTRATO${cts.length > 1 ? '(S)' : ''}: ${cts.join(', ') || 'NÃO INFORMADO'}`,
    `PRELIMINARES: ${prel.join(' - ') || '-'}`,
    `MÉRITO: ${mer.join(' - ') || '-'}`,
    `DOCUMENTOS FALTANTES/SOLICITADOS: ${docs.length ? '' : '-'}${docs.map((d) => `\r\n- ${d}`).join('')}`,
    `ANALISADO POR: ${String(analista || '').toUpperCase()}`,
  ];
  // CRLF: o arquivo é aberto no Bloco de Notas
  return `${linhas.join('\r\n\r\n')}\r\n`;
}

module.exports = { gerarFichaSubsidios, porExtenso };
