// node --test test/
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { evaluate, anosEntre } = require('../shared/regras');
const D = require('../shared/decisao');
const U = require('../shared/util');

const pacote = JSON.parse(fs.readFileSync(path.join(__dirname, '../pacotes/crefisa-2026.2.json'), 'utf8'));
const HOJE = '2026-10-21';

const fichaBase = (extra = {}) => ({
  autor: { nome: { valor: 'MARIA DA SILVA', pagina: 1, trecho: 'MARIA DA SILVA' }, cpf: { valor: '123.456.789-09', pagina: 1, trecho: 'CPF' }, menorOuIncapaz: false },
  poloPassivo: [{ nome: 'BANCO CREFISA S/A', cnpj: '61.033.106/0001-86' }],
  contratos: [{ numero: '0123456', produto: 'consignado' }],
  processo: { pedeGratuidade: true, caixaNoPolo: false },
  ...extra,
});

test('operadores de data', () => {
  assert.equal(anosEntre('2016-10-21', HOJE), 10);
  assert.equal(anosEntre('2016-10-22', HOJE), 9);
  assert.equal(evaluate({ dataAteInclusive: ['23/08/2023', '2023-08-23'] }, {}), true);
  assert.equal(evaluate({ dataAteInclusive: ['24/08/2023', '2023-08-23'] }, {}), false);
});

test('polo: consignado com Banco Crefisa no polo = sem retificação', () => {
  const dec = D.decidirTriagem({ pacote, ficha: fichaBase(), triagemLLM: { produto: 'consignado', teses: [{ tese: 'revisional.consignado', confianca: 0.9 }] }, diligencias: {}, hoje: HOJE });
  assert.equal(dec.poloPassivo.empresaId, 'banco');
  assert.ok(!dec.preliminares.some((p) => p.preliminar === 'retificacao_polo_passivo'));
});

test('polo: empréstimo pessoal ajuizado contra o Banco Crefisa = retificação (1.7)', () => {
  const dec = D.decidirTriagem({ pacote, ficha: fichaBase({ contratos: [{ produto: 'pessoal' }] }), triagemLLM: { produto: 'pessoal', teses: [{ tese: 'revisional.pessoal', confianca: 0.9 }] }, diligencias: {}, hoje: HOJE });
  assert.equal(dec.poloPassivo.empresaId, 'cfi');
  assert.ok(dec.preliminares.some((p) => p.preliminar === 'retificacao_polo_passivo'));
});

test('polo: superendividamento com dívidas de vários produtos e Crefisa S/A no polo = sem retificação', () => {
  const ficha = fichaBase({
    poloPassivo: [{ nome: 'Banco Santander S.A.', cnpj: '90.400.888/1144-07' }, { nome: 'CREFISA S.A.', cnpj: '60.779.196/0001-96' }],
    contratos: [{ produto: 'consignado' }, { produto: 'cartao' }, { produto: null }],
  });
  const dec = D.decidirTriagem({ pacote, ficha, triagemLLM: { produto: 'nao_identificado', teses: [{ tese: 'superendividamento', papel: 'principal' }] }, diligencias: {}, hoje: HOJE });
  assert.ok(!dec.preliminares.some((p) => p.preliminar === 'retificacao_polo_passivo'));
});

test('empresasNoPolo: "BANCO CREFISA S/A" não vira CFI por apelido', () => {
  assert.deepEqual(D.empresasNoPolo({ poloPassivo: [{ nome: 'BANCO CREFISA S/A' }] }, pacote), ['banco']);
  assert.deepEqual(D.empresasNoPolo({ poloPassivo: [{ nome: 'CREFISA S/A CREDITO FINANCIAMENTO E INVESTIMENTOS' }] }, pacote), ['cfi']);
});

test('conexão puxa abuso e gratuidade (1.2 a 1.4); captador por score', () => {
  const dec = D.decidirTriagem({
    pacote, ficha: fichaBase(),
    triagemLLM: { produto: 'consignado', teses: [{ tese: 'desconto.padrao', confianca: 0.95 }] },
    diligencias: { conexao: [{ numero: 'x' }], advogado: { faixa: 'ofensor' } }, hoje: HOJE,
  });
  const ids = dec.preliminares.map((p) => p.preliminar);
  for (const p of ['conexao', 'abuso_direito_demandar', 'revogacao_gratuidade', 'advogado_captador']) assert.ok(ids.includes(p), p);
});

test('captador: faixa atenção só alerta; preliminar só para ofensor/lista', () => {
  const dec = D.decidirTriagem({
    pacote, ficha: fichaBase(),
    triagemLLM: { produto: 'consignado', teses: [{ tese: 'desconto.padrao', confianca: 0.95 }] },
    diligencias: { advogado: { faixa: 'atencao' } }, hoje: HOJE,
  });
  assert.ok(!dec.preliminares.some((p) => p.preliminar === 'advogado_captador'));
  assert.ok(dec.alertas.some((a) => a.regra === 'captador-indicios'));
});

test('ação só de exibição: fraude subsidiária é descartada; com pedido de mérito, fica', () => {
  const triagemLLM = { produto: 'consignado', teses: [{ tese: 'exibicao.banco', papel: 'principal', confianca: 0.95 }, { tese: 'fraude', papel: 'subsidiaria', confianca: 0.9 }] };
  const so = D.decidirTriagem({ pacote, ficha: fichaBase({ pedidos: [{ tipo: 'exibicao_documentos' }, { tipo: 'acessorio' }] }), triagemLLM, diligencias: {}, hoje: HOJE });
  assert.ok(!so.teses.some((t) => t.tese === 'fraude'));
  assert.ok(so.alertas.some((a) => a.regra === 'so-exibicao'));
  const comMerito = D.decidirTriagem({ pacote, ficha: fichaBase({ pedidos: [{ tipo: 'exibicao_documentos' }, { tipo: 'declaratoria_inexistencia' }] }), triagemLLM, diligencias: {}, hoje: HOJE });
  assert.ok(comMerito.teses.some((t) => t.tese === 'fraude'));
});

