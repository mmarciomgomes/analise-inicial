// shared/decisao.js — monta os fatos e toma as decisões determinísticas (triagem e parecer).
// Código puro: sem banco, sem LLM. Testado em test/decisao.test.js.
'use strict';

const { executarRegras, consolidarTeses, novaDecisao, norm, toDate } = require('./regras');
const { soDigitos } = require('./util');

const hojeISO = (d = new Date()) => {
  const x = toDate(d) || new Date();
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}-${String(x.getUTCDate()).padStart(2, '0')}`;
};

// valor de um campo da ficha (cada campo vem como {valor, pagina, trecho} ou valor puro)
const v = (campo) => (campo && typeof campo === 'object' && 'valor' in campo ? campo.valor : campo);

// "achata" a ficha {valor,pagina,trecho} -> valores, para as regras lerem direto.
// Só é evidência o objeto que não tem outras chaves: um contrato também tem "valor" (o do empréstimo) e "pagina".
const CHAVES_EVIDENCIA = new Set(['valor', 'pagina', 'doc', 'trecho']);
function fichaPlana(ficha) {
  if (ficha === null || typeof ficha !== 'object') return ficha;
  if (Array.isArray(ficha)) return ficha.map(fichaPlana);
  if ('valor' in ficha && Object.keys(ficha).every((k) => CHAVES_EVIDENCIA.has(k))) return fichaPlana(ficha.valor);
  const out = {};
  for (const [k, val] of Object.entries(ficha)) out[k] = fichaPlana(val);
  return out;
}

// quais empresas do cliente estão no polo passivo indicado na inicial
function empresasNoPolo(fichaP, pacote) {
  const polo = Array.isArray(fichaP?.poloPassivo) ? fichaP.poloPassivo : [];
  const ids = new Set();
  for (const p of polo) {
    const cnpj = soDigitos(p?.cnpj);
    const porCnpj = cnpj && (pacote?.empresas || []).find((e) => soDigitos(e.cnpj) === cnpj);
    if (porCnpj) { ids.add(porCnpj.id); continue; }
    // por nome: se mais de uma empresa casar ("BANCO CREFISA S/A" casa "banco crefisa" e "crefisa s/a"),
    // vale o apelido que aparece primeiro no nome (e, empatando, o mais longo).
    const nome = norm(p?.nome);
    if (!nome) continue;
    let melhor = null;
    for (const e of pacote?.empresas || []) {
      for (const a of e.apelidos || []) {
        const idx = nome.indexOf(norm(a));
        if (idx < 0) continue;
        if (!melhor || idx < melhor.idx || (idx === melhor.idx && a.length > melhor.len)) melhor = { id: e.id, idx, len: a.length };
      }
    }
    if (melhor) ids.add(melhor.id);
  }
  return Array.from(ids);
}

// empresas do grupo citadas num texto livre (polo passivo da capa do tribunal, que junta todos os réus numa linha).
// O apelido mais longo casa primeiro e "some" do texto: "BANCO CREFISA S.A" não conta também como "crefisa s.a".
function empresasNoTexto(texto, pacote) {
  let resto = ` ${norm(texto).replace(/[^a-z0-9/.,]+/g, ' ')} `;
  const apelidos = (pacote?.empresas || []).flatMap((e) => (e.apelidos || []).map((a) => ({ id: e.id, a: norm(a) })))
    .sort((x, y) => y.a.length - x.a.length);
  const ids = new Set();
  for (const { id, a } of apelidos) {
    if (!a) continue;
    // palavra inteira: "crefisa sa" não casa "crefisa sao paulo"
    const re = new RegExp(`(?<![a-z0-9])${a.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![a-z0-9])`, 'g');
    if (!re.test(resto)) continue;
    ids.add(id);
    resto = resto.replace(re, ' # ');
  }
  return Array.from(ids);
}

function derivarProduto(fichaP, triagemLLM) {
  const doLLM = triagemLLM?.produto;
  if (doLLM && doLLM !== 'nao_identificado') return doLLM;
  const c = Array.isArray(fichaP?.contratos) ? fichaP.contratos.find((x) => x?.produto) : null;
  return c?.produto || null;
}

function idsTaxonomia(pacote) {
  return new Set((pacote?.taxonomia?.teses || []).map((t) => t.id));
}

function nomeTese(pacote, id) {
  return (pacote?.taxonomia?.teses || []).find((t) => t.id === id)?.nome || id;
}
function nomePreliminar(pacote, id) {
  return (pacote?.taxonomia?.preliminares || []).find((t) => t.id === id)?.nome || id;
}

// itens da matriz para as teses (por prefixo: "fraude.whats" herda "fraude" e "*")
function subsidiosDaMatriz(pacote, teses) {
  const m = pacote?.matrizSubsidios || {};
  const itens = [];
  const add = (lista, origem) => (lista || []).forEach((item) => {
    if (!itens.some((x) => x.item === item)) itens.push({ item, origem });
  });
  add(m['*'], '*');
  for (const t of teses || []) {
    const id = typeof t === 'string' ? t : t.tese;
    const partes = String(id).split('.');
    for (let i = 1; i <= partes.length; i++) {
      const chave = partes.slice(0, i).join('.');
      add(m[chave], chave);
    }
  }
  return itens;
}

function montarFatos({ pacote, ficha, triagemLLM, diligencias, sag, contrato, decisaoJudicial, hoje }) {
  const fichaP = fichaPlana(ficha || {});
  return {
    hoje: hojeISO(hoje),
    ficha: fichaP,
    triagemLLM: triagemLLM || {},
    diligencias: diligencias || {},
    produto: derivarProduto(fichaP, triagemLLM),
    // réus do grupo = os da inicial + os que o tribunal cadastrou (Manual 1.7: "cadastramento no portal do tribunal")
    poloEmpresas: Array.from(new Set([...empresasNoPolo(fichaP, pacote), ...empresasNoTexto(diligencias?.capa?.poloPassivo, pacote)])),
    poloEmpresasTribunal: empresasNoTexto(diligencias?.capa?.poloPassivo, pacote),
    sag: sag || {},
    contrato: contrato || {},
    decisaoJudicial: decisaoJudicial || {},
  };
}

/**
 * Triagem: parte das teses sugeridas pela LLM (filtradas pela taxonomia do pacote) e aplica as regras.
 */
function decidirTriagem({ pacote, ficha, triagemLLM, diligencias, hoje }) {
  const fatos = montarFatos({ pacote, ficha, triagemLLM, diligencias, hoje });
  const base = novaDecisao();
  const validas = idsTaxonomia(pacote);
  for (const t of triagemLLM?.teses || []) {
    if (!validas.has(t.tese)) {
      base.alertas.push({ nivel: 'atencao', texto: `A LLM sugeriu tese fora da taxonomia (${t.tese}); descartada.`, regra: 'taxonomia' });
      continue;
    }
    base.teses.push({ tese: t.tese, papel: t.papel === 'subsidiaria' ? 'subsidiaria' : 'principal', motivo: t.motivo || 'Sugerida pela leitura da inicial', confianca: t.confianca ?? null, regra: 'llm' });
  }
  // Ação só de exibição/produção antecipada de prova: a negativa da contratação narrada é contexto, não pedido.
  // Sem pedido de mérito (declaratória, repetição, dano moral...), tese de mérito subsidiária (ex.: fraude) não entra.
  const soExibicao = base.teses.some((t) => t.papel === 'principal' && /^exibicao\./.test(t.tese))
    && !(ficha?.pedidos || []).some((p) => !['exibicao_documentos', 'acessorio', 'tutela_urgencia'].includes(p?.tipo));
  if (soExibicao) {
    const fora = base.teses.filter((t) => t.papel === 'subsidiaria' && !/^exibicao\./.test(t.tese));
    if (fora.length) {
      base.teses = base.teses.filter((t) => !fora.includes(t));
      base.alertas.push({ nivel: 'info', regra: 'so-exibicao', texto: `Ação só de exibição (sem pedido de mérito): tese(s) subsidiária(s) ${fora.map((t) => nomeTese(pacote, t.tese)).join(', ')} descartada(s).` });
    }
  }
  const tiposPedido = (ficha?.pedidos || []).map((p) => p?.tipo);
  // Ação só de negativação (exclusão, inexigibilidade do débito negativado, dano moral): a principal é a negativação;
  // "desconhecer o débito" não a torna fraude (feedback dos usuários).
  const soNegativacao = !soExibicao && tiposPedido.includes('exclusao_negativacao')
    && tiposPedido.every((t) => ['exclusao_negativacao', 'declaratoria_inexistencia', 'dano_moral', 'exibicao_documentos', 'tutela_urgencia', 'acessorio'].includes(t));
  if (soNegativacao) {
    const fraudes = base.teses.filter((t) => /^fraude(\.|$)/.test(t.tese));
    base.teses = base.teses.filter((t) => !fraudes.includes(t));
    const neg = base.teses.filter((t) => /^negativacao\./.test(t.tese));
    if (neg.length) neg.forEach((t) => { t.papel = 'principal'; });
    else base.teses.push({ tese: 'negativacao.orgaos', papel: 'principal', motivo: 'Ação sobre a inscrição em cadastro restritivo (Manual 4.3).', confianca: null, regra: 'so-negativacao' });
    if (fraudes.length) base.alertas.push({ nivel: 'info', regra: 'so-negativacao', texto: 'Ação só de negativação: fraude descartada; a defesa é a legitimidade da inscrição (Manual 4).' });
  }
  // Sem reconhecer a contratação e pedindo a nulidade/inexistência do contrato, a principal é fraude (Manual cap. 15).
  // Cancelamento de contrato pressupõe contrato admitido (Manual 7); as demais principais viram subsidiárias.
  const reconhece = triagemLLM?.respostas?.reconheceContratacao;
  const semReconhecer = ['nao', 'nao_informado'].includes(reconhece) && tiposPedido.includes('declaratoria_inexistencia');
  if (!soExibicao && !soNegativacao && semReconhecer && !base.teses.some((t) => /^(fraude|revisional|nao_cliente|mero_pagador|desconto\.estorno|cheque_especial|superendividamento)(\.|$)/.test(t.tese) && t.papel === 'principal')) {
    const antes = base.teses.filter((t) => t.papel === 'principal').map((t) => t.tese);
    base.teses = base.teses.filter((t) => t.tese !== 'cancelamento_contrato' && !/^fraude(\.|$)/.test(t.tese));
    base.teses.forEach((t) => { if (t.papel === 'principal') t.papel = 'subsidiaria'; });
    base.teses.unshift({ tese: 'fraude', papel: 'principal', motivo: 'A parte não reconhece a contratação e pede a nulidade/inexistência do contrato (Manual cap. 15).', confianca: null, regra: 'fraude-sem-reconhecimento' });
    base.alertas.push({ nivel: 'atencao', regra: 'fraude-sem-reconhecimento', texto: `Contratação não reconhecida (${reconhece === 'nao' ? 'negada' : 'não admitida'}) com pedido de nulidade/inexistência: tese principal ajustada para fraude${antes.length ? ` (antes: ${antes.map((t) => nomeTese(pacote, t)).join(', ')})` : ''}.` });
  }
  // Desconto em conta que recebe benefício social (5.2) como principal: é a defesa inteira. Cancelamento do débito,
  // desconto padrão e revisional pedidos de forma cumulada/subsidiária não entram (feedback dos usuários).
  const principalConta = base.teses.some((t) => t.tese === 'desconto.conta' && t.papel === 'principal');
  if (principalConta && !base.teses.some((t) => t.papel === 'principal' && /^(fraude|nao_cliente|mero_pagador|negativacao|saque_eletronico)(\.|$)/.test(t.tese))) {
    const fora = base.teses.filter((t) => t.tese !== 'desconto.conta');
    if (fora.length) {
      base.teses = base.teses.filter((t) => t.tese === 'desconto.conta');
      base.alertas.push({ nivel: 'info', regra: 'so-desconto-conta', texto: `Desconto em conta de benefício social (5.2): ${fora.map((t) => nomeTese(pacote, t.tese)).join(', ')} descartada(s).` });
    }
  }
  let dec = executarRegras(pacote?.regras, fatos, 'triagem', base);
  dec = consolidarTeses(dec, pacote);

  // subsídios: matriz + itens que as regras pediram
  const daMatriz = subsidiosDaMatriz(pacote, dec.teses);
  for (const s of dec.subsidios) if (!daMatriz.some((x) => x.item === s.item)) daMatriz.push({ item: s.item, origem: `regra:${s.regra}` });
  // contrato discutido já identificado (número na inicial ou casado com os documentos do cliente):
  // as telas do SAG são só desse contrato, não de todos os do CPF
  // número de verdade tem 6+ dígitos ("nº 01" é ordinal da inicial, não contrato)
  const numeroValido = (n) => soDigitos(n).length >= 6;
  const numeroDiscutido = [fatos.ficha?.contratoIdentificado?.numero, ...(fatos.ficha?.contratos || []).map((c) => c?.numero)].find(numeroValido);
  if (numeroDiscutido) {
    for (const x of daMatriz) if (/^Telas do SAG com todos os contratos/i.test(x.item)) x.item = `Telas do SAG do contrato nº ${numeroDiscutido} (data de celebração, último pagamento e status)`;
  }
  dec.subsidiosSolicitar = dec.aguardarDespacho ? daMatriz.filter((x) => x.origem === '*') : daMatriz;

  // confiança da triagem = menor confiança entre as principais
  const confs = dec.teses.filter((t) => t.papel === 'principal' && typeof t.confianca === 'number').map((t) => t.confianca);
  dec.confianca = confs.length ? Math.min(...confs) : null;
  dec.precisaRevisao = precisaRevisao(dec, triagemLLM);
  dec.produto = fatos.produto;
  dec.poloEmpresasIndicadas = fatos.poloEmpresas;
  return dec;
}

/**
 * Regra de revisão humana (doc: Guardrails). O modo vem de analiseConfig.revisao.
 */
function precisaRevisao(dec, triagemLLM, cfgRevisao) {
  const cfg = { modo: 'assistido', confiancaMinima: 0.85, ...(cfgRevisao || {}) };
  const motivos = [];
  if (cfg.modo === 'sombra' || cfg.modo === 'assistido') motivos.push(`modo ${cfg.modo}: toda triagem é revisada`);
  if (dec.confianca === null || dec.confianca < cfg.confiancaMinima) motivos.push('confiança abaixo do mínimo');
  if (dec.alertas.some((a) => a.nivel === 'vermelho')) motivos.push('alerta vermelho');
  if (dec.alertas.some((a) => /Conflito de teses/.test(a.texto))) motivos.push('conflito de teses');
  if (dec.preliminares.some((p) => ['litispendencia', 'coisa_julgada', 'ilegitimidade_ativa'].includes(p.preliminar))) motivos.push('preliminar extintiva sugerida');
  if (!dec.teses.some((t) => t.papel === 'principal')) motivos.push('sem tese principal');
  if (triagemLLM?.precisaHumano) motivos.push('a leitura da inicial pediu revisão');
  return { obrigatoria: motivos.length > 0, motivos };
}

/**
 * Escolhe, entre os contratos do SAG, o discutido na ação (número citado; senão o mais recente em aberto).
 */
function escolherContrato(fichaP, sag) {
  const contratos = Array.isArray(sag?.contratos) ? sag.contratos : [];
  if (!contratos.length) return null;
  const citados = (fichaP?.contratos || []).map((c) => soDigitos(c?.numero)).filter(Boolean);
  const porNumero = contratos.find((c) => citados.includes(soDigitos(c?.numero)));
  if (porNumero) return { ...porNumero, criterio: 'numero citado na inicial' };
  const identificado = soDigitos(fichaP?.contratoIdentificado?.numero);
  const porIdentificado = identificado && contratos.find((c) => soDigitos(c?.numero) === identificado);
  if (porIdentificado) return { ...porIdentificado, criterio: `identificado na leitura: ${fichaP.contratoIdentificado.criterio || ''}`.trim() };
  // sem número, mas com a data da contratação: o contrato celebrado nesse dia (tolerância de 3 dias: a inicial
  // costuma citar a data do crédito, não a da proposta) ou, se a inicial só diz mês/ano, o único daquele mês
  const datasDia = (fichaP?.contratos || []).map((c) => c?.dataContratacao).filter((d) => /^\d{4}-\d{2}-\d{2}/.test(d || '')).map(toDate).filter(Boolean);
  if (datasDia.length) {
    const dist = (c) => Math.min(...datasDia.map((d) => Math.abs((toDate(c?.dataCelebracao) || new Date(0)) - d)));
    const [maisPerto] = contratos.filter((c) => toDate(c?.dataCelebracao)).sort((a, b) => dist(a) - dist(b));
    if (maisPerto && dist(maisPerto) <= 3 * 86400000) return { ...maisPerto, criterio: 'data da contratação citada na inicial' };
  }
  const meses = (fichaP?.contratos || []).map((c) => String(c?.dataContratacao || '').match(/^(\d{4})-(\d{2})$/)).filter(Boolean).map((m) => `${m[1]}-${m[2]}`);
  if (meses.length) {
    const doMes = contratos.filter((c) => { const d = toDate(c?.dataCelebracao); return d && meses.includes(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`); });
    if (doMes.length === 1) return { ...doMes[0], criterio: 'único contrato do mês citado na inicial' };
  }
  // SCR (Manual 4.2): o contrato que existia e não estava liquidado na data-base; desempata pelo valor mais próximo do lançado
  // data-base do SCR costuma vir como mês/ano ("08/2026"): vale o último dia do mês
  const mesAno = String(fichaP?.fatos?.dataScr || '').trim().match(/^(\d{1,2})\/(\d{4})$/);
  const dataScr = mesAno ? new Date(Date.UTC(+mesAno[2], +mesAno[1], 0)) : toDate(fichaP?.fatos?.dataScr);
  if (dataScr) {
    const ativoNaData = contratos.filter((c) => {
      const ini = toDate(c?.dataCelebracao);
      const fim = toDate(c?.ultimoPagamento);
      return ini && ini <= dataScr && (c?.status === 'aberto' || !fim || fim >= dataScr);
    });
    const valorScr = Number(fichaP?.fatos?.valorScr);
    const dist = (c) => (Number.isFinite(valorScr) ? Math.min(...[c.valor, c.valorParcela].filter((x) => x != null).map((x) => Math.abs(x - valorScr)), Infinity) : 0);
    if (ativoNaData.length) {
      const [melhor] = ativoNaData.slice().sort((a, b) => dist(a) - dist(b));
      return { ...melhor, criterio: `ativo na data-base do SCR${ativoNaData.length > 1 ? ` (${ativoNaData.length} candidatos; conferir)` : ''}` };
    }
  }
  const abertos = contratos.filter((c) => c?.status === 'aberto');
  const ordenar = (arr) => arr.slice().sort((a, b) => (+(toDate(b.dataCelebracao) || 0)) - (+(toDate(a.dataCelebracao) || 0)));
  if (abertos.length) return { ...ordenar(abertos)[0], criterio: 'contrato em aberto mais recente (inicial não cita número)' };
  return { ...ordenar(contratos)[0], criterio: 'contrato mais recente (inicial não cita número)' };
}

