// Etapa 3 — extração da Ficha da Inicial (cada campo com página e trecho).
import { chamarEstruturado } from '../lib/llm.mjs';
import { schemaFicha } from '../lib/schemas.mjs';
import { textoComMarcadores } from '../lib/docs.mjs';
import { E, U, paginasDoSegmento } from '../lib/contexto.mjs';
import C from '../../shared/canal-contratacao.js';

// anexos que ajudam a preencher a ficha (até 3 páginas de cada)
const ANEXOS_UTEIS = ['procuracao', 'documento_identidade', 'comprovante_residencia', 'declaracao_residencia_terceiro', 'extrato_inss', 'extrato_bancario', 'contrato', 'relatorio_scr', 'extrato_spc_serasa', 'print_serasa_limpa_nome', 'decisao_judicial',
  // a notificação extrajudicial e o B.O. costumam trazer a data/nº do contrato que a inicial omite
  'reclamacao_administrativa', 'boletim_ocorrencia'];

export async function executar(ctx) {
  const { db, processo, analise } = ctx;
  await ctx.estado(E.ESTADOS.EXTRACAO);
  const segs = analise?.ingestao?.segmentos || [];
  const inicial = segs.filter((s) => s.tipo === 'peticao_inicial');
  if (!inicial.length) throw new Error('Ingestão sem petição inicial.');

  // documentos que o cliente mandou (subsídios) e foram anexados à pasta: não são prova do autor.
  // Reconhecidos pelo tipo da peça (pacote.tiposPeca.doCliente) ou pelo nome do arquivo (pacote.documentosDoCliente).
  // Só servem para achar o número do contrato que a inicial descreve (contratoIdentificado).
  const nomeDoc = new Map((analise?.ingestao?.documentos || []).map((d) => [String(d.docId), d.nome || '']));
  const reCliente = ctx.pacote.documentosDoCliente ? new RegExp(ctx.pacote.documentosDoCliente, 'i') : null;
  const tiposDoCliente = ctx.pacote.tiposPeca?.doCliente || [];
  const doCliente = (s) => tiposDoCliente.includes(s.tipo) || !!(reCliente && reCliente.test(nomeDoc.get(String(s.docId)) || ''));

  const partes = [];
  for (const s of inicial) partes.push({ docId: s.docId, titulo: 'PETIÇÃO INICIAL', paginas: await paginasDoSegmento(db, s) });
  // dos documentos do cliente, a 1ª página de cada um (número, data, valor, parcelas). Qualquer tipo: o resumo de
  // operações vem classificado como demonstrativo ou RET, e o nome do arquivo já traz o número do contrato.
  // Vêm logo depois da inicial: no fim, o limite de texto os cortava quando havia muitos extratos.
  const vistos = new Set();
  for (const s of segs.filter((x) => doCliente(x))) {
    if (vistos.has(String(s.docId)) || vistos.size >= 20) continue;
    vistos.add(String(s.docId));
    const pags = await paginasDoSegmento(db, { ...s, paginaFinal: s.paginaInicial });
    partes.push({ docId: s.docId, titulo: `DOCUMENTO DO CLIENTE (só para contratoIdentificado): ${nomeDoc.get(String(s.docId)) || s.tipo}`, paginas: pags.map((p) => ({ ...p, texto: p.texto.slice(0, 1500) })) });
  }
  for (const s of segs.filter((x) => ANEXOS_UTEIS.includes(x.tipo) && !doCliente(x))) {
    const pags = await paginasDoSegmento(db, { ...s, paginaFinal: Math.min(s.paginaFinal, s.paginaInicial + 2) });
    partes.push({ docId: s.docId, titulo: `ANEXO: ${s.tipo}`, paginas: pags.map((p) => ({ ...p, texto: p.texto.slice(0, 5000) })) });
  }
  const texto = textoComMarcadores(partes, 160000);

  const { dados: ficha, modelo } = await chamarEstruturado({
    sistema: `${ctx.pacote.prompts?.extracao || ''}\nEmpresas do cliente: ${(ctx.pacote.empresas || []).map((e) => `${e.nome} (CNPJ ${e.cnpj})`).join('; ')}.\nUse as marcas [[doc:ID]] e [[p.N]] para indicar doc e página de cada evidência.`,
    usuario: `Processo nº ${processo.numeroProcessoFull || processo.numeroProcesso}.\nCPF cadastrado no sistema para a parte contrária: ${processo.extraFields?.documentoOutraParte || 'não informado'}.\n\n${texto}`,
    nome: 'registrar_ficha', descricao: 'Registra a Ficha da Inicial', schema: schemaFicha(ctx.pacote), registrarUso: ctx.registrarUso,
  });

  // contratos dos documentos do cliente (o nº vem no nome dos arquivos: "508020340716_NOME_Resumo_Operacoes...",
  // "_DCTO_ContratoAnexo_508020340716_..."). Se a leitura não casou o contrato e o cliente só tem um, é ele: os números
  // que a inicial cita sem casar costumam ser de outros bancos. Com vários, o pedido de telas lista todos.
  const numeros = new Set();
  for (const nome of nomeDoc.values()) {
    if (!reCliente?.test(nome)) continue;
    for (const m of nome.matchAll(/(?<!\d)(\d{10,12})(?!\d)/g)) numeros.add(m[1]);
  }
  ficha.contratosDoCliente = [...numeros];
  if (!ficha.contratoIdentificado?.numero && numeros.size === 1) ficha.contratoIdentificado = { numero: [...numeros][0], criterio: 'único contrato nos documentos do cliente', doc: null, pagina: null };

  // canal de contratação de cada contrato (trilha, rodapé do contrato): a triagem já indica a modalidade da fraude
  const cfgCanal = ctx.pacote.canalContratacao;
  if (cfgCanal) {
    const porDoc = new Map();
    for (const s of segs.filter((x) => doCliente(x))) {
      if (!porDoc.has(String(s.docId)) && porDoc.size >= 40) continue;
      const pags = await paginasDoSegmento(db, { ...s, paginaFinal: Math.min(s.paginaFinal, s.paginaInicial + 2) });
      porDoc.set(String(s.docId), `${porDoc.get(String(s.docId)) || ''} ${pags.map((p) => p.texto).join(' ')}`);
    }
    ficha.canaisContratos = C.canaisDosContratos([...porDoc].map(([id, texto]) => ({ nome: nomeDoc.get(id) || '', texto })), cfgCanal, ctx.pacote.empresas);
    ficha.modalidadeFraude = C.modalidadeFraude(ficha.canaisContratos, ficha.contratoIdentificado?.numero?.valor ?? ficha.contratoIdentificado?.numero, cfgCanal);
  }

  // CPF: confere com o cadastro e valida dígitos
  const cpfFicha = U.soDigitos(ficha?.autor?.cpf?.valor);
  const cpfCadastro = U.cpfDoTexto(processo.extraFields?.documentoOutraParte);
  const alertas = [];
  if (inicial.every((s) => /^assumido/.test(s.descricao || ''))) alertas.push({ nivel: 'vermelho', texto: 'A petição inicial não foi identificada entre os documentos: a leitura usou o maior documento. Confira se a inicial está anexada e reprocesse.' });
  if (cpfFicha && !U.cpfValido(cpfFicha)) alertas.push({ nivel: 'vermelho', texto: `CPF da inicial (${U.formatarCpf(cpfFicha)}) tem dígito verificador inválido.` });
  if (cpfFicha && cpfCadastro && cpfFicha !== cpfCadastro) alertas.push({ nivel: 'vermelho', texto: `CPF da inicial (${U.formatarCpf(cpfFicha)}) difere do cadastro do processo (${U.formatarCpf(cpfCadastro)}).` });
  const cpf = cpfFicha || cpfCadastro || null;

  // impugnação da cláusula de alienação fiduciária do celular (V.2 dos contratos digitais): a equipe responde com
  // parágrafo próprio no mérito (retorno 08/12/2026, pasta 487467)
  const af = partes.filter((p) => p.titulo === 'PETIÇÃO INICIAL').flatMap((p) => p.paginas.map((x) => ({ ...x, docId: p.docId })))
    .find((x) => /aliena[cç][aã]o\s+fiduci[aá]ria/i.test(x.texto));
  if (af) {
    const i = af.texto.search(/aliena[cç][aã]o\s+fiduci[aá]ria/i);
    ficha.fatos = { ...(ficha.fatos || {}), impugnaAlienacaoFiduciaria: { valor: true, pagina: af.pagina, doc: String(af.docId), trecho: af.texto.slice(Math.max(0, i - 120), i + 120) } };
  }

  // a inicial invoca a Resolução CMN 4.790/2020 (OCR varia: "nº 4.790/2020", "4790/20")
  const r4790 = partes.filter((p) => p.titulo === 'PETIÇÃO INICIAL').flatMap((p) => p.paginas.map((x) => ({ ...x, docId: p.docId })))
    .find((x) => /resolu[cç][aã]o[^.\n]{0,40}?\b4\.?\s?790\b/i.test(x.texto));
  if (r4790) ficha.fatos = { ...(ficha.fatos || {}), invocaResolucao4790: { valor: true, pagina: r4790.pagina, doc: String(r4790.docId) } };

  const textoInicial = partes.filter((p) => p.titulo === 'PETIÇÃO INICIAL').flatMap((p) => p.paginas.map((x) => x.texto)).join('\n');
  await ctx.salvar({
    ficha,
    cpfHash: cpf ? U.hashCurto(cpf) : null,
    oabsAdversas: (ficha.advogados || []).filter((a) => a.oab).map((a) => `${U.oabNumero(a.oab)}/${String(a.uf || '').toUpperCase()}`),
    assinaturaInicial: U.assinaturaTexto(textoInicial),
    extracao: { modelo, em: new Date(), alertas, versaoManual: ctx.pacote.versao },
  });
  await E.enfileirar(db, { codigoEscritorio: processo.codigoEscritorio, idProcesso: processo._id, etapa: 'diligencias', prioridade: Math.min(3, ctx.job?.prioridade ?? 3) });
  return { cpf: !!cpf, advogados: (ficha.advogados || []).length };
}