test('sem reconhecer a contratação e pedindo nulidade: principal vira fraude; com contrato admitido, não', () => {
  const pedidos = [{ tipo: 'declaratoria_inexistencia' }, { tipo: 'repeticao_em_dobro' }, { tipo: 'cancelamento_debito_automatico' }];
  const ficha = fichaBase({ poloPassivo: [{ nome: 'CREFISA S/A CFI', cnpj: '60.779.196/0001-96' }], pedidos, fatos: { resumo: 'Descontos na conta do Bolsa Família.' } });
  const teses = [{ tese: 'cancelamento_contrato', papel: 'principal', confianca: 0.8 }, { tese: 'desconto.conta', papel: 'principal', confianca: 0.8 }];
  const dec = D.decidirTriagem({ pacote, ficha, triagemLLM: { produto: 'pessoal', respostas: { reconheceContratacao: 'nao_informado' }, teses }, diligencias: {}, hoje: HOJE });
  assert.deepEqual(dec.teses.filter((t) => t.papel === 'principal').map((t) => t.tese), ['fraude']);
  assert.ok(!dec.teses.some((t) => t.tese === 'cancelamento_contrato'));
  assert.ok(dec.teses.some((t) => t.tese === 'desconto.conta' && t.papel === 'subsidiaria'));
  const admitido = D.decidirTriagem({ pacote, ficha, triagemLLM: { produto: 'pessoal', respostas: { reconheceContratacao: 'sim' }, teses: [{ tese: 'cancelamento_contrato', papel: 'principal', confianca: 0.8 }] }, diligencias: {}, hoje: HOJE });
  assert.deepEqual(admitido.teses.map((t) => t.tese), ['cancelamento_contrato']);
});

test('negativação: parte que nega a contratação => fraude + negativação; só a inscrição => negativação (4.3)', () => {
  const ficha = fichaBase({ pedidos: [{ tipo: 'declaratoria_inexistencia' }, { tipo: 'exclusao_negativacao' }, { tipo: 'dano_moral' }, { tipo: 'acessorio' }] });
  const triagemLLM = { produto: 'pessoal', respostas: { reconheceContratacao: 'nao' }, teses: [{ tese: 'fraude', papel: 'principal', confianca: 0.83 }, { tese: 'negativacao.orgaos', papel: 'subsidiaria', confianca: 0.99 }] };
  const dec = D.decidirTriagem({ pacote, ficha, triagemLLM, diligencias: {}, hoje: HOJE });
  assert.deepEqual(dec.teses.map((t) => `${t.tese}/${t.papel}`), ['fraude/principal', 'negativacao.orgaos/subsidiaria']);
  // só a inscrição (SCR sem notificação, sem declaratória): fica só a negativação
  const scr = D.decidirTriagem({ pacote, ficha: fichaBase({ pedidos: [{ tipo: 'exclusao_negativacao' }, { tipo: 'dano_moral' }] }), triagemLLM: { produto: 'pessoal', teses: [{ tese: 'negativacao.scr', papel: 'principal' }] }, diligencias: {}, hoje: HOJE });
  assert.deepEqual(scr.teses.map((t) => `${t.tese}/${t.papel}`), ['negativacao.scr/principal']);
  // com repetição de descontos não é só negativação: fraude fica
  const comDesconto = D.decidirTriagem({ pacote, ficha: fichaBase({ pedidos: [...ficha.pedidos, { tipo: 'repeticao_em_dobro' }] }), triagemLLM, diligencias: {}, hoje: HOJE });
  assert.ok(comDesconto.teses.some((t) => t.tese === 'fraude' && t.papel === 'principal'));
});

test('desconto em conta de benefício social como principal: acumula só revisional e cancelamento do débito, se pedidos', () => {
  const bf = { resumo: 'Descontos direto na conta que recebe o Bolsa Família.' };
  const triagemLLM = { produto: 'pessoal', teses: [{ tese: 'desconto.conta', papel: 'principal', confianca: 0.9 }, { tese: 'cancelamento_debito', papel: 'subsidiaria' }, { tese: 'revisional.pessoal', papel: 'subsidiaria' }] };
  const dec = D.decidirTriagem({ pacote, ficha: fichaBase({ contratos: [{ produto: 'pessoal' }], fatos: bf }), triagemLLM, diligencias: {}, hoje: HOJE });
  assert.deepEqual(dec.teses.map((t) => t.tese), ['desconto.conta']);
  const pedidos = [{ tipo: 'revisao_juros' }, { tipo: 'cancelamento_debito_automatico' }];
  const acumula = D.decidirTriagem({ pacote, ficha: fichaBase({ contratos: [{ produto: 'pessoal' }], pedidos, fatos: bf }), triagemLLM: { produto: 'pessoal', teses: [{ tese: 'desconto.conta', papel: 'principal' }, { tese: 'desconto.padrao', papel: 'subsidiaria' }] }, diligencias: {}, hoje: HOJE });
  assert.deepEqual(acumula.teses.map((t) => `${t.tese}/${t.papel}`).sort(), ['cancelamento_debito/subsidiaria', 'desconto.conta/principal', 'revisional.pessoal/subsidiaria']);
  // como subsidiária de desconto padrão, não mexe
  const padrao = D.decidirTriagem({ pacote, ficha: fichaBase({ fatos: bf }), triagemLLM: { produto: 'pessoal', teses: [{ tese: 'desconto.padrao', papel: 'principal' }, { tese: 'desconto.conta', papel: 'subsidiaria' }] }, diligencias: {}, hoje: HOJE });
  assert.equal(padrao.teses.length, 2);
  // 5.2 é só para Bolsa Família: BPC na conta é desconto padrão
  const bpc = D.decidirTriagem({ pacote, ficha: fichaBase({ contratos: [{ produto: 'pessoal' }], fatos: { resumo: 'Conta recebe o BPC da filha.' } }), triagemLLM, diligencias: {}, hoje: HOJE });
  assert.deepEqual(bpc.teses.filter((t) => t.papel === 'principal').map((t) => t.tese), ['desconto.padrao']);
  assert.ok(!bpc.teses.some((t) => t.tese === 'desconto.conta'));
});