/**
 * Parecer: reaplica regras com SAG, contrato e decisão judicial, partindo da decisão da triagem aprovada.
 */
function decidirParecer({ pacote, ficha, triagemLLM, diligencias, decisaoTriagem, sag, contrato, decisaoJudicial, hoje }) {
  const fichaP = fichaPlana(ficha || {});
  const contratoEsc = contrato || escolherContrato(fichaP, sag);
  const fatos = montarFatos({ pacote, ficha, triagemLLM, diligencias, sag, contrato: contratoEsc || {}, decisaoJudicial, hoje });
  const base = JSON.parse(JSON.stringify(decisaoTriagem || novaDecisao()));
  base.regrasAplicadas = base.regrasAplicadas || [];
  base.erros = [];
  let dec = executarRegras(pacote?.regras, fatos, 'parecer', base);
  dec = consolidarTeses(dec, pacote);
  dec.contrato = contratoEsc;

  // conferências cruzadas
  const citados = (fichaP?.contratos || []).map((c) => soDigitos(c?.numero)).filter(Boolean);
  if (citados.length && sag?.encontrado && !((sag.contratos || []).some((c) => citados.includes(soDigitos(c?.numero))))) {
    dec.alertas.push({ nivel: 'atencao', texto: `Contrato(s) citado(s) na inicial (${citados.join(', ')}) não aparece(m) no SAG.`, regra: 'conferencia' });
  }

  // subsídios ainda necessários que não vieram
  const necessarios = subsidiosDaMatriz(pacote, dec.teses).map((x) => x.item)
    .concat(dec.subsidios.map((s) => s.item));
  dec.subsidiosNecessarios = Array.from(new Set(necessarios));
  return dec;
}

