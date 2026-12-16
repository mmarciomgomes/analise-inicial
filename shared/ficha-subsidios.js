// shared/ficha-subsidios.js — o "SUBSÍDIOS.txt" que a equipe anexa em Documentos como roteiro da contestação
// (pasta, fatal, modelo, contratos, preliminares, mérito, documentos pedidos e quem analisou).
'use strict';

const D = require('./decisao');
const U = require('./util');

const v = (x) => (x && typeof x === 'object' && 'valor' in x ? x.valor : x);
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
// fuso do escritório pela UF (mesma regra do jur.js): a equipe escreve a hora da audiência no horário dela
const TZ_UF = { AC: 'America/Rio_Branco', AM: 'America/Manaus', RO: 'America/Porto_Velho', RR: 'America/Boa_Vista', MT: 'America/Cuiaba', MS: 'America/Campo_Grande' };
const fusoDaUf = (uf) => TZ_UF[String(uf || '').trim().toUpperCase()] || 'America/Sao_Paulo';

// só as condenações pedidas: revisão de juros e negativação já são o próprio modelo (a equipe não repete no mérito)
const MERITO = [
  [['dano_moral'], 'DANO MORAL'],
  [['repeticao_indebito', 'repeticao_em_dobro'], 'REPETIÇÃO DO INDÉBITO'],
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

// a inicial às vezes é endereçada à "Vara Cível" e o tribunal a distribui ao juizado: vale também a capa
// (tipo de procedimento "do Juizado Especial", VSJE na BA, "Unidade Jurisdicional" em MG)
const ehJuizado = (processo, ficha, capa) => /juizado|\bjec|\bjef\b|\bvsje\b|unidade jurisdicional/i.test(
  `${v(ficha?.processo?.juizo) || ''} ${processo?.comarca || ''} ${processo?.orgaoJulgador || ''} ${capa?.orgaoJulgador || ''} ${capa?.tipoProcedimento || ''}`,
);

// prazoContestacao: só o prazo real (o da importação é provisório); sem ele a equipe escreve "AG. CITAÇÃO"
function fatal({ processo, ficha, capa, audiencia, prazoContestacao, tz }) {
  if (audiencia) return `AUD.${ehJuizado(processo, ficha, capa) ? ' JUIZADO' : ''} ${porExtenso(audiencia.data || audiencia.dataLimite, tz)}`;
  if (prazoContestacao) return dataBR(prazoContestacao, tz);
  return 'AG. CITAÇÃO';
}

// "EXCLUSÃO DO BANCO" quando a inicial traz a empresa certa junto de outra; "RETIFICAÇÃO PARA CONSTAR CFI" quando traz só a errada.
// Vale o cadastro do tribunal: se a capa não tem a empresa certa, é retificação, ainda que a inicial cite as duas (feedback 04/12, pasta 484498)
function polo(pacote, decisao, capa) {
  const sigla = (id) => { const e = (pacote?.empresas || []).find((x) => x.id === id); return e?.sigla || e?.nome || id; };
  const certa = decisao.poloPassivo?.empresaId;
  const indicadas = decisao.poloEmpresasIndicadas || [];
  if (!certa) return 'RETIFICAÇÃO DO POLO';
  const noTribunal = capa?.poloPassivo && !capa.erro ? D.empresasNoTexto(capa.poloPassivo, pacote) : [];
  if (noTribunal.length && !noTribunal.includes(certa)) return `RETIFICAÇÃO PARA CONSTAR ${sigla(certa)}`;
  const erradas = indicadas.filter((i) => i !== certa);
  if (indicadas.includes(certa) && erradas.length) return `EXCLUSÃO DO ${erradas.map(sigla).join(' E ')}`;
  return `RETIFICAÇÃO PARA CONSTAR ${sigla(certa)}`;
}

// taxonomia.teses[].ficha: o nome do modelo como a equipe escreve ("FRAUDE WHATS - {produto}"); sem produto conhecido, sai o sufixo
function modelo(pacote, tese, produto) {
  const def = (pacote?.taxonomia?.teses || []).find((t) => t.id === tese);
  if (!def?.ficha) return rotulo(D.nomeTese(pacote, tese));
  const p = pacote?.rotulos?.produtosFicha?.[produto];
  return p ? def.ficha.replace('{produto}', p) : def.ficha.replace(/\s*-\s*\{produto\}/, '');
}

// taxonomia.preliminares[].ficha: como a equipe escreve ({processos}, {advogado}, {polo}); sem ela, o nome do catálogo
function preliminares(pacote, decisao, analise) {
  const dil = D.diligenciasEfetivas(analise);
  const processos = { conexao: dil.conexao, litispendencia: dil.litispendencia, coisa_julgada: dil.coisaJulgada };
  const adv = analise?.diligencias?.advogado?.nome;
  return (decisao.preliminares || []).map((p) => {
    const def = (pacote?.taxonomia?.preliminares || []).find((t) => t.id === p.preliminar);
    if (!def?.ficha) return rotulo(D.nomePreliminar(pacote, p.preliminar));
    return def.ficha
      .replace('{processos}', (processos[p.preliminar] || []).map((x) => U.formatarCnj(x.numero || x)).join(', '))
      .replace(/\s*\(\{advogado\}[^)]*\)/, adv ? (m) => m.replace('{advogado}', String(adv).toUpperCase()) : '')
      .replace('{polo}', () => polo(pacote, decisao, dil.capa))
      .trim();
  });
}