test('desconto padrão: cancelamento do débito automático sai; pedido expresso de cancelamento do contrato reconhecido entra (5.1, 7, 15)', () => {
  const pedidos = [{ tipo: 'cancelamento_debito_automatico' }, { tipo: 'repeticao_em_dobro' }];
  const triagemLLM = { produto: 'pessoal', respostas: { reconheceContratacao: 'sim' }, teses: [{ tese: 'cancelamento_debito', papel: 'principal' }, { tese: 'desconto.padrao', papel: 'subsidiaria' }] };
  const dec = D.decidirTriagem({ pacote, ficha: fichaBase({ contratos: [{ produto: 'pessoal' }], pedidos }), triagemLLM, diligencias: {}, hoje: HOJE });
  assert.deepEqual(dec.teses.map((t) => `${t.tese}/${t.papel}`), ['desconto.padrao/principal']);
  const comCancel = D.decidirTriagem({ pacote, ficha: fichaBase({ contratos: [{ produto: 'pessoal' }], pedidos: [...pedidos, { tipo: 'cancelamento_contrato' }] }), triagemLLM, diligencias: {}, hoje: HOJE });
  assert.deepEqual(comCancel.teses.map((t) => `${t.tese}/${t.papel}`), ['desconto.padrao/principal', 'cancelamento_contrato/subsidiaria']);
  // só cancelamento do débito (sem desconto padrão): fica
  const soDebito = D.decidirTriagem({ pacote, ficha: fichaBase({ contratos: [{ produto: 'pessoal' }], pedidos }), triagemLLM: { ...triagemLLM, teses: [{ tese: 'cancelamento_debito', papel: 'principal' }] }, diligencias: {}, hoje: HOJE });
  assert.deepEqual(soDebito.teses.map((t) => t.tese), ['cancelamento_debito']);
});

test('contrato de outra instituição: mero pagador/portabilidade ficam e fraude sai (10)', () => {
  const triagemLLM = { produto: 'consignado', respostas: { reconheceContratacao: 'parcial' }, teses: [{ tese: 'fraude', papel: 'principal' }, { tese: 'portabilidade_beneficio', papel: 'subsidiaria' }, { tese: 'mero_pagador', papel: 'subsidiaria' }] };
  const dec = D.decidirTriagem({ pacote, ficha: fichaBase({ pedidos: [{ tipo: 'declaratoria_inexistencia' }] }), triagemLLM, diligencias: {}, hoje: HOJE });
  assert.deepEqual(dec.teses.map((t) => `${t.tese}/${t.papel}`).sort(), ['mero_pagador/principal', 'portabilidade_beneficio/principal']);
});

test('feedback 04/12: contrato do cliente negado, com portabilidade narrada ao lado, fica só fraude (pasta 484685)', () => {
  const triagemLLM = { produto: 'pessoal', respostas: { reconheceContratacao: 'nao' }, teses: [{ tese: 'fraude', papel: 'principal' }, { tese: 'portabilidade_beneficio', papel: 'subsidiaria' }] };
  const dec = D.decidirTriagem({ pacote, ficha: fichaBase({ pedidos: [{ tipo: 'declaratoria_inexistencia' }], contratosDoCliente: ['064870048485'] }), triagemLLM, diligencias: {}, hoje: HOJE });
  assert.deepEqual(dec.teses.map((t) => t.tese), ['fraude']);
});

test('feedback 04/12: fraude principal não acumula desconto padrão (pasta 484256)', () => {
  const triagemLLM = { produto: 'pessoal', respostas: { reconheceContratacao: 'parcial' }, teses: [{ tese: 'fraude', papel: 'principal' }, { tese: 'desconto.padrao', papel: 'principal' }] };
  const dec = D.decidirTriagem({ pacote, ficha: fichaBase({ pedidos: [{ tipo: 'declaratoria_inexistencia' }, { tipo: 'repeticao_em_dobro' }] }), triagemLLM, diligencias: {}, hoje: HOJE });
  assert.deepEqual(dec.teses.map((t) => t.tese), ['fraude']);
});

test('negativação de débito desconhecido no Juizado: incompetência; reconhecendo o contrato, não', () => {
  const ficha = fichaBase({ processo: { juizo: 'Juizado Especial Cível' }, pedidos: [{ tipo: 'exclusao_negativacao' }, { tipo: 'dano_moral' }] });
  const neg = (r) => ({ produto: 'pessoal', respostas: { reconheceContratacao: r }, teses: [{ tese: 'negativacao.orgaos', papel: 'principal' }] });
  assert.ok(D.decidirTriagem({ pacote, ficha, triagemLLM: neg('nao'), diligencias: {}, hoje: HOJE }).preliminares.some((p) => p.preliminar === 'incompetencia_juizado'));
  assert.ok(!D.decidirTriagem({ pacote, ficha, triagemLLM: neg('sim'), diligencias: {}, hoje: HOJE }).preliminares.some((p) => p.preliminar === 'incompetencia_juizado'));
});

test('telas do SAG: vários contratos do cliente sem identificado listam todos; números só da inicial, só se único', () => {
  const tela = (ficha) => D.decidirTriagem({ pacote, ficha, triagemLLM: { produto: 'pessoal', teses: [{ tese: 'superendividamento', papel: 'principal' }] }, diligencias: {}, hoje: HOJE })
    .subsidiosSolicitar.map((s) => s.item).find((i) => /SAG/.test(i));
  assert.match(tela(fichaBase({ contratos: [{ numero: '524286827', produto: 'consignado' }, { numero: '559849137', produto: 'pessoal' }], contratosDoCliente: ['041220033160', '041220033531'] })), /contratos nº 041220033160, 041220033531/);
  assert.match(tela(fichaBase({ contratos: [{ numero: '524286827', produto: 'consignado' }, { numero: '559849137', produto: 'pessoal' }] })), /todos os contratos/);
});

test('conexão informada pelo usuário vale sobre a automática e gera as preliminares (1.2 a 1.4)', () => {
  const auto = { diligencias: { conexao: [{ numero: '0000001-91.2026.8.26.0100', origem: 'djen' }] } };
  assert.equal(D.conexaoEfetiva(auto).length, 1);
  assert.deepEqual(D.conexaoEfetiva({ ...auto, conexaoManual: { marcada: false } }), []);
  const manual = { diligencias: {}, conexaoManual: { marcada: true, processos: ['1234567-89.2025.8.26.0100'] } };
  assert.deepEqual(D.conexaoEfetiva(manual).map((x) => x.numero), ['1234567-89.2025.8.26.0100']);
  const dec = D.decidirTriagem({ pacote, ficha: fichaBase(), triagemLLM: { produto: 'consignado', teses: [{ tese: 'revisional.consignado', papel: 'principal' }] }, diligencias: D.diligenciasEfetivas(manual), hoje: HOJE });
  assert.ok(['conexao', 'abuso_direito_demandar'].every((id) => dec.preliminares.some((p) => p.preliminar === id)));
});

