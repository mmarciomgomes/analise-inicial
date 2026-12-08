// shared/canal-contratacao.js — canal de contratação de cada contrato pelos documentos do cliente (trilha, contrato),
// para indicar a modalidade da fraude já na triagem. Os padrões são do cliente: pacote.canalContratacao.
'use strict';

const sem = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ');
const re = (s) => (s ? new RegExp(s) : null);

/**
 * docs: [{ nome, texto }] dos documentos do cliente (o nº do contrato vem no nome do arquivo).
 * empresas: pacote.empresas ({ id, cnpj }), para saber de qual empresa do grupo é o contrato.
 * => { [numero]: { canal, data, automatico, contratoLido, rodape, empresa } }
 *   canal: valor do pacote (whats, app, web, toscana...) pela trilha ou pelo rodapé do contrato
 *   automatico: rodapé sem canal ("Proposta emitida via )"), contrato gerado sem proposta (refin)
 *   contratoLido/rodape: o contrato foi lido e tem (ou não) o rodapé de proposta digital
 *   empresa: id da única empresa do grupo cujo CNPJ aparece no contrato
 */
function canaisDosContratos(docs, cfg, empresas) {
  if (!cfg) return {};
  const valores = cfg.valores || {};
  const sinais = (cfg.sinais || []).map(re);
  const noNome = re(cfg.noNomeArquivo);
  const rodape = re(cfg.rodape);
  const ehContrato = re(cfg.documentoContrato);
  const res = {};
  for (const d of docs || []) {
    const num = (String(d.nome || '').match(/(?<!\d)(\d{10,12})(?!\d)/) || [])[1];
    if (!num) continue;
    const o = (res[num] ||= {});
    const nome = sem(d.nome);
    const s = sem(d.texto);
    const pegar = (v) => { if (v && valores[v] && !o.canal) o.canal = valores[v]; };
    if (noNome) pegar((nome.match(noNome) || [])[1]);
    for (const r of sinais) pegar((s.match(r) || [])[1]);
    const p = rodape && s.match(rodape);
    if (p) {
      o.data ||= `${p[3]}-${p[2]}-${p[1]}`;
      if (!p[4]) o.automatico = true; else pegar(p[4]);
    }
    if (ehContrato?.test(nome) && s.length > 200) {
      o.contratoLido = true;
      if (p || (cfg.marcaRodape && s.includes(cfg.marcaRodape))) o.rodape = true;
      const digitos = s.replace(/\D/g, '');
      const doGrupo = (empresas || []).filter((e) => e.cnpj && digitos.includes(String(e.cnpj).replace(/\D/g, '')));
      if (doGrupo.length === 1) o.empresa = doGrupo[0].id;
    }
  }
  return res;
}

/**
 * Modalidade da fraude do contrato discutido. Vários contratos sem saber qual é o discutido: null
 * (o que tem canal costuma ser o original de uma cadeia de refin).
 * => { tese, canal, contrato, criterio } | null
 */
function modalidadeFraude(canais, alvo, cfg) {
  if (!cfg) return null;
  const nums = Object.keys(canais || {});
  const alvoDig = String(alvo || '').replace(/\D/g, '');
  const k = canais[alvoDig] ? alvoDig : nums.length === 1 ? nums[0] : null;
  if (!k) return null;
  const o = canais[k];
  let canal = o.canal || null;
  let criterio = canal ? 'canal na trilha/contrato' : null;
  if (!canal && o.automatico) { canal = 'refin'; criterio = 'contrato sem proposta (gerado automaticamente)'; }
  const porPrefixo = Object.entries(cfg.prefixos || {}).find(([p]) => k.startsWith(p));
  if (!canal && porPrefixo) { canal = porPrefixo[1]; criterio = `contrato ${porPrefixo[0]}…`; }
  if (!canal && o.contratoLido && !o.rodape) { canal = 'filial'; criterio = 'contrato sem proposta digital (presencial)'; }
  if (!canal) return null;
  // "toscana" depois da data de corte é contratação com selfie: modelo web (Manual 6.8)
  if (canal === 'toscana' && cfg.toscanaAte && o.data && o.data > cfg.toscanaAte) { canal = 'toscana_apos'; criterio += `, contratado em ${o.data}`; }
  const tese = (cfg.teses || {})[canal];
  return tese ? { tese, canal, contrato: k, data: o.data || null, criterio } : null;
}

module.exports = { canaisDosContratos, modalidadeFraude };
