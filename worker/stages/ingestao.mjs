// Etapa 2 — ingestão: texto por página (OCR quando precisa) e classificação das peças.
import { chamarEstruturado } from '../lib/llm.mjs';
import { schemaClassificacao } from '../lib/schemas.mjs';
import { semCarimbo, emParalelo } from '../lib/docs.mjs';
import { E, textoDoDocumento, documentosDoProcesso } from '../lib/contexto.mjs';

const PAGINAS_POR_CHAMADA = 120;

export async function classificarDocumentos(ctx, textos) {
  // pasta com dezenas de documentos (subsídios, trilhas) levava minutos com uma chamada por vez
  const porDoc = await emParalelo(textos, 4, async (t) => {
    const segmentos = [];
    if (!t.paginas.length) return segmentos;
    for (let i = 0; i < t.paginas.length; i += PAGINAS_POR_CHAMADA) {
      const lote = t.paginas.slice(i, i + PAGINAS_POR_CHAMADA);
      const listagem = lote.map((p) => `p.${p.pagina}: ${semCarimbo(p.texto).slice(0, 260).replace(/\s+/g, ' ')}`).join('\n');
      const { dados } = await chamarEstruturado({
        sistema: ctx.pacote.prompts?.classificacao || 'Classifique as páginas do documento em peças.',
        usuario: `Documento docId=${t.docId} ("${t.nome}"), páginas ${lote[0].pagina} a ${lote.at(-1).pagina}.\nCada linha traz o início do texto da página. Agrupe páginas consecutivas da mesma peça e diga o tipo.\nToda página deve pertencer a um segmento.\n\n${listagem}`,
        nome: 'registrar_segmentos', descricao: 'Registra os segmentos (peças) do documento', schema: schemaClassificacao(ctx.pacote),
        registrarUso: ctx.registrarUso,
      });
      for (const s of dados.segmentos) {
        const ini = Math.max(lote[0].pagina, s.paginaInicial);
        const fim = Math.min(lote.at(-1).pagina, s.paginaFinal);
        if (fim >= ini) segmentos.push({ docId: t.docId, paginaInicial: ini, paginaFinal: fim, tipo: s.tipo, descricao: s.descricao || null });
      }
    }
    return segmentos;
  });
  return porDoc.flat();
}

export async function executar(ctx) {
  const { db, processo, config } = ctx;
  await ctx.estado(E.ESTADOS.INGESTAO);
  const sel = await db.collection('analiseInicial').findOne({ idProcesso: processo._id }, { projection: { documentosSelecionados: 1 } });
  const docs = await documentosDoProcesso(db, processo._id, { ids: sel?.documentosSelecionados });
  if (!docs.length) throw new Error('Processo sem documentos anexados (suba a inicial com documentos).');

  const textos = await emParalelo(docs, 3, async (d) => ({
    ...(await textoDoDocumento(db, d, { maxPaginas: config.limites?.paginasPorDocumento || 400 })),
    nome: d.originalName,
  }));
  const metas = textos.map((t) => ({ docId: t.docId, nome: t.nome, hash: t.hash, paginas: t.paginas.length, ocrPaginas: t.paginas.filter((p) => p.ocr).length, meta: t.meta }));
  const segmentos = await classificarDocumentos(ctx, textos);
  if (!segmentos.some((s) => s.tipo === 'peticao_inicial')) {
    // sem inicial identificada: usa o maior documento como inicial (um print de 1 página não é a inicial) e avisa.
    // Só documento sem peça reconhecida (tudo "outro"): log de WhatsApp, contrato ou SCR não viram "inicial".
    const reconhecido = new Set(segmentos.filter((s) => s.tipo !== 'outro').map((s) => s.docId));
    const t = textos.filter((x) => x.paginas.length && !reconhecido.has(x.docId)).sort((a, b) => b.paginas.length - a.paginas.length)[0];
    if (!t || t.paginas.length < 3) {
      // cópia do eproc baixada sem os documentos: só capa e "PÁGINA DE SEPARAÇÃO" de cada evento (pasta 487071)
      const soSeparacao = textos.filter((x) => x.paginas.filter((p) => /P[ÁA]GINA DE SEPARA[ÇC][ÃA]O/i.test(p.texto)).length >= 3);
      const dica = soSeparacao.length
        ? ` O arquivo ${soSeparacao.map((x) => `"${x.nome}" (${x.paginas.length} p.)`).join(', ')} traz só a capa e as páginas de separação dos eventos, sem a petição do Evento 1: baixe no tribunal a cópia com os documentos de cada evento.`
        : '';
      throw Object.assign(new Error(`Petição inicial não encontrada entre os documentos do processo: anexe a inicial (ou os autos) e reprocesse.${dica}`), { definitivo: true });
    }
    segmentos.unshift({ docId: t.docId, paginaInicial: 1, paginaFinal: Math.min(t.paginas.length, 60), tipo: 'peticao_inicial', descricao: 'assumido (não identificado)' });
  }
  await ctx.salvar({ ingestao: { documentos: metas, segmentos, em: new Date() } });
  await E.enfileirar(db, { codigoEscritorio: processo.codigoEscritorio, idProcesso: processo._id, etapa: 'extracao', prioridade: Math.min(3, ctx.job?.prioridade ?? 3) });
  return { documentos: metas.length, segmentos: segmentos.length };
}