test('fraude no Juizado Especial: preliminar de incompetência; fora do juizado ou sem fraude, não', () => {
  const capaJec = { capa: { tipoProcedimento: 'Procedimento do Juizado Especial Cível' } };
  const fraude = { produto: 'pessoal', teses: [{ tese: 'fraude', papel: 'principal', confianca: 0.9 }] };
  const tem = (dec) => dec.preliminares.some((p) => p.preliminar === 'incompetencia_juizado');
  assert.ok(tem(D.decidirTriagem({ pacote, ficha: fichaBase(), triagemLLM: fraude, diligencias: capaJec, hoje: HOJE })));
  assert.ok(!tem(D.decidirTriagem({ pacote, ficha: fichaBase(), triagemLLM: fraude, diligencias: { capa: { tipoProcedimento: 'Procedimento Comum Cível' } }, hoje: HOJE })));
  assert.ok(!tem(D.decidirTriagem({ pacote, ficha: fichaBase(), triagemLLM: { produto: 'pessoal', teses: [{ tese: 'desconto.padrao', papel: 'principal' }] }, diligencias: capaJec, hoje: HOJE })));
});

test('escolherContrato: identificado na leitura, data exata (±3 dias) e mês/ano com um só contrato', () => {
  const sag = { contratos: [
    { numero: '516120064306', dataCelebracao: '2025-02-22', status: 'aberto' },
    { numero: '516120246023', dataCelebracao: '2025-10-14', status: 'aberto' },
    { numero: '516120999999', dataCelebracao: '2026-03-01', status: 'aberto' },
  ] };
  assert.equal(D.escolherContrato({ contratoIdentificado: { numero: '516120246023', criterio: 'x' } }, sag).numero, '516120246023');
  assert.equal(D.escolherContrato({ contratos: [{ dataContratacao: '2025-02-24' }] }, sag).numero, '516120064306');
  assert.equal(D.escolherContrato({ contratos: [{ dataContratacao: '2025-10' }] }, sag).numero, '516120246023');
  // sem nada: o em aberto mais recente
  assert.equal(D.escolherContrato({}, sag).numero, '516120999999');
});

test('contrato identificado: telas do SAG só desse contrato', () => {
  const ficha = fichaBase({ contratoIdentificado: { numero: '516120246023', criterio: 'data e valor' } });
  const dec = D.decidirTriagem({ pacote, ficha, triagemLLM: { produto: 'pessoal', teses: [{ tese: 'revisional.pessoal', papel: 'principal' }] }, diligencias: {}, hoje: HOJE });
  const itens = dec.subsidiosSolicitar.map((x) => x.item);
  assert.ok(itens.some((i) => i.includes('contrato nº 516120246023')));
  assert.ok(!itens.some((i) => /todos os contratos/.test(i)));
});

test('outro cliente: pacote sem políticas nem troca de subsídio não sofre os ajustes da Crefisa', () => {
  const outro = { ...pacote, politicasTriagem: [], subsidioDoContratoDiscutido: null };
  const triagemLLM = { produto: 'pessoal', respostas: { reconheceContratacao: 'nao_informado' }, teses: [{ tese: 'desconto.conta', papel: 'principal' }, { tese: 'cancelamento_debito', papel: 'subsidiaria' }] };
  const ficha = fichaBase({ pedidos: [{ tipo: 'declaratoria_inexistencia' }], contratoIdentificado: { numero: '516120246023', criterio: 'x' } });
  const dec = D.decidirTriagem({ pacote: outro, ficha, triagemLLM, diligencias: {}, hoje: HOJE });
  assert.deepEqual(dec.teses.map((t) => t.tese).sort(), ['cancelamento_debito', 'desconto.conta']);
  assert.ok(dec.subsidiosSolicitar.some((x) => /todos os contratos/.test(x.item)));
  // com as políticas do pacote da Crefisa, a mesma leitura vira fraude
  const crefisa = D.decidirTriagem({ pacote, ficha, triagemLLM, diligencias: {}, hoje: HOJE });
  assert.equal(crefisa.teses.find((t) => t.papel === 'principal')?.tese, 'fraude');
});

test('mero pagador: empréstimo da própria Crefisa com benefício no Banco Crefisa não é mero pagador (10)', () => {
  const ficha = fichaBase({
    autor: { nome: 'JOÃO', recebeBeneficioPorEmpresaDoCliente: { valor: true, pagina: 3 } },
    poloPassivo: [{ nome: 'BANCO CREFISA S.A.', cnpj: '61.033.106/0001-86' }],
    contratos: [{ produto: 'pessoal' }],
  });
  const triagemLLM = { produto: 'pessoal', teses: [{ tese: 'fraude', papel: 'principal', confianca: 0.9 }] };
  const dec = D.decidirTriagem({ pacote, ficha, triagemLLM, diligencias: {}, hoje: HOJE });
  assert.ok(!dec.teses.some((t) => t.tese === 'mero_pagador'));
  assert.ok(dec.preliminares.some((p) => p.preliminar === 'retificacao_polo_passivo'));
});

test('fraude e revisional não ficam principais juntas (cap. 15)', () => {
  const dec = D.decidirTriagem({ pacote, ficha: fichaBase(), triagemLLM: { produto: 'consignado', teses: [{ tese: 'revisional.consignado', confianca: 0.8 }, { tese: 'fraude', confianca: 0.9 }] }, diligencias: {}, hoje: HOJE });
  const principais = dec.teses.filter((t) => t.papel === 'principal').map((t) => t.tese);
  assert.deepEqual(principais, ['fraude']);
  assert.ok(dec.precisaRevisao.obrigatoria);
});

test('tese fora da taxonomia é descartada', () => {
  const dec = D.decidirTriagem({ pacote, ficha: fichaBase(), triagemLLM: { teses: [{ tese: 'inventada', confianca: 1 }] }, diligencias: {}, hoje: HOJE });
  assert.equal(dec.teses.length, 0);
});

test('matriz: fraude.whats herda "*" e "fraude"', () => {
  const itens = D.subsidiosDaMatriz(pacote, ['fraude.whats']).map((x) => x.item);
  assert.ok(itens[0].startsWith('Telas do SAG'));
  assert.ok(itens.includes('Trilha da conversa no WhatsApp'));
  assert.ok(itens.includes('Trilha da contratação'));
});

test('exibição genérica: aguarda despacho e só pede SAG', () => {
  const dec = D.decidirTriagem({ pacote, ficha: fichaBase({ contratos: [] }), triagemLLM: { teses: [{ tese: 'exibicao.generica', confianca: 0.9 }] }, diligencias: {}, hoje: HOJE });
  assert.ok(dec.aguardarDespacho);
  assert.equal(dec.subsidiosSolicitar.length, 1);
});

