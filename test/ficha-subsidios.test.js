'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { gerarFichaSubsidios } = require('../shared/ficha-subsidios');

const pacote = JSON.parse(fs.readFileSync(path.join(__dirname, '../pacotes/crefisa-2026.2.json'), 'utf8'));

const analise = {
  ficha: {
    processo: { juizo: { valor: 'JECC de Piripiri' } },
    contratoIdentificado: { numero: '097000125266' },
    fatos: { resumo: { valor: 'Autora analfabeta nega o empréstimo.' } },
    pedidos: [{ tipo: 'dano_moral' }, { tipo: 'repeticao_em_dobro' }, { tipo: 'acessorio' }],
  },
  triagem: {
    decisao: {
      teses: [{ tese: 'fraude.app', papel: 'subsidiaria' }, { tese: 'fraude', papel: 'principal' }],
      preliminares: [{ preliminar: 'incompetencia_juizado' }],
      subsidiosSolicitar: [{ item: 'Análise de fraude' }],
    },
  },
};

test('ficha de subsídios: audiência no juizado, modelo, mérito e documentos', () => {
  const t = gerarFichaSubsidios({
    pacote, processo: { novaPasta: '482176' }, analise, analista: 'Natália', ufEscritorio: 'MS',
    audiencia: { data: new Date('2026-12-10T18:15:00Z') },
    solicitacao: { itens: [{ item: 'A.F', recebido: false }, { item: 'Docs. banco', recebido: false }, { item: 'Contrato', recebido: true }] },
  });
  const l = t.split('\r\n\r\n');
  assert.equal(l[0], 'PASTA: 482176');
  assert.equal(l[1], 'FATAL: AUD. JUIZADO 10 de dezembro de 2026 às 14:15 h');
  assert.equal(l[2], 'ASSUNTO/MODELO: FRAUDE + FRAUDE APP');
  assert.equal(l[3], 'CONTRATO: 097000125266');
  assert.equal(l[4], 'PRELIMINARES: INCOMP. DO JUIZADO');
  // autora analfabeta no resumo não basta: tese analfabeto só no modelo a rogo
  assert.equal(l[5], 'MÉRITO: DANO MORAL - REPETIÇÃO DO INDÉBITO');
  // a equipe anota só as requisições especiais da tese (fraude.app herda as de fraude)
  assert.equal(l[6], 'DOCUMENTOS FALTANTES/SOLICITADOS: ANÁLISE DE FRAUDE + CCC');
  assert.match(t, /ANALISADO POR: NATÁLIA\r\n$/);
});

test('ficha de subsídios: sem audiência usa o prazo de contestação; documentos pela tese', () => {
  const t = gerarFichaSubsidios({ pacote, processo: { novaPasta: '486004' }, analise, prazoContestacao: new Date('2027-01-21T11:00:00Z') });
  assert.match(t, /FATAL: 21\/01\/2027/);
  assert.match(t, /DOCUMENTOS FALTANTES\/SOLICITADOS: ANÁLISE DE FRAUDE \+ CCC/);
  // pacote sem fichaDocumentos: o que a triagem manda pedir
  const t2 = gerarFichaSubsidios({ pacote: { ...pacote, fichaDocumentos: undefined }, processo: {}, analise });
  assert.match(t2, /DOCUMENTOS FALTANTES\/SOLICITADOS: Análise de fraude/);
});

test('ficha de subsídios: juizado pela capa do tribunal e sem analista quando ninguém aprovou', () => {
  const a = { ...analise, ficha: { ...analise.ficha, processo: { juizo: { valor: 'Vara Cível da Comarca de Piripiri' } } }, diligencias: { capa: { orgaoJulgador: 'JECC Piripiri Sede Cível' } } };
  const t = gerarFichaSubsidios({ pacote, processo: { novaPasta: '482047' }, analise: a, audiencia: { data: new Date('2026-12-09T11:30:00Z') } });
  assert.match(t, /FATAL: AUD\. JUIZADO 9 de dezembro de 2026 às 08:30 h/);
  assert.match(t, /ANALISADO POR: \r\n$/);
});