// pacote.encargosAvulsos: valores de encargo de atraso que a equipe anota junto do contrato ("DESCONTOS DE R$ 33,39").
// Só quando a defesa é de desconto: na revisional o encargo aparece no extrato, mas não é o que se impugna (pastas 487034, 487406)
function avulsos(ficha, pacote, decisao) {
  if (!(decisao?.teses || []).some((t) => /^desconto/.test(t.tese))) return [];
  const lista = (pacote?.encargosAvulsos || []).map(Number);
  const achados = new Set();
  for (const d of ficha?.fatos?.valoresDescontados || []) {
    const x = lista.find((a) => Math.abs(a - Number(d?.valor)) < 0.005);
    if (x != null) achados.add(x);
  }
  return [...achados].sort((a, b) => a - b).map((x) => `R$ ${x.toFixed(2).replace('.', ',')}`);
}

const ALIENACAO = {
  merito: 'CRIAR TESE: ALIENAÇÃO FIDUCIÁRIA DO CELULAR (CLÁUSULA V.2)',
  // o quadro resumo com o dispositivo dado em garantia já vem com o contrato: não se abre requisição só para ele (retorno 15/12/2026, pastas 489489 e 488986)
};

function merito(ficha, decisao) {
  const tipos = new Set((ficha?.pedidos || []).map((p) => p?.tipo));
  const itens = MERITO.filter(([ts]) => ts.some((t) => tipos.has(t))).map(([, nome]) => nome);
  // alegar analfabetismo não basta: a equipe só põe a tese quando o modelo é o da contratação a rogo
  if ((decisao?.teses || []).some((t) => /rogo/.test(t.tese))) itens.push('TESE ANALFABETO');
  // pedido de mudar a data de vencimento das parcelas ("mora fabricada", vencimento antes do crédito do Bolsa Família):
  // a equipe responde com a tese própria (retorno de 04/12/2026, pastas 484564 e 484591)
  const mudaVencimento = (ficha?.pedidos || []).some((p) =>
    /\b(mudan\w*|altera\w*|adequa\w*|modifica\w*|prorroga\w*)\b[^.]{0,60}\bvencimento/i.test(String(p?.descricao || '')));
  if (mudaVencimento) itens.push('TESE VENCIMENTO DAS PARCELAS');
  // a inicial impugna a alienação fiduciária do celular dada em garantia (cláusula V.2): ainda não há tese; a equipe deixa
  // anotado para criar e pede os subsídios para verificar o que a inicial alega (equipe, 08/12/2026, pasta 487467)
  if (v(ficha?.fatos?.impugnaAlienacaoFiduciaria)) itens.push(ALIENACAO.merito);
  // a inicial invoca a Resolução CMN 4.790/2020 (ex.: revogação da autorização de débito em conta): a equipe quer o registro (retorno 15/12/2026, pasta 488986)
  if (v(ficha?.fatos?.invocaResolucao4790)) itens.push('RESOLUÇÃO 4.790');
  return itens;
}

// pacote.fichaDocumentos: a equipe anota só as requisições especiais de cada tese (tese "fraude" vale para "fraude.whats").
// Sem essa configuração: o pedido de subsídios ativo (itens ainda não recebidos) ou o que a triagem manda pedir.
// pacote.fichaDocumentosSeFaltar: [{ item, arquivo (regex do nome), teses (prefixos; '*' = qualquer) }] — documento do cliente que vem
// no ProJuris e, quando não veio, a equipe pede (score do cliente: retorno 07/12, pasta 486886)
function faltantes(decisao, pacote, nomesDocs) {
  const casa = (tese, p) => p === '*' || tese === p || String(tese).startsWith(`${p}.`);
  return (pacote?.fichaDocumentosSeFaltar || [])
    .filter((r) => (decisao?.teses || []).some((t) => (r.teses || ['*']).some((p) => casa(t.tese, p))))
    .filter((r) => !nomesDocs.some((n) => new RegExp(r.arquivo, 'i').test(n)))
    .map((r) => r.item);
}