// equipe (04/12): é com indicação quando a inicial ou os anexos do autor trazem algum dado que leve a um contrato
const segs = (...anexos) => [{ docId: 'ini', tipo: 'peticao_inicial' }, ...anexos.map((tipo) => ({ docId: 'ini', tipo })), { docId: 'cli', tipo: 'extrato_bancario' }];
const exib = (tese, ficha, segmentos) => D.decidirTriagem({ pacote, ficha, triagemLLM: { produto: 'pessoal', teses: [{ tese, confianca: 0.9 }] }, diligencias: {}, segmentos, hoje: HOJE }).teses.map((t) => t.tese);

test('exibição: dado de contrato na inicial = com indicação', () => {
  assert.deepEqual(exib('exibicao.generica', fichaBase({ contratos: [{ numero: '010420421185', produto: 'pessoal' }] }), segs()), ['exibicao.pessoal']);
});

test('exibição: extrato anexado pelo autor = com indicação; o do cliente não conta', () => {
  assert.deepEqual(exib('exibicao.generica', fichaBase({ contratos: [] }), segs('extrato_bancario')), ['exibicao.pessoal']);
  assert.deepEqual(exib('exibicao.pessoal', fichaBase({ contratos: [{ produto: 'pessoal' }] }), segs('reclamacao_administrativa')), ['exibicao.generica']);
});

test('exibição: relatório SCR anexado pelo autor = com indicação (retorno 07/12, pasta 486745)', () => {
  assert.deepEqual(exib('exibicao.pessoal', fichaBase({ contratos: [{ produto: 'pessoal' }] }), segs('relatorio_scr')), ['exibicao.pessoal']);
});

test('exibição: sem segmentação não mexe no enquadramento', () => {
  assert.deepEqual(exib('exibicao.pessoal', fichaBase({ contratos: [] }), undefined), ['exibicao.pessoal']);
});

test('débito automático gera tentativa de acordo (cap. 8 e 13)', () => {
  const dec = D.decidirTriagem({ pacote, ficha: fichaBase(), triagemLLM: { teses: [{ tese: 'cancelamento_debito', confianca: 0.9 }] }, diligencias: {}, hoje: HOJE });
  assert.equal(dec.acordo.length, 1);
});

const triagemAprovada = (teses) => D.decidirTriagem({ pacote, ficha: fichaBase(), triagemLLM: { produto: 'consignado', teses: teses.map((t) => ({ tese: t, confianca: 0.95 })) }, diligencias: {}, hoje: HOJE });

test('prescrição decenal bloqueia o contrato mesmo em fraude (1.9.3)', () => {
  const dec = D.decidirParecer({
    pacote, ficha: fichaBase(), decisaoTriagem: triagemAprovada(['fraude']),
    sag: { encontrado: true, contratos: [{ numero: '0123456', dataCelebracao: '2014-03-10', ultimoPagamento: '2016-01-10', status: 'liquidado', canal: 'filial' }] },
    hoje: HOJE,
  });
  assert.equal(dec.campos.prescricao, 'decenal');
  assert.ok(dec.bloqueados.some((b) => b.documento === 'contrato'));
  assert.ok(!dec.juntar.some((j) => j.documento === 'contrato'));
  assert.ok(dec.teses.some((t) => t.tese === 'fraude.filial'));
});

test('quinquenal em revisional sem sanção: não junta; com sanção: junta (1.9.2)', () => {
  const sag = { encontrado: true, contratos: [{ numero: '0123456', dataCelebracao: '2019-01-10', ultimoPagamento: '2020-05-10', status: 'liquidado' }] };
  const sem = D.decidirParecer({ pacote, ficha: fichaBase(), decisaoTriagem: triagemAprovada(['revisional.consignado']), sag, hoje: HOJE });
  assert.equal(sem.campos.prescricao, 'quinquenal');
  assert.ok(sem.bloqueados.some((b) => b.documento === 'contrato'));
  const com = D.decidirParecer({ pacote, ficha: fichaBase(), decisaoTriagem: triagemAprovada(['revisional.consignado']), sag, decisaoJudicial: { sancao: true }, hoje: HOJE });
  assert.ok(com.juntar.some((j) => j.documento === 'contrato'));
  assert.ok(!com.bloqueados.some((b) => b.documento === 'contrato'));
});

test('quinquenal em fraude: junta contrato e trilha independentemente de multa', () => {
  const dec = D.decidirParecer({
    pacote, ficha: fichaBase(), decisaoTriagem: triagemAprovada(['fraude']),
    sag: { encontrado: true, contratos: [{ numero: '0123456', dataCelebracao: '2019-01-10', ultimoPagamento: '2020-05-10', status: 'liquidado', canal: 'app' }] }, hoje: HOJE,
  });
  assert.ok(dec.juntar.some((j) => j.documento === 'contrato'));
  assert.ok(dec.juntar.some((j) => j.documento === 'trilha'));
  assert.ok(dec.teses.some((t) => t.tese === 'fraude.app'));
});

test('Toscana: até 23/08/2023 = gravação; depois = Web (6.7 e 6.8)', () => {
  const mk = (data) => D.decidirParecer({ pacote, ficha: fichaBase(), decisaoTriagem: triagemAprovada(['fraude']), sag: { encontrado: true, contratos: [{ numero: '0123456', dataCelebracao: data, ultimoPagamento: '2026-09-01', status: 'aberto', canal: 'toscana' }] }, hoje: HOJE });
  assert.ok(mk('2023-08-23').teses.some((t) => t.tese === 'fraude.toscana_ate_2308'));
  const depois = mk('2023-08-24');
  assert.ok(depois.teses.some((t) => t.tese === 'fraude.web'));
  assert.ok(!depois.teses.some((t) => t.tese === 'fraude.toscana_ate_2308'));
});

test('desconto em contrato aberto há mais de 5 anos do último pagamento: estorno + acordo (5.3)', () => {
  const dec = D.decidirParecer({ pacote, ficha: fichaBase(), decisaoTriagem: triagemAprovada(['desconto.padrao']), sag: { encontrado: true, contratos: [{ numero: '0123456', dataCelebracao: '2015-01-10', ultimoPagamento: '2020-01-10', status: 'aberto' }] }, hoje: HOJE });
  assert.ok(dec.teses.some((t) => t.tese === 'desconto.estorno'));
  assert.ok(dec.acordo.some((a) => /estorno/.test(a.motivo)));
});

test('SAG sem contrato: não é cliente (11)', () => {
  const dec = D.decidirParecer({ pacote, ficha: fichaBase(), decisaoTriagem: triagemAprovada(['fraude']), sag: { encontrado: false, contratos: [] }, hoje: HOJE });
  assert.ok(dec.teses.some((t) => t.tese === 'nao_cliente' && t.papel === 'principal'));
});