/**
 * Pré-classificação determinística das ações encontradas (antes da comparação por LLM).
 * outras: [{ numero, partes, ativo, passivo, classe, assunto, transitado, situacao, origem }]
 */
function preClassificarAcoes({ pacote, numeroAtual, outras }) {
  const grupo = (pacote?.nomesGrupoCliente || []).map(norm);
  const atual = soDigitos(numeroAtual);
  const res = { contraGrupo: [], contraOutrosBancos: [], outras: [] };
  for (const o of outras || []) {
    if (soDigitos(o.numero) === atual) continue;
    const passivo = norm(o.passivo || o.partes);
    if (grupo.some((g) => passivo.includes(g))) res.contraGrupo.push(o);
    else if (o.ehBanco) res.contraOutrosBancos.push(o);
    else res.outras.push(o);
  }
  return res;
}

/**
 * Converte a comparação (LLM) em conexão / litispendência / coisa julgada (Manual 1.2, 1.5, 1.6 e cap. 15).
 * comp: { mesmoPedido, mesmaCausaDePedir, mesmasPartes, mesmaEmpresa, faseConhecimento }
 */
function enquadrarRelacao(acao, comp) {
  if (!comp) return null;
  const transitado = acao.transitado === true;
  if (comp.mesmasPartes && comp.mesmoPedido && comp.mesmaCausaDePedir) {
    return transitado ? 'coisaJulgada' : 'litispendencia';
  }
  if (comp.mesmaCausaDePedir && comp.mesmaEmpresa && !transitado && comp.faseConhecimento !== false) return 'conexao';
  return null;
}

module.exports = {
  fichaPlana, empresasNoPolo, empresasNoTexto, derivarProduto, subsidiosDaMatriz, montarFatos,
  decidirTriagem, decidirParecer, precisaRevisao, escolherContrato,
  preClassificarAcoes, enquadrarRelacao, nomeTese, nomePreliminar, hojeISO, v,
};
