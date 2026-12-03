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
  assert.equal(l[4], 'PRELIMINARES: INCOMPETÊNCIA DO JUIZADO');
  assert.equal(l[5], 'MÉRITO: DANO MORAL - REPETIÇÃO DO INDÉBITO - TESE ANALFABETO');
  assert.equal(l[6], 'DOCUMENTOS FALTANTES/SOLICITADOS: \r\n- A.F\r\n- Docs. banco');
  assert.match(t, /ANALISADO POR: NATÁLIA\r\n$/);
});

test('ficha de subsídios: sem audiência usa o prazo de contestação; sem pedido usa a triagem', () => {
  const t = gerarFichaSubsidios({ pacote, processo: { novaPasta: '486004' }, analise, prazoContestacao: new Date('2027-01-21T11:00:00Z') });
  assert.match(t, /FATAL: 21\/01\/2027/);
  assert.match(t, /- Análise de fraude/);
});

test('ficha de subsídios: juizado pela capa do tribunal e sem analista quando ninguém aprovou', () => {
  const a = { ...analise, ficha: { ...analise.ficha, processo: { juizo: { valor: 'Vara Cível da Comarca de Piripiri' } } }, diligencias: { capa: { orgaoJulgador: 'JECC Piripiri Sede Cível' } } };
  const t = gerarFichaSubsidios({ pacote, processo: { novaPasta: '482047' }, analise: a, audiencia: { data: new Date('2026-12-09T11:30:00Z') } });
  assert.match(t, /FATAL: AUD\. JUIZADO 9 de dezembro de 2026 às 08:30 h/);
  assert.match(t, /ANALISADO POR: \r\n$/);
});