test('enquadrarRelacao: litispendência, coisa julgada, conexão', () => {
  const comp = { mesmasPartes: true, mesmoPedido: true, mesmaCausaDePedir: true, mesmaEmpresa: true };
  assert.equal(D.enquadrarRelacao({ transitado: false }, comp), 'litispendencia');
  assert.equal(D.enquadrarRelacao({ transitado: true }, comp), 'coisaJulgada');
  assert.equal(D.enquadrarRelacao({ transitado: false }, { ...comp, mesmoPedido: false }), 'conexao');
  assert.equal(D.enquadrarRelacao({ transitado: true }, { ...comp, mesmoPedido: false }), null);
  assert.equal(D.enquadrarRelacao({ transitado: false }, null), null);
  // critério do cliente: outra ação da parte contra o grupo, sem trânsito, já é conexão (mesmo sem comparação)
  const cfg = { criterio: 'outraAcaoContraOGrupo' };
  assert.equal(D.enquadrarRelacao({ transitado: false }, null, cfg), 'conexao');
  assert.equal(D.enquadrarRelacao({ transitado: false }, { mesmasPartes: true, mesmaEmpresa: false, mesmaCausaDePedir: null }, cfg), 'conexao');
  assert.equal(D.enquadrarRelacao({ transitado: true }, null, cfg), null);
  assert.equal(D.enquadrarRelacao({ transitado: false }, comp, cfg), 'litispendencia');
});

test('util: CPF, CNJ, score, template, partes', () => {
  assert.equal(U.cpfValido('123.456.789-09'), true);
  assert.equal(U.cpfValido('123.456.789-00'), false);
  assert.equal(U.numeroCnjValido('0024772-81.2015.8.16.0001'), true);
  assert.equal(U.numeroCnjValido('0024772-82.2015.8.16.0001'), false);
  const s = U.calcularScore({ processos12m: 600, pctBancos: 0.8, contraCliente: 12, iniciaisSimilares: 0, comarcasForaUf: 0, documentosRepetidos: 1 });
  assert.equal(s.total, 25 + 25 + 8 + 10);
  assert.equal(s.faixa, 'atencao');
  assert.equal(U.calcularScore({ processos12m: 600, pctBancos: 0.8, contraCliente: 60, documentosRepetidos: 1 }).faixa, 'ofensor');
  assert.equal(U.renderTemplate('A {{x}}{{#itens}} -{{item}}{{/itens}}{{^vazio}} ok{{/vazio}}', { x: 1, itens: [{ item: 'a' }, { item: 'b' }], vazio: [] }), 'A 1 -a -b ok');
  assert.deepEqual(U.separarPartes('R C A CREDIT FOMENTO MERCANTIL LTDA X MARIO MARCIO MOURA GOMES'), { ativo: 'R C A CREDIT FOMENTO MERCANTIL LTDA', passivo: 'MARIO MARCIO MOURA GOMES' });
  assert.equal(U.ehInstituicaoFinanceira('CAIXA ECONOMICA FEDERAL - CEF'), true);
  assert.equal(U.ehInstituicaoFinanceira('MARIO MARCIO'), false);
});

test('regras do pacote não usam operadores inexistentes', () => {
  // avalia todas as condições com fatos vazios: só pode falhar por operador desconhecido
  const { executarRegras } = require('../shared/regras');
  for (const fase of ['triagem', 'parecer']) {
    const dec = executarRegras(pacote.regras, { hoje: HOJE }, fase);
    assert.deepEqual(dec.erros, [], JSON.stringify(dec.erros));
  }
});

test('fichaPlana: contrato com "valor" e "pagina" não é confundido com evidência', () => {
  const ficha = {
    autor: { nome: { valor: 'FULANO', pagina: 2, trecho: 'FULANO' } },
    contratos: [{ numero: null, produto: 'pessoal', valor: null, pagina: 30, doc: 'x', trecho: 'EMPRÉSTIMO PESSOAL' }],
  };
  const p = D.fichaPlana(ficha);
  assert.equal(p.autor.nome, 'FULANO');
  assert.equal(p.contratos[0].produto, 'pessoal');
  assert.equal(D.derivarProduto(p, { produto: 'nao_identificado' }), 'pessoal');
});

test('contrato 0101 (conta corrente) => cheque especial, mesmo com a parte negando a contratação (9)', () => {
  const ficha = fichaBase({ contratoIdentificado: { numero: '010100005932' }, pedidos: [{ tipo: 'declaratoria_inexistencia' }, { tipo: 'repeticao_em_dobro' }] });
  const triagemLLM = { produto: 'pessoal', respostas: { reconheceContratacao: 'nao' }, teses: [{ tese: 'fraude', papel: 'principal' }] };
  const dec = D.decidirTriagem({ pacote, ficha, triagemLLM, diligencias: {}, hoje: HOJE });
  assert.deepEqual(dec.teses.map((t) => `${t.tese}/${t.papel}`), ['cheque_especial/principal']);
  const outro = D.decidirTriagem({ pacote, ficha: fichaBase({ contratoIdentificado: { numero: '097000125266' }, pedidos: ficha.pedidos }), triagemLLM, diligencias: {}, hoje: HOJE });
  assert.ok(outro.teses.some((t) => t.tese === 'fraude'));
});