test('ficha de subsídios: preliminares como a equipe escreve, contrato no formato do cliente e AG. CITAÇÃO', () => {
  const a = {
    ficha: { contratoIdentificado: { numero: '7412' }, contratosDoCliente: ['040970037412', '040970038650'], pedidos: [{ tipo: 'revisao_juros' }, { tipo: 'repeticao_em_dobro' }] },
    diligencias: {
      advogado: { nome: 'Fulano de Tal' }, capa: { tipoProcedimento: 'Procedimento do Juizado Especial Cível' },
      conexao: [{ numero: '10430047620268110002' }, { numero: '10422166220268110002' }],
    },
    triagem: {
      decisao: {
        teses: [{ tese: 'revisional.pessoal', papel: 'principal' }],
        preliminares: [{ preliminar: 'advogado_captador' }, { preliminar: 'retificacao_polo_passivo' }, { preliminar: 'conexao' }, { preliminar: 'abuso_direito_demandar' }],
        poloPassivo: { empresaId: 'cfi' }, poloEmpresasIndicadas: ['banco'],
      },
    },
  };
  const t = gerarFichaSubsidios({ pacote, processo: { novaPasta: '486431' }, analise: a });
  assert.match(t, /FATAL: AG\. CITAÇÃO\r\n/);
  assert.match(t, /ASSUNTO\/MODELO: REVISIONAL – EMP PESSOAL\r\n/);
  const w = gerarFichaSubsidios({ pacote, processo: {}, analise: { triagem: { decisao: { produto: 'pessoal', teses: [{ tese: 'fraude.whats', papel: 'principal' }] } } } });
  assert.match(w, /ASSUNTO\/MODELO: FRAUDE WHATS - EMP PESSOAL\r\n/);
  assert.match(t, /CONTRATO: 040970037412\r\n/);
  assert.match(t, /PRELIMINARES: ADV CAPTADOR \(FULANO DE TAL - TIRAR RELATÓRIO\) - RETIFICAÇÃO PARA CONSTAR CFI - CONEXÃO 1043004-76\.2026\.8\.11\.0002, 1042216-62\.2026\.8\.11\.0002 - ABUSO DO DIREITO DE DEMANDAR\r\n/);
  assert.match(t, /MÉRITO: REPETIÇÃO DO INDÉBITO\r\n/);
  // revisional sem o arquivo de score entre os documentos: a equipe pede o score
  assert.match(t, /DOCUMENTOS FALTANTES\/SOLICITADOS: SCORE\r\n/);
  const b = { ...a, ficha: { contratoIdentificado: { numero: '0000063720020702' } }, triagem: { decisao: { ...a.triagem.decisao, preliminares: [{ preliminar: 'retificacao_polo_passivo' }], poloEmpresasIndicadas: ['banco', 'cfi'] } } };
  const t2 = gerarFichaSubsidios({ pacote, processo: {}, analise: b, audiencia: { data: new Date('2026-12-09T11:30:00Z') } });
  assert.match(t2, /CONTRATO: 063720020702\r\n/);
  assert.match(t2, /PRELIMINARES: EXCLUSÃO DO BANCO\r\n/);
  assert.match(t2, /FATAL: AUD\. JUIZADO /);
});

test('ficha de subsídios: exibição com o nome de modelo da equipe', () => {
  const ficha = (tese) => gerarFichaSubsidios({ pacote, processo: {}, analise: { triagem: { decisao: { teses: [{ tese, papel: 'principal' }] } } } });
  assert.match(ficha('exibicao.pessoal'), /ASSUNTO\/MODELO: EXIBIÇÃO COM INDICAÇÃO DE CONTRATO\r\n/);
  assert.match(ficha('exibicao.generica'), /ASSUNTO\/MODELO: EXIBIÇÃO PEDIDO GENÉRICO\r\n/);
});

test('ficha de subsídios: encargo avulso (R$ 33,39) só aparece quando a defesa é de desconto (feedback 07/12)', () => {
  const ficha = { fatos: { valoresDescontados: [{ valor: 33.39 }] }, contratos: [{ numero: '516120102444' }], contratosDoCliente: ['516120102444'] };
  const linha = (teses) => gerarFichaSubsidios({ pacote, processo: { novaPasta: '1' }, analise: { ficha, triagem: { decisao: { teses } } } })
    .split('\r\n').find((l) => l.startsWith('CONTRATO'));
  assert.equal(linha([{ tese: 'revisional.pessoal', papel: 'principal' }]), 'CONTRATO: 516120102444');
  assert.equal(linha([{ tese: 'desconto.padrao', papel: 'principal' }]), 'CONTRATO: 516120102444 - DESCONTOS DE R$ 33,39');
});

test('ficha de subsídios: revisional sem o score do cliente entre os documentos pede SCORE (retorno 07/12, pasta 486886)', () => {
  const docs = (nomes) => gerarFichaSubsidios({ pacote, processo: { novaPasta: '1' }, analise: { ficha: {}, ingestao: { documentos: nomes.map((nome) => ({ nome })) }, triagem: { decisao: { teses: [{ tese: 'revisional.pessoal', papel: 'principal' }] } } } })
    .split('\r\n').find((l) => l.startsWith('DOCUMENTOS'));
  assert.equal(docs(['inicial.pdf']), 'DOCUMENTOS FALTANTES/SOLICITADOS: SCORE');
  assert.equal(docs(['inicial.pdf', '07.55723195204score.pdf']), 'DOCUMENTOS FALTANTES/SOLICITADOS: -');
});