// contrato citado na inicial sem nenhum documento do cliente na pasta (só vieram os de outro contrato): a equipe pede
// os documentos dele (retorno 08/12/2026, pasta 487627: inicial cita 508060006620, pasta só com 041630050769)
function contratoSemDocumentos(ficha, nomesDocs = []) {
  // o campo pode trazer mais de um número ("097002015071; 097002015292") e a inicial costuma pôr ou tirar zeros à
  // esquerda ("0000506310000284" x "506310000284", "50400160654" x "050400160654")
  const semZero = (x) => String(v(x) || '').replace(/\D/g, '').replace(/^0+/, '');
  // e o dígito verificador ("518560014503-6": o documento do cliente vem sem ele)
  const partes = String(v(ficha?.contratoIdentificado?.numero) || '').split(/[;,/]|\be\b/);
  const nums = partes.map(semZero).filter((x) => x.length >= 6);
  const semDv = partes.filter((x) => /\d\s*-\s*\d\s*$/.test(x)).map((x) => semZero(x.replace(/\s*-\s*\d\s*$/, '')));
  const doCliente = (ficha?.contratosDoCliente || []).map(semZero).filter(Boolean);
  if (!nums.length) return [];
  const casa = (n) => doCliente.some((c) => c === n || (Math.min(c.length, n.length) >= 8 && (c.endsWith(n) || n.endsWith(c))));
  const pedir = [`DOCUMENTOS DO CONTRATO ${String(v(ficha.contratoIdentificado.numero)).trim()}`];
  if (doCliente.length && ![...nums, ...semDv].some(casa)) return pedir;
  // só vieram demonstrativos/resumo do contrato, sem o contrato em si ("_DCTO_ContratoAnexo_<nº>_…", "AnexoManual"):
  // a equipe pede o contrato (retorno 16/12/2026, pasta 489493). Só vale com os nomes dos arquivos conhecidos.
  if (doCliente.length && nomesDocs.length) {
    const doContrato = nomesDocs.filter((n) => /ContratoAnexo|AnexoManual/i.test(n)).flatMap((n) => (String(n).match(/\d{6,}/g) || []).map((x) => x.replace(/^0+/, '')));
    const temContrato = [...nums, ...semDv].some((n) => doContrato.some((d) => d === n || (Math.min(d.length, n.length) >= 8 && (d.endsWith(n) || n.endsWith(d)))));
    if (!temContrato) return pedir;
  }
  return [];
}

function documentos(decisao, solicitacao, pacote, nomesDocs = [], ficha = null) {
  const porTese = pacote?.fichaDocumentos;
  if (porTese) {
    const casa = (tese, p) => p !== '_comentario' && (tese === p || String(tese).startsWith(`${p}.`));
    return [...new Set([
      ...contratoSemDocumentos(ficha, nomesDocs),
      ...(decisao?.teses || []).flatMap((t) => Object.keys(porTese).filter((p) => casa(t.tese, p)).flatMap((p) => porTese[p])),
      ...faltantes(decisao, pacote, nomesDocs),
    ])];
  }
  if (solicitacao?.itens?.length) return solicitacao.itens.filter((i) => !i.recebido).map((i) => i.item);
  return (decisao?.subsidiosSolicitar || []).map((x) => x.item || x).filter(Boolean);
}

function gerarFichaSubsidios({ pacote, processo, analise, audiencia, prazoContestacao, solicitacao, analista, ufEscritorio }) {
  const tz = fusoDaUf(ufEscritorio);
  const ficha = analise?.ficha || {};
  const decisao = analise?.triagem?.aprovada || analise?.triagem?.decisao || {};
  const teses = [...(decisao.teses || [])].sort((a, b) => (a.papel === 'principal' ? 0 : 1) - (b.papel === 'principal' ? 0 : 1));
  const cts = D.contratosDiscutidos(ficha, pacote);
  const prel = preliminares(pacote, decisao, analise);
  const mer = merito(ficha, decisao);
  const docs = documentos(decisao, solicitacao, pacote, (analise?.ingestao?.documentos || []).map((d) => d.nome || d.arquivo || ''), ficha);
  const desc = avulsos(ficha, pacote, decisao);
  const linhas = [
    `PASTA: ${processo?.novaPasta || ''}`,
    `FATAL: ${fatal({ processo, ficha, capa: analise?.diligencias?.capa, audiencia, prazoContestacao, tz })}`,
    `ASSUNTO/MODELO: ${teses.map((t) => modelo(pacote, t.tese, decisao.produto)).join(' + ') || '-'}`,
    `CONTRATO${cts.length > 1 ? '(S)' : ''}: ${cts.join(', ') || 'NÃO INFORMADO'}${desc.length ? ` - DESCONTOS DE ${desc.join(' E ')}` : ''}`,
    `PRELIMINARES: ${prel.join(' - ') || '-'}`,
    `MÉRITO: ${mer.join(' - ') || '-'}`,
    `DOCUMENTOS FALTANTES/SOLICITADOS: ${docs.join(' + ') || '-'}`,
    `ANALISADO POR: ${String(analista || '').toUpperCase()}`,
  ];
  // CRLF: o arquivo é aberto no Bloco de Notas
  return `${linhas.join('\r\n\r\n')}\r\n`;
}

module.exports = { gerarFichaSubsidios, porExtenso };