test('modalidade da fraude pelos documentos do cliente: canal da trilha, refin automático, 0970 e Toscana após o corte (6.x)', () => {
  const C = require('../shared/canal-contratacao');
  const cfg = pacote.canalContratacao;
  const docs = [
    { nome: '_485746_525000016601-ELENILDA-TRILHA-01-12-2026_08h06.pdf', texto: 'RELATÓRIO CREFISA DIGITAL - WHATS ELENILDA Canal WHATS Liveness' },
    { nome: '_DCTO_ContratoAnexo_525000016601_ELENILDA_REIS_101555.pdf', texto: `${'x'.repeat(300)} Protocolo: f415 - 29/09/2025 16:32:08 (Proposta emitida via WHATSAPP )` },
    { nome: '_DCTO_ContratoAnexo_508020486043_MARCIA_LIMA.pdf', texto: `${'x'.repeat(300)} Protocolo: ab - 27/09/2025 10:00:00 (Proposta emitida via )` },
    { nome: '_DCTO_ContratoAnexo_024920001915_GLEICIANE.pdf', texto: `${'x'.repeat(300)} Protocolo: cd - 10/01/2024 09:00:00 (Proposta emitida via TOSCANA )` },
  ];
  const canais = C.canaisDosContratos(docs, cfg);
  assert.equal(C.modalidadeFraude(canais, '525000016601', cfg).tese, 'fraude.whats');
  assert.equal(C.modalidadeFraude(canais, '508020486043', cfg).tese, 'fraude.refin');
  assert.equal(C.modalidadeFraude(canais, '024920001915', cfg).tese, 'fraude.web');
  // vários contratos e nenhum identificado: não chuta
  assert.equal(C.modalidadeFraude(canais, null, cfg), null);
  assert.equal(C.modalidadeFraude(C.canaisDosContratos([{ nome: '_DCTO_CCB_097001788293_REGINALDO.pdf', texto: 'curto' }], cfg), null, cfg).tese, 'fraude.web');

  const ficha = fichaBase({ modalidadeFraude: C.modalidadeFraude(canais, '525000016601', cfg), pedidos: [{ tipo: 'declaratoria_inexistencia' }, { tipo: 'repeticao_em_dobro' }] });
  const dec = D.decidirTriagem({ pacote, ficha, triagemLLM: { produto: 'pessoal', respostas: { reconheceContratacao: 'nao' }, teses: [{ tese: 'fraude', papel: 'principal' }] }, diligencias: {}, hoje: HOJE });
  assert.deepEqual(dec.teses.map((t) => t.tese), ['fraude.whats']);
});

test('feedback 07/12: Tema 91 no TJMG; fora de MG e na Justiça Federal não', () => {
  const llm = { produto: 'pessoal', teses: [{ tese: 'revisional.pessoal', confianca: 0.9 }] };
  const tem91 = (processo, capa) => D.decidirTriagem({ pacote, ficha: fichaBase({ processo: { pedeGratuidade: false, ...processo } }), triagemLLM: llm, diligencias: { capa }, hoje: HOJE })
    .preliminares.some((p) => p.preliminar === 'tema91_tjmg');
  assert.equal(tem91({ uf: 'MG', justica: 'estadual' }), true);
  assert.equal(tem91({ uf: null }, { tribunal: 'TJMG — TJMG' }), true);
  assert.equal(tem91({ uf: 'BA', justica: 'estadual' }), false);
  assert.equal(tem91({ uf: 'MG', justica: 'federal' }), false);
});

test('feedback 07/12: revisional absorve o desconto padrão; encargo avulso na conta do Bolsa Família segue 5.1 (retorno 04/12)', () => {
  const llm = { produto: 'pessoal', teses: [{ tese: 'desconto.padrao', confianca: 0.9 }, { tese: 'revisional.pessoal', confianca: 0.9 }] };
  const pedidos = [{ tipo: 'revisao_juros' }, { tipo: 'repeticao_em_dobro' }];
  const teses = (fatos) => D.decidirTriagem({ pacote, ficha: fichaBase({ pedidos, fatos }), triagemLLM: llm, diligencias: {}, hoje: HOJE })
    .teses.map((t) => `${t.tese}/${t.papel}`).sort();
  assert.deepEqual(teses({ resumo: 'Juros acima da média; cobrança a maior.', ondeOcorreDesconto: 'conta' }), ['revisional.pessoal/principal']);
  assert.deepEqual(teses({ resumo: 'Encargos de R$ 33,39 na conta do Bolsa Família.', ondeOcorreDesconto: { valor: 'conta', pagina: 3 }, valoresDescontados: [{ valor: 159 }, { valor: 33.39, pagina: 4 }] }),
    ['revisional.pessoal/principal']);
  // "mora fabricada": só o encargo avulso na conta do Bolsa Família é desconto padrão (pastas 486702, 484564, 484591)
  const moraFabricada = { produto: 'pessoal', teses: [{ tese: 'desconto.padrao', confianca: 0.9 }] };
  assert.deepEqual(D.decidirTriagem({ pacote, ficha: fichaBase({ pedidos: [{ tipo: 'repeticao_em_dobro' }], fatos: { resumo: 'Encargos de R$ 33,39 na conta do Bolsa Família.', ondeOcorreDesconto: 'conta', valoresDescontados: [{ valor: 33.39 }] } }), triagemLLM: moraFabricada, diligencias: {}, hoje: HOJE }).teses.map((t) => t.tese), ['desconto.padrao']);
  // parcelas cobradas depois do fim do contrato, na mesma conta: segue desconto padrão (pasta 487427)
  const soDesconto = { produto: 'pessoal', teses: [{ tese: 'desconto.padrao', confianca: 0.9 }] };
  assert.deepEqual(D.decidirTriagem({ pacote, ficha: fichaBase({ pedidos: [{ tipo: 'repeticao_em_dobro' }], fatos: { resumo: 'Parcelas após o vencimento na conta do Bolsa Família.', ondeOcorreDesconto: 'conta', valoresDescontados: [{ valor: 159 }] } }), triagemLLM: soDesconto, diligencias: {}, hoje: HOJE }).teses.map((t) => t.tese), ['desconto.padrao']);
  // Bolsa Família citado, mas o desconto não é em conta: segue a revisional
  assert.deepEqual(teses({ resumo: 'Recebe Bolsa Família; juros abusivos.', ondeOcorreDesconto: 'beneficio' }), ['revisional.pessoal/principal']);
});

test('feedback 07/12: negativação sem negar a contratação ("desconhece o débito") = só negativação', () => {
  const pedidos = [{ tipo: 'declaratoria_inexistencia' }, { tipo: 'exclusao_negativacao' }, { tipo: 'dano_moral' }];
  const teses = (reconhece) => D.decidirTriagem({ pacote, ficha: fichaBase({ pedidos }), triagemLLM: { produto: 'pessoal', respostas: { reconheceContratacao: reconhece }, teses: [{ tese: 'negativacao.orgaos', confianca: 0.9 }] }, diligencias: {}, hoje: HOJE })
    .teses.map((t) => t.tese).sort();
  assert.deepEqual(teses('nao_informado'), ['negativacao.orgaos']);
  assert.deepEqual(teses('nao'), ['fraude', 'negativacao.orgaos']);
});

test('feedback 16/12: superendividamento sem documentos do cliente lista só o contrato identificado (pasta 489786)', () => {
  const contratos = [
    { numero: '1042180687814', produto: 'pessoal' }, { numero: '007096350338', produto: 'outro' }, { numero: '0004812748037110123', produto: 'outro' },
  ];
  const f = (pedidos) => fichaBase({ contratos, pedidos, contratoIdentificado: { numero: '1042180687814' }, contratosDoCliente: [] });
  assert.deepEqual(D.contratosDiscutidos(f([{ tipo: 'repactuacao' }]), pacote), ['1042180687814']);
});

