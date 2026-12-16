// shared/decisao.js — monta os fatos e toma as decisões determinísticas (triagem e parecer).
// Código puro: sem banco, sem LLM. Testado em test/decisao.test.js.
'use strict';

const { executarRegras, consolidarTeses, novaDecisao, norm, toDate } = require('./regras');
const { soDigitos } = require('./util');
const C = require('./canal-contratacao');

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

// o número citado na inicial às vezes vem truncado ("7412") ou com zeros a mais/menos: vale a forma do cadastro do cliente
function comoNoCliente(n, doCliente) {
  const d = soDigitos(n);
  if (!d) return n;
  const semZeros = (x) => x.replace(/^0+/, '');
  const achados = doCliente.filter((c) => { const cd = soDigitos(c); return semZeros(cd) === semZeros(d) || (d.length >= 4 && cd.endsWith(d)); });
  return achados.length === 1 ? achados[0] : n;
}

// pacote.contratoDigitos: tamanho do número no sistema do cliente ("0000063720020702" => "063720020702")
function noFormato(n, digitos) {
  const d = soDigitos(n);
  if (!digitos || !d || d !== String(n).trim()) return n;
  if (d.length > digitos && /^0+$/.test(d.slice(0, d.length - digitos))) return d.slice(-digitos);
  if (d.length < digitos && d.length >= digitos - 2) return d.padStart(digitos, '0');
  return d;
}

// contratos discutidos (ficha de subsídios e tela da triagem): o identificado + os outros que a inicial cita e o cliente
// tem (revisão em cadeia, refinanciamento: pasta 486632). Sem documentos do cliente, todos os citados com número de
// contrato (pasta 487412: dez refinanciamentos; acordos de 8 dígitos ficam de fora).
function contratosDiscutidos(ficha, pacote) {
  const fichaP = fichaPlana(ficha || {});
  const doCliente = fichaP.contratosDoCliente || [];
  const id = fichaP.contratoIdentificado?.numero;
  const digitos = pacote?.contratoDigitos;
  const ehContrato = (n) => !digitos || soDigitos(noFormato(n, digitos)).length >= digitos - 2;
  const numeros = (fichaP.contratos || []).map((c) => c?.numero).filter(Boolean);
  const citados = doCliente.length
    ? numeros.map((n) => comoNoCliente(n, doCliente)).filter((n) => doCliente.includes(n))
    : numeros.filter(ehContrato);
  // superendividamento (pedido de repactuação) sem documento do cliente na pasta: a inicial lista dívidas de vários
  // credores e não há como saber quais são nossas; vale só o contrato identificado (retorno 16/12/2026, pasta 489786)
  const superendividado = !doCliente.length && id && (fichaP.pedidos || []).some((p) => p?.tipo === 'repactuacao');
  const lista = superendividado ? [id]
    : id ? [comoNoCliente(id, doCliente), ...citados]
    : citados.length ? citados
      : doCliente.length ? doCliente
        : numeros;
  return [...new Set(lista.map((n) => noFormato(n, digitos)))];
}

// empresa do grupo pelo CNPJ do contrato do cliente (canaisContratos[n].empresa), quando todos os discutidos são da mesma
function empresaDosContratos(fichaP, pacote) {
  const canais = fichaP?.canaisContratos || {};
  const ids = new Set(contratosDiscutidos(fichaP, pacote).map((n) => canais[soDigitos(n)]?.empresa).filter(Boolean));
  return ids.size === 1 ? [...ids][0] : null;
}

function derivarProduto(fichaP, triagemLLM, pacote) {
  // o contrato da CFI é empréstimo pessoal, ainda que a inicial o chame de consignado (pasta 487328)
  const empresa = (pacote?.empresas || []).find((e) => e.id === empresaDosContratos(fichaP, pacote));
  if (empresa?.produtoDoContrato) return empresa.produtoDoContrato;
  const doLLM = triagemLLM?.produto;
  if (doLLM && doLLM !== 'nao_identificado') return doLLM;
  const contratos = Array.isArray(fichaP?.contratos) ? fichaP.contratos : [];
  // o contrato identificado manda; sem ele, só quando todos os contratos citados são do mesmo produto
  // (superendividamento lista dívidas de vários credores: o consignado de outro banco não define o polo da Crefisa)
  const numId = soDigitos(fichaP?.contratoIdentificado?.numero);
  const ident = numId ? contratos.find((x) => x?.produto && soDigitos(x.numero) === numId) : null;
  if (ident) return ident.produto;
  const produtos = new Set(contratos.map((x) => x?.produto).filter((p) => p && p !== 'outro'));
  return produtos.size === 1 ? [...produtos][0] : null;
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

// fim de cada contrato citado na inicial: "até 01/10/2019" do trecho ou contratação + nº de parcelas (meses).
// Para estimar a prescrição já na triagem, quando o cliente ainda não mandou os demonstrativos (pasta 487412).
// => { fimMaisRecente: 'aaaa-mm-dd' | null, semFim: quantos não deu para calcular, total }
function fimDosContratos(fichaP) {
  const contratos = (fichaP?.contratos || []).filter((c) => c?.numero && c?.produto !== 'outro');
  let maisRecente = null;
  let semFim = 0;
  for (const c of contratos) {
    const ate = String(c.trecho || '').match(/at[eé]\s+(\d{2}\/\d{2}\/\d{4})/i);
    let fim = ate ? toDate(ate[1]) : null;
    const ini = toDate(c.dataContratacao);
    if (!fim && ini && Number(c.qtdParcelas) > 0) fim = new Date(Date.UTC(ini.getUTCFullYear(), ini.getUTCMonth() + Number(c.qtdParcelas), ini.getUTCDate()));
    if (!fim) { semFim++; continue; }
    if (!maisRecente || fim > maisRecente) maisRecente = fim;
  }
  return { fimMaisRecente: maisRecente ? hojeISO(maisRecente) : null, semFim, total: contratos.length };
}

function montarFatos({ pacote, ficha, triagemLLM, diligencias, sag, contrato, decisaoJudicial, hoje }) {
  const fichaP = fichaPlana(ficha || {});
  // fichas antigas: o campo do benefício tinha o nome da empresa (recebeBeneficioPeloBancoCrefisa)
  if (fichaP.autor && fichaP.autor.recebeBeneficioPorEmpresaDoCliente == null && fichaP.autor.recebeBeneficioPeloBancoCrefisa != null) {
    fichaP.autor.recebeBeneficioPorEmpresaDoCliente = fichaP.autor.recebeBeneficioPeloBancoCrefisa;
  }
  return {
    hoje: hojeISO(hoje),
    ficha: fichaP,
    triagemLLM: triagemLLM || {},
    diligencias: diligencias || {},
    produto: derivarProduto(fichaP, triagemLLM, pacote),
    contratosInicial: fimDosContratos(fichaP),
    // réus do grupo = os da inicial + os que o tribunal cadastrou (o tribunal também cadastra réus)
    poloEmpresas: Array.from(new Set([...empresasNoPolo(fichaP, pacote), ...empresasNoTexto(diligencias?.capa?.poloPassivo, pacote)])),
    poloEmpresasTribunal: empresasNoTexto(diligencias?.capa?.poloPassivo, pacote),
    sag: sag || {},
    contrato: contrato || {},
    decisaoJudicial: decisaoJudicial || {},
  };
}

// tese casa um prefixo da taxonomia: "exibicao" casa "exibicao.pessoal"; "desconto.conta" só ela (e filhas)
const casaPrefixo = (tese, prefixos) => (prefixos || []).some((p) => tese === p || String(tese).startsWith(`${p}.`));

/**
 * Políticas de enquadramento do pacote (pacote.politicasTriagem), aplicadas em ordem sobre as teses da leitura.
 * Cada política: { id, quando: {...}, acoes: {...}, alerta: { nivel, texto, seMudou } }.
 *   quando: pedidosSomente[] (todos os pedidos estão na lista), pedidosIncluem[] (todos presentes), tesesEm[] (prefixos de
 *           qualquer tese, principal ou subsidiária), principalEm[] /
 *           semPrincipalEm[] (prefixos de tese principal), reconhecimentoEm[] (resposta "reconhece a contratação"),
 *           excetoSeAplicada[] (ids de políticas que, se aplicadas, impedem esta),
 *           contratoPrefixos[] (algum contrato discutido — o identificado ou os citados na inicial — começa assim),
 *           fatosSemTexto (regex, sem distinguir maiúsculas: o resumo dos fatos da inicial não a menciona),
 *           fatosComTexto (regex ou lista de regex: os fatos da inicial mencionam todas)
 *   acoes:  remover { prefixos?, papel?, excetoPrefixos? }, manterSomente[], promover[] (viram principal),
 *           rebaixarPrincipais (todas as principais viram subsidiárias), garantir { tese, papel, motivo, sePrefixoAusente?, inicio? }
 *   texto do alerta aceita {removidas} e {antes}.
 */
function aplicarPoliticas(base, pacote, { pedidos = [], reconhece = null, contratos = [], fatos = '', temContratoDoCliente = false } = {}) {
  const aplicadas = new Set();
  const principais = () => base.teses.filter((t) => t.papel === 'principal');
  for (const pol of pacote?.politicasTriagem || []) {
    const q = pol.quando || {};
    if (q.excetoSeAplicada?.some((id) => aplicadas.has(id))) continue;
    if (q.pedidosSomente && !pedidos.every((t) => q.pedidosSomente.includes(t))) continue;
    if (q.pedidosIncluem && !q.pedidosIncluem.every((t) => pedidos.includes(t))) continue;
    if (q.tesesEm && !base.teses.some((t) => casaPrefixo(t.tese, q.tesesEm))) continue;
    if (q.principalEm && !principais().some((t) => casaPrefixo(t.tese, q.principalEm))) continue;
    if (q.semPrincipalEm && principais().some((t) => casaPrefixo(t.tese, q.semPrincipalEm))) continue;
    if (q.reconhecimentoEm && !q.reconhecimentoEm.includes(reconhece)) continue;
    if (q.contratoPrefixos && !contratos.some((c) => q.contratoPrefixos.some((p) => c.startsWith(p)))) continue;
    // contratoDoCliente: false = só quando os documentos do cliente não trazem contrato do grupo (ex.: contrato de outro banco)
    if (q.contratoDoCliente !== undefined && q.contratoDoCliente !== temContratoDoCliente) continue;
    if (q.fatosSemTexto && new RegExp(q.fatosSemTexto, 'i').test(fatos)) continue;
    if (q.fatosComTexto && ![].concat(q.fatosComTexto).every((r) => new RegExp(r, 'i').test(fatos))) continue;
    aplicadas.add(pol.id);

    const a = pol.acoes || {};
    const antes = principais().map((t) => t.tese);
    const removidas = [];
    const tirar = (fn) => { base.teses = base.teses.filter((t) => { const sai = fn(t); if (sai) removidas.push(t.tese); return !sai; }); };
    if (a.remover) {
      const r = a.remover;
      tirar((t) => (!r.prefixos || casaPrefixo(t.tese, r.prefixos)) && (!r.papel || t.papel === r.papel) && !casaPrefixo(t.tese, r.excetoPrefixos));
    }
    if (a.manterSomente) tirar((t) => !casaPrefixo(t.tese, a.manterSomente));
    if (a.rebaixarPrincipais) base.teses.forEach((t) => { if (t.papel === 'principal') t.papel = 'subsidiaria'; });
    if (a.promover) base.teses.forEach((t) => { if (casaPrefixo(t.tese, a.promover)) t.papel = 'principal'; });
    const g = a.garantir;
    if (g?.tese && !(g.sePrefixoAusente ? base.teses.some((t) => casaPrefixo(t.tese, [g.sePrefixoAusente])) : base.teses.some((t) => t.tese === g.tese))) {
      const nova = { tese: g.tese, papel: g.papel || 'principal', motivo: g.motivo || pol.descricao || pol.id, confianca: null, regra: pol.id };
      if (g.inicio) base.teses.unshift(nova); else base.teses.push(nova);
    }

    const mudou = removidas.length > 0 || antes.join() !== principais().map((t) => t.tese).join();
    if (pol.alerta?.texto && (!pol.alerta.seMudou || mudou)) {
      base.alertas.push({
        nivel: pol.alerta.nivel || 'info', regra: pol.id,
        texto: pol.alerta.texto
          .replace(/\{removidas\}/g, removidas.map((t) => nomeTese(pacote, t)).join(', ') || '—')
          .replace(/\{antes\}/g, antes.map((t) => nomeTese(pacote, t)).join(', ') || '—'),
      });
    }
  }
  return aplicadas;
}

// a inicial ou os anexos do autor levam a um contrato? (dado de contrato na ficha ou anexo que mostra o desconto)
// segmentos: ingestao.segmentos; os anexos do autor são os do mesmo arquivo da petição inicial
function exibicaoComIndicacao(ficha, segmentos, cfg) {
  const temDado = (ficha?.contratos || []).some((c) => c && (c.numero || c.valor || c.valorParcela || c.dataContratacao || c.qtdParcelas));
  if (temDado) return { indica: true, criterio: 'dado de contrato na inicial' };
  const ini = (segmentos || []).find((s) => s.tipo === 'peticao_inicial');
  if (!ini) return null; // sem a segmentação não dá para saber o que o autor anexou
  const anexo = (segmentos || []).find((s) => String(s.docId) === String(ini.docId) && (cfg.anexosQueIndicam || []).includes(s.tipo));
  return anexo ? { indica: true, criterio: `anexo do autor: ${anexo.tipo}` } : { indica: false, criterio: 'sem dado de contrato na inicial nem nos anexos do autor' };
}

function ajustarExibicao(teses, { ficha, segmentos, produto, cfg }) {
  if (!cfg?.generica || !teses.some((t) => String(t.tese).startsWith('exibicao'))) return;
  const ind = exibicaoComIndicacao(ficha, segmentos, cfg);
  if (!ind) return;
  const especifica = (cfg.porProduto || {})[produto] || (cfg.porProduto || {})['*'];
  for (const t of teses) {
    if (ind.indica && t.tese === cfg.generica && especifica) t.tese = especifica;
    else if (!ind.indica && (cfg.viramGenerica || []).includes(t.tese)) t.tese = cfg.generica;
    else continue;
    t.motivo = `${t.motivo} · exibição ${ind.indica ? 'com indicação de contrato' : 'genérica'}: ${ind.criterio}`;
  }
  // pessoal e genérica viram a mesma: uma só
  const vistos = new Set();
  for (let i = teses.length - 1; i >= 0; i--) { if (vistos.has(teses[i].tese)) teses.splice(i, 1); else vistos.add(teses[i].tese); }
}

/**
 * Triagem: parte das teses sugeridas pela LLM (filtradas pela taxonomia do pacote) e aplica as regras.
 */
function decidirTriagem({ pacote, ficha, triagemLLM, diligencias, segmentos, hoje, nomesDocs = [] }) {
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
  // ajustes do enquadramento declarados no pacote (cada cliente tem as suas teses e o seu manual)
  aplicarPoliticas(base, pacote, {
    pedidos: (ficha?.pedidos || []).map((p) => p?.tipo),
    reconhece: triagemLLM?.respostas?.reconheceContratacao,
    contratos: [v(ficha?.contratoIdentificado?.numero), ...(ficha?.contratos || []).map((c) => v(c?.numero))].map(soDigitos).filter(Boolean),
    fatos: JSON.stringify(fichaPlana(ficha?.fatos || {})).normalize('NFD').replace(/[\u0300-\u036f]/g, ''),
    temContratoDoCliente: (ficha?.contratosDoCliente || []).some((n) => soDigitos(v(n))),
  });
  // modalidade da fraude pelos documentos do cliente (extração): a tese-mãe genérica ("fraude") vira a do canal do contrato
  const mf = ficha?.modalidadeFraude;
  if (mf?.tese && validas.has(mf.tese)) {
    for (const t of base.teses) {
      if (!mf.tese.startsWith(`${t.tese}.`)) continue;
      t.tese = mf.tese;
      t.motivo = `${t.motivo} · modalidade pelo canal: ${mf.criterio} (contrato ${mf.contrato})`;
    }
  }
  // cada contrato negado na inicial leva a tese da sua modalidade de contratação: "se um contrato é em uma modalidade e
  // outro em outra, colocamos as teses dos dois tipos" (equipe, 08/12/2026, pasta 487467: refin pelo WhatsApp + refin automático).
  // Negados = números nos pedidos de inexistência/cancelamento (o contrato original reconhecido não entra); sem número
  // neles, só o refin automático citado na inicial.
  const cfgCanal = pacote?.canalContratacao;
  if (cfgCanal && base.teses.some((t) => /^fraude(\.|$)/.test(t.tese))) {
    const canais = ficha?.canaisContratos || {};
    const numeros = (txt) => (String(txt || '').replace(/(\d)[ .-](?=\d)/g, '$1').match(/(?<!\d)\d{10,12}(?!\d)/g) || []);
    const negados = [...new Set((ficha?.pedidos || []).filter((p) => ['declaratoria_inexistencia', 'cancelamento_contrato'].includes(p?.tipo))
      .flatMap((p) => numeros(p?.descricao)).filter((n) => canais[n]))];
    const citados = [v(ficha?.contratoIdentificado?.numero), ...(ficha?.contratos || []).map((c) => v(c?.numero))].map(soDigitos).filter(Boolean);
    const alvos = negados.length ? negados : [...new Set(citados)].filter((n) => canais[n]?.automatico && !canais[n]?.canal);
    for (const n of alvos) {
      if (n === mf?.contrato) continue;
      const m = C.modalidadeFraude(canais, n, cfgCanal);
      if (!m?.tese || !validas.has(m.tese) || base.teses.some((t) => t.tese === m.tese)) continue;
      const motivo = `Contrato ${n}, negado na inicial: ${m.criterio}`;
      // sem modalidade no contrato principal, a tese genérica vira a do primeiro contrato com canal
      const generica = base.teses.find((t) => t.tese === 'fraude');
      if (generica) { generica.tese = m.tese; generica.motivo = `${generica.motivo} · ${motivo}`; } else base.teses.push({ tese: m.tese, papel: 'principal', motivo, confianca: null, regra: 'canal-outro-contrato' });
    }
  }
  ajustarExibicao(base.teses, { ficha, segmentos, produto: fatos.produto, cfg: pacote?.exibicao });
  let dec = executarRegras(pacote?.regras, fatos, 'triagem', base);
  dec = consolidarTeses(dec, pacote);

  // subsídios: matriz + itens que as regras pediram
  const daMatriz = subsidiosDaMatriz(pacote, dec.teses);
  for (const s of dec.subsidios) if (!daMatriz.some((x) => x.item === s.item)) daMatriz.push({ item: s.item, origem: `regra:${s.regra}` });
  // contrato discutido já identificado (número na inicial ou casado com os documentos do cliente): o item genérico
  // da matriz ("todos os contratos do CPF") vira o item só desse contrato (pacote.subsidioDoContratoDiscutido)
  // número de verdade tem 6+ dígitos ("nº 01" é ordinal da inicial, não contrato)
  const troca = pacote?.subsidioDoContratoDiscutido;
  const numeroValido = (n) => soDigitos(n).length >= 6;
  // sem contrato identificado: os contratos dos documentos do cliente (superendividamento, vários empréstimos) ou,
  // na falta deles, o único número citado na inicial (vários números costumam ser de outros bancos)
  const citados = [...new Set((fatos.ficha?.contratos || []).map((c) => c?.numero).filter(numeroValido))];
  const doCliente = (fatos.ficha?.contratosDoCliente || []).filter(numeroValido);
  const numerosDiscutidos = numeroValido(fatos.ficha?.contratoIdentificado?.numero) ? [fatos.ficha.contratoIdentificado.numero]
    : doCliente.length ? doCliente : citados.length === 1 ? citados : [];
  if (troca?.padrao && troca?.texto && numerosDiscutidos.length) {
    const re = new RegExp(troca.padrao, 'i');
    const texto = numerosDiscutidos.length > 1 && troca.textoVarios ? troca.textoVarios : troca.texto;
    for (const x of daMatriz) if (re.test(x.item)) x.item = texto.replace(/\{numero\}/g, numerosDiscutidos.join(', '));
  }
  dec.subsidiosSolicitar = dec.aguardarDespacho ? daMatriz.filter((x) => x.origem === '*') : daMatriz;
  // documento do cliente que já veio na pasta não é pedido de novo (pacote.fichaDocumentosSeFaltar[].subsidio = item da
  // matriz que o arquivo atende; score do cliente: retorno 16/12/2026)
  for (const r of pacote?.fichaDocumentosSeFaltar || []) {
    if (!r.subsidio || !r.arquivo || !nomesDocs.some((n) => new RegExp(r.arquivo, 'i').test(n))) continue;
    const re = new RegExp(r.subsidio, 'i');
    dec.subsidiosSolicitar = dec.subsidiosSolicitar.filter((x) => !re.test(x.item));
  }

  // confiança da triagem = menor confiança entre as principais
  const confs = dec.teses.filter((t) => t.papel === 'principal' && typeof t.confianca === 'number').map((t) => t.confianca);
  dec.confianca = confs.length ? Math.min(...confs) : null;
  dec.precisaRevisao = precisaRevisao(dec, triagemLLM);
  dec.produto = fatos.produto;
  dec.poloEmpresasIndicadas = fatos.poloEmpresas;
  dec.contratosDiscutidos = contratosDiscutidos(ficha, pacote);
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
    dec.alertas.push({ nivel: 'atencao', texto: `Contrato(s) citado(s) na inicial (${citados.join(', ')}) não aparece(m) no ${pacote?.rotulos?.sistemaContratos || 'sistema do cliente'}.`, regra: 'conferencia' });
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
function preClassificarAcoes({ pacote, numeroAtual, outras, idCliente }) {
  const grupo = (pacote?.nomesGrupoCliente || []).map(norm);
  const atual = soDigitos(numeroAtual);
  const res = { contraGrupo: [], contraOutrosBancos: [], outras: [] };
  for (const o of outras || []) {
    if (soDigitos(o.numero) === atual) continue;
    const passivo = norm(o.passivo || o.partes);
    // ação da base interna do mesmo cliente é contra o grupo, ainda que o passivo não esteja cadastrado
    const doCliente = idCliente && o.idCliente && String(o.idCliente) === String(idCliente);
    if (doCliente || grupo.some((g) => passivo.includes(g))) res.contraGrupo.push(o);
    else if (o.ehBanco) res.contraOutrosBancos.push(o);
    else res.outras.push(o);
  }
  return res;
}

/**
 * Converte a comparação (LLM) em conexão / litispendência / coisa julgada (Manual 1.2, 1.5, 1.6 e cap. 15).
 * comp: { mesmoPedido, mesmaCausaDePedir, mesmasPartes, mesmaEmpresa, faseConhecimento } (null = sem comparação)
 * criterio (pacote.conexao.criterio): 'outraAcaoContraOGrupo' = para o cliente, basta a parte ter outra ação
 * contra o grupo, sem trânsito; sem ele, exige mesma causa de pedir contra a mesma empresa.
 */
function enquadrarRelacao(acao, comp, { criterio } = {}) {
  const transitado = acao.transitado === true;
  if (comp?.mesmasPartes && comp.mesmoPedido && comp.mesmaCausaDePedir) {
    return transitado ? 'coisaJulgada' : 'litispendencia';
  }
  if (transitado || comp?.faseConhecimento === false) return null;
  if (criterio === 'outraAcaoContraOGrupo') return 'conexao';
  return comp?.mesmaCausaDePedir && comp.mesmaEmpresa ? 'conexao' : null;
}

// conexão informada pelo usuário (consulta do CPF no tribunal) vale sobre a encontrada pela busca automática:
// marcada => os processos que ele digitou; desmarcada => nenhuma. Sem informação manual, fica a automática.
function conexaoEfetiva(analise) {
  const m = analise?.conexaoManual;
  if (!m) return analise?.diligencias?.conexao || [];
  if (!m.marcada) return [];
  const auto = new Map((analise?.diligencias?.conexao || []).map((x) => [soDigitos(x.numero), x]));
  return (m.processos || []).map((n) => auto.get(soDigitos(n)) || { numero: n, origem: 'manual' });
}
const diligenciasEfetivas = (analise) => ({ ...(analise?.diligencias || {}), conexao: conexaoEfetiva(analise) });

module.exports = {
  conexaoEfetiva, diligenciasEfetivas,
  fichaPlana, empresasNoPolo, empresasNoTexto, derivarProduto, subsidiosDaMatriz, montarFatos, contratosDiscutidos, fimDosContratos,
  decidirTriagem, decidirParecer, precisaRevisao, escolherContrato,
  preClassificarAcoes, enquadrarRelacao, nomeTese, nomePreliminar, hojeISO, v,
};