test('feedback 07/12: contratos discutidos sem documentos do cliente e prescrição estimada pelas datas da inicial', () => {
  const contratos = [
    { numero: '060100105931', produto: 'pessoal', dataContratacao: '2016-04-14', qtdParcelas: 12 },
    { numero: '064950020715', produto: 'pessoal', dataContratacao: null, qtdParcelas: 12, trecho: '12 parcelas de R$ 358,51 a partir de 01/11/2018 até 01/10/2019' },
    { numero: '83.477.050', produto: 'outro' },
  ];
  const ficha = fichaBase({ contratos, contratoIdentificado: { numero: '060100105931' }, contratosDoCliente: [] });
  assert.deepEqual(D.contratosDiscutidos(ficha, pacote), ['060100105931', '064950020715']);
  assert.deepEqual(D.fimDosContratos(D.fichaPlana(ficha)), { fimMaisRecente: '2019-10-01', semFim: 0, total: 2 });
  const llm = { produto: 'pessoal', teses: [{ tese: 'revisional.pessoal', confianca: 0.9 }] };
  const presc = (f) => D.decidirTriagem({ pacote, ficha: f, triagemLLM: llm, diligencias: {}, hoje: HOJE }).preliminares.some((p) => p.preliminar === 'prescricao_quinquenal');
  assert.equal(presc(ficha), true);
  // um contrato sem data: não estima
  assert.equal(presc(fichaBase({ contratos: [...contratos, { numero: '064950025308', produto: 'pessoal' }] })), false);
  // contrato recente: não prescreveu
  assert.equal(presc(fichaBase({ contratos: [{ numero: '064950025308', produto: 'pessoal', dataContratacao: '2023-01-10', qtdParcelas: 12 }] })), false);
});

test('feedback 07/12: contrato do cliente com CNPJ da CFI é empréstimo pessoal (polo CFI), ainda que a inicial diga outro produto', () => {
  const C = require('../shared/canal-contratacao');
  const canais = C.canaisDosContratos([{ nome: '_DCTO_ContratoAnexo_060320020040_ROBERTO_231218.pdf', texto: `${'x'.repeat(250)} CREFISA S.A. CNPJ 60.779.196/0001-96 EMPRESTIMO PESSOAL` }], pacote.canalContratacao, pacote.empresas);
  assert.equal(canais['060320020040'].empresa, 'cfi');
  const ficha = fichaBase({ poloPassivo: [{ nome: 'BANCO CREFISA S A' }], contratos: [{ numero: '0000060320020040', produto: null }], contratosDoCliente: ['060320020040'], canaisContratos: canais });
  const dec = D.decidirTriagem({ pacote, ficha, triagemLLM: { produto: 'consignado', teses: [{ tese: 'negativacao.orgaos', confianca: 0.9 }] }, diligencias: {}, hoje: HOJE });
  assert.equal(dec.produto, 'pessoal');
  assert.equal(dec.poloPassivo.empresaId, 'cfi');
  assert.ok(dec.preliminares.some((p) => p.preliminar === 'retificacao_polo_passivo'));
});

test('fraude: cada contrato negado leva a tese da sua modalidade (equipe 08/12, pasta 487467)', () => {
  const ficha = fichaBase({
    poloPassivo: [{ nome: 'CREFISA S/A', cnpj: '60.779.196/0001-96' }],
    contratos: [{ numero: '516800040428', produto: 'pessoal' }, { numero: '516800059016', produto: 'pessoal' }, { numero: '096060206192', produto: 'pessoal' }],
    contratoIdentificado: { numero: '096060206192' },
    contratosDoCliente: ['096060206192', '516800040428', '516800059016'],
    canaisContratos: { '096060206192': { canal: 'whats' }, '516800040428': { canal: 'whats' }, '516800059016': { automatico: true, contratoLido: true, rodape: true } },
    modalidadeFraude: { tese: 'fraude.whats', canal: 'whats', contrato: '096060206192', criterio: 'canal na trilha/contrato' },
  });
  const teses = (f) => D.decidirTriagem({ pacote, ficha: f, triagemLLM: { produto: 'pessoal', teses: [{ tese: 'fraude', papel: 'principal', confianca: 0.9 }] }, diligencias: {}, hoje: HOJE }).teses.map((t) => t.tese);
  assert.deepEqual(teses(ficha).filter((t) => t.startsWith('fraude')).sort(), ['fraude.refin', 'fraude.whats']);
  // o refin automático não citado na inicial não entra
  assert.deepEqual(teses({ ...ficha, contratos: [{ numero: '096060206192', produto: 'pessoal' }] }).filter((t) => t.startsWith('fraude')), ['fraude.whats']);
  // pedidos dizem quais contratos são negados: o original reconhecido (outra modalidade) não entra; o negado em outro canal entra
  const comPedido = (canalOriginal, negados) => ({ ...ficha, canaisContratos: { ...ficha.canaisContratos, '516800040428': { canal: canalOriginal }, '516800059016': { canal: 'app' } },
    pedidos: [{ tipo: 'declaratoria_inexistencia', descricao: `Inexistência dos débitos dos contratos ${negados}` }] });
  assert.deepEqual(teses(comPedido('web', '516800059016 e 0960 602 06192')).filter((t) => t.startsWith('fraude')).sort(), ['fraude.app', 'fraude.whats']);
  // sem modalidade no contrato principal, a tese genérica vira a do contrato negado
  assert.deepEqual(teses({ ...comPedido('web', '516800059016'), modalidadeFraude: null }).filter((t) => t.startsWith('fraude')), ['fraude.app']);
});

test('feedback 16/12: score que já veio na pasta não é pedido na lista de subsídios da triagem', () => {
  const llm = { produto: 'pessoal', teses: [{ tese: 'revisional.pessoal', confianca: 0.9 }] };
  const itens = (nomesDocs) => D.decidirTriagem({ pacote, ficha: fichaBase(), triagemLLM: llm, diligencias: {}, hoje: HOJE, nomesDocs }).subsidiosSolicitar.map((x) => x.item);
  assert.ok(itens([]).includes('Score do cliente'));
  assert.ok(!itens(['109.376.456-21_ANA_PAULA_091226_193317.pdf']).includes('Score do cliente'));
  assert.ok(itens(['109.376.456-21_ANA_PAULA_091226_193317.pdf']).includes('Contrato e documentos contratuais'));
});
