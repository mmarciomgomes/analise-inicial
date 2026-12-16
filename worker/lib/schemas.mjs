// worker/lib/schemas.mjs — formatos de saída da LLM (JSON Schema, validados com Ajv).
// Todo campo factual vem como {valor, pagina, trecho}: a tela mostra a origem e o advogado confere.

const ev = (tipoValor = {}) => ({
  type: ['object', 'null'],
  properties: {
    valor: tipoValor.type ? tipoValor : { type: ['string', 'number', 'boolean', 'null'] },
    pagina: { type: ['integer', 'null'], description: 'Página do PDF (marcador [[p.N]])' },
    doc: { type: ['string', 'null'], description: 'id do documento (marcador [[doc:ID]])' },
    trecho: { type: ['string', 'null'], description: 'Trecho literal curto (até 200 caracteres) que comprova o valor' },
  },
  required: ['valor'],
});
const evStr = () => ev({ type: ['string', 'null'] });
const evBool = () => ev({ type: ['boolean', 'null'] });
const evNum = () => ev({ type: ['number', 'null'] });

// peças comuns a qualquer cliente; as próprias de um cliente (telas do sistema dele, RET...) vêm do pacote (tiposPeca.extras)
export const TIPOS_PECA_BASE = [
  'peticao_inicial', 'procuracao', 'documento_identidade', 'comprovante_residencia', 'declaracao_hipossuficiencia',
  'declaracao_residencia_terceiro', 'extrato_bancario', 'extrato_inss', 'contrato', 'relatorio_scr', 'extrato_spc_serasa',
  'print_serasa_limpa_nome', 'fatura_cartao', 'boletim_ocorrencia', 'reclamacao_administrativa', 'decisao_judicial',
  'trilha_contratacao', 'demonstrativo_credito', 'demonstrativo_debito', 'audio_transcricao', 'outro',
];
export const tiposPeca = (pacote) => Array.from(new Set([...TIPOS_PECA_BASE.slice(0, -1), ...(pacote?.tiposPeca?.extras || []), 'outro']));

export function schemaClassificacao(pacote) {
  return {
    type: 'object',
    properties: {
      segmentos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            docId: { type: 'string' },
            paginaInicial: { type: 'integer', minimum: 1 },
            paginaFinal: { type: 'integer', minimum: 1 },
            tipo: { type: 'string', enum: tiposPeca(pacote) },
            descricao: { type: 'string' },
          },
          required: ['docId', 'paginaInicial', 'paginaFinal', 'tipo'],
        },
      },
    },
    required: ['segmentos'],
  };
}

export function schemaFicha(pacote) {
  return {
    type: 'object',
    properties: {
      autor: {
        type: 'object',
        properties: {
          nome: evStr(), cpf: evStr(), dataNascimento: evStr(), profissao: evStr(),
          menorOuIncapaz: evBool(),
          representante: { type: ['object', 'null'], properties: { nome: evStr(), cpf: evStr(), vinculo: evStr() } },
          enderecoDeclarado: evStr(), cepDeclarado: evStr(), cidadeUf: evStr(),
          beneficioInss: { type: ['object', 'null'], properties: { numero: evStr(), especie: evStr() } },
          // o banco do grupo do cliente só paga o benefício/mantém a conta (ex.: "mero pagador"); quais empresas, o pacote diz
          recebeBeneficioPorEmpresaDoCliente: ev({ type: ['boolean', 'null'], description: `true se a inicial diz que o benefício é pago ou creditado por empresa do cliente (${(pacote?.empresas || []).map((e) => e.nome).join(', ') || 'empresas do cliente'})` }),
        },
        required: ['nome', 'cpf'],
      },
      advogados: {
        type: 'array',
        items: { type: 'object', properties: { nome: { type: 'string' }, oab: { type: ['string', 'null'], description: 'Só o número da inscrição principal (a UF dela vai em uf); suplementares de outras UFs ficam de fora' }, uf: { type: ['string', 'null'] }, email: { type: ['string', 'null'] }, pagina: { type: ['integer', 'null'] } }, required: ['nome'] },
      },
      poloPassivo: {
        type: 'array',
        items: { type: 'object', properties: { nome: { type: 'string' }, cnpj: { type: ['string', 'null'] }, pagina: { type: ['integer', 'null'] } }, required: ['nome'] },
      },
      contratos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            numero: { type: ['string', 'null'] },
            produto: { type: ['string', 'null'], enum: ['pessoal', 'consignado', 'cartao', 'conta', 'inss', 'cheque_especial', 'outro', null] },
            dataContratacao: { type: ['string', 'null'], description: 'aaaa-mm-dd; se a inicial só diz mês/ano, aaaa-mm' },
            valor: { type: ['number', 'null'] },
            qtdParcelas: { type: ['integer', 'null'] },
            valorParcela: { type: ['number', 'null'] },
            canalAlegado: { type: ['string', 'null'] },
            pagina: { type: ['integer', 'null'] }, doc: { type: ['string', 'null'] }, trecho: { type: ['string', 'null'] },
          },
        },
      },
      // o contrato discutido: o número citado na inicial ou, sem ele, o contrato dos documentos do cliente que casa com o narrado
      contratoIdentificado: {
        type: ['object', 'null'],
        properties: {
          numero: { type: 'string' },
          criterio: { type: 'string', description: 'Ex.: "citado na inicial (p. 3)" ou "data out/2025, R$ 600,00 e 12x R$ 159,00 casam com o contrato do cliente"' },
          doc: { type: ['string', 'null'] }, pagina: { type: ['integer', 'null'] },
        },
        required: ['numero', 'criterio'],
      },
      fatos: {
        type: 'object',
        properties: {
          reconheceContratacao: ev({ type: ['string', 'null'], enum: ['sim', 'nao', 'parcial', 'nao_informado', null] }),
          valoresDescontados: { type: 'array', description: 'Valores debitados citados na inicial. Quando um lançamento é a soma de componentes (ex.: "R$ 192,39 (R$ 159,00 + R$ 33,39)"), registre o total E cada componente, em especial encargos avulsos como 33,39, 31,29 e 40,55.', items: { type: 'object', properties: { valor: { type: 'number' }, pagina: { type: ['integer', 'null'] } }, required: ['valor'] } },
          ondeOcorreDesconto: ev({ type: ['string', 'null'], enum: ['beneficio', 'conta', 'folha', 'cartao', 'boleto', 'nao_informado', null] }),
          dataScr: evStr(),
          // do relatório SCR/Registrato anexado: é o que permite achar o contrato quando a inicial não cita o número
          valorScr: ev({ type: ['number', 'null'], description: 'Valor lançado no SCR para a instituição ré (vencido/a vencer), em reais' }),
          modalidadeScr: ev({ type: ['string', 'null'], description: 'Modalidade da operação no SCR (ex.: crédito pessoal sem consignação)' }),
          negativacaoAlegada: ev({ type: ['string', 'null'], enum: ['limpa_nome', 'scr', 'orgaos_protecao', 'nao', null] }),
          alegaQuitacao: evBool(),
          resumo: { type: ['string', 'null'], description: '3 a 5 linhas com o núcleo dos fatos narrados' },
        },
      },
      pedidos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            tipo: {
              type: 'string',
              enum: ['declaratoria_inexistencia', 'repeticao_indebito', 'repeticao_em_dobro', 'dano_moral', 'revisao_juros', 'exibicao_documentos', 'cancelamento_debito_automatico', 'cancelamento_contrato', 'repactuacao', 'exclusao_negativacao', 'tutela_urgencia', 'acessorio', 'outro'],
              description: 'exibicao_documentos inclui produção antecipada de prova documental e qualquer pedido para a ré apresentar/juntar contratos, extratos ou registros. acessorio = gratuidade, custas/honorários, inversão do ônus da prova, citação, audiência (ou sua dispensa), produção de provas, julgamento antecipado, juros e correção, juízo 100% digital e afins. exclusao_negativacao só quando a inicial narra uma negativação já feita; pedido preventivo de não negativar é tutela_urgencia. cancelamento_debito_automatico só quando a parte revoga ou pede o cancelamento da AUTORIZAÇÃO de débito em conta (ex.: Resolução CMN 4.790) ou a troca do débito por boleto/PIX; pedir a cessação ou abstenção dos descontos que impugna não é esse pedido (é consequência da declaratória ou tutela_urgencia). outro = pedido de mérito fora da lista.',
            },
            valor: { type: ['number', 'null'] },
            descricao: { type: ['string', 'null'] },
            pagina: { type: ['integer', 'null'] },
          },
          required: ['tipo'],
        },
      },
      processo: {
        type: 'object',
        properties: {
          juizo: evStr(), uf: evStr(), justica: ev({ type: ['string', 'null'], enum: ['estadual', 'federal', null] }),
          valorCausa: evNum(), pedeTutela: evBool(), pedeGratuidade: evBool(), caixaNoPolo: evBool(), dataAjuizamento: evStr(),
        },
      },
      comprovanteResidencia: {
        type: ['object', 'null'],
        properties: {
          titular: evStr(), endereco: evStr(), cep: evStr(), cidadeUf: evStr(), emissor: evStr(), dataEmissao: evStr(),
          mesReferencia: evStr(), codigoClienteOuInstalacao: evStr(),
        },
      },
      observacoes: { type: 'array', items: { type: 'string' } },
    },
    required: ['autor', 'advogados', 'poloPassivo', 'contratos', 'contratoIdentificado', 'fatos', 'pedidos', 'processo'],
  };
}

export const schemaComparacao = {
  type: 'object',
  properties: {
    comparacoes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          numero: { type: 'string' },
          mesmasPartes: { type: 'boolean' },
          mesmaEmpresa: { type: 'boolean' },
          mesmoPedido: { type: ['boolean', 'null'] },
          mesmaCausaDePedir: { type: ['boolean', 'null'] },
          faseConhecimento: { type: ['boolean', 'null'] },
          justificativa: { type: 'string' },
        },
        required: ['numero', 'mesmasPartes', 'mesmaEmpresa', 'mesmoPedido', 'mesmaCausaDePedir', 'justificativa'],
      },
    },
  },
  required: ['comparacoes'],
};

export function schemaTriagem(idsTeses, produtos) {
  return {
    type: 'object',
    properties: {
      produto: { type: 'string', enum: [...produtos, 'nao_identificado'] },
      nucleo: { type: 'string', description: 'Núcleo da controvérsia em 1 frase' },
      respostas: {
        type: 'object',
        properties: {
          reconheceContratacao: { type: 'string', enum: ['sim', 'nao', 'parcial', 'nao_informado'] },
          discute: { type: 'string', enum: ['existencia_do_contrato', 'condicoes_do_contrato', 'clausulas_juros_encargos', 'cobranca_desconto', 'interromper_debito', 'negativacao', 'exibicao', 'repactuacao', 'outro'] },
          trechos: { type: 'array', items: { type: 'object', properties: { pagina: { type: ['integer', 'null'] }, trecho: { type: 'string' } }, required: ['trecho'] } },
        },
        required: ['reconheceContratacao', 'discute'],
      },
      teses: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: {
            tese: { type: 'string', enum: idsTeses },
            papel: { type: 'string', enum: ['principal', 'subsidiaria'] },
            confianca: { type: 'number', minimum: 0, maximum: 1 },
            motivo: { type: 'string' },
            pagina: { type: ['integer', 'null'] },
            trecho: { type: ['string', 'null'] },
          },
          required: ['tese', 'papel', 'confianca', 'motivo'],
        },
      },
      decisaoJudicialNaInicial: { type: ['object', 'null'], properties: { determinouExibicao: { type: 'boolean' }, sancao: { type: 'boolean' }, descricao: { type: 'string' } } },
      precisaHumano: { type: 'boolean', description: 'true se o caso foge do manual ou há dúvida relevante' },
      observacoes: { type: 'array', items: { type: 'string' } },
    },
    required: ['produto', 'nucleo', 'respostas', 'teses', 'precisaHumano'],
  };
}

export function schemaChecklist(pacote) {
  return {
    type: 'object',
    properties: {
      documentos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            docId: { type: 'string' },
            tipo: { type: 'string', enum: tiposPeca(pacote) },
            atendeItens: { type: 'array', items: { type: 'string' }, description: 'Itens da lista pedida que este documento atende (texto exato do item)' },
            observacao: { type: ['string', 'null'] },
          },
          required: ['docId', 'tipo', 'atendeItens'],
        },
      },
    },
    required: ['documentos'],
  };
}

// "sag" é a chave interna das telas do sistema de contratos do cliente (o nome que aparece vem do pacote: rotulos.sistemaContratos)
export function schemaLeituraSubsidios(pacote) {
  const sistema = pacote?.rotulos?.sistemaContratos || 'sistema do cliente';
  const canais = pacote?.canaisContratacao || [];
  return {
    type: 'object',
    properties: {
      sag: {
        type: 'object',
        properties: {
          consultado: { type: 'boolean', description: `false se não veio tela do ${sistema}` },
          encontrado: { type: ['boolean', 'null'], description: `false se o ${sistema} não mostra nenhum contrato no CPF` },
          contratos: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                numero: { type: ['string', 'null'] }, produto: { type: ['string', 'null'] },
                dataCelebracao: { type: ['string', 'null'], description: 'aaaa-mm-dd' },
                ultimoPagamento: { type: ['string', 'null'], description: 'aaaa-mm-dd' },
                status: { type: ['string', 'null'], enum: ['liquidado', 'aberto', null] },
                valor: { type: ['number', 'null'] }, parcelas: { type: ['integer', 'null'] }, valorParcela: { type: ['number', 'null'] },
                houveAtraso: { type: ['boolean', 'null'] },
                doc: { type: ['string', 'null'] }, pagina: { type: ['integer', 'null'] }, trecho: { type: ['string', 'null'] },
              },
            },
          },
        },
        required: ['consultado', 'contratos'],
      },
      contrato: {
        type: ['object', 'null'],
        properties: {
          numero: evStr(), empresaContratante: evStr(), contratante: evStr(), contratadoPeloRepresentante: evBool(),
          assinatura: ev({ type: ['string', 'null'], enum: ['fisica', 'digital', 'a_rogo', 'ausente', null] }),
          digital: evBool(), testemunhas: { type: 'array', items: { type: 'string' } },
          taxaMensal: evNum(), cetAnual: evNum(),
        },
      },
      trilha: {
        type: ['object', 'null'],
        properties: {
          canal: canais.length ? ev({ type: ['string', 'null'], enum: [...canais, null] }) : evStr(),
          dataHora: evStr(), ip: evStr(), geolocalizacao: evStr(), selfie: evBool(), confirmacao: evBool(), observacao: { type: ['string', 'null'] },
        },
      },
      gravacao: { type: ['object', 'null'], properties: { houveConfirmacao: evBool(), quemConfirmou: evStr(), resumo: { type: ['string', 'null'] } } },
      negativacao: { type: ['object', 'null'], properties: { spc: evBool(), serasa: evBool(), contratoOrigem: evStr(), data: evStr() } },
      conta: { type: ['object', 'null'], properties: { natureza: evStr(), indicadaPeloAutor: evBool(), usoChequeEspecial: evBool() } },
      pendencias: { type: 'array', items: { type: 'string' } },
    },
    required: ['sag'],
  };
}

export const schemaParecer = {
  type: 'object',
  properties: {
    resumo: { type: 'string', description: '1 parágrafo: conclusão objetiva (tese principal, subsidiárias, documentos)' },
    preliminares: { type: 'array', items: { type: 'object', properties: { preliminar: { type: 'string' }, fundamento: { type: 'string' } }, required: ['preliminar', 'fundamento'] } },
    teses: { type: 'array', items: { type: 'object', properties: { tese: { type: 'string' }, papel: { type: 'string' }, fundamento: { type: 'string' }, provas: { type: 'array', items: { type: 'string' } } }, required: ['tese', 'fundamento'] } },
    documentos: { type: 'object', properties: { juntar: { type: 'array', items: { type: 'string' } }, naoJuntar: { type: 'array', items: { type: 'string' } } } },
    riscos: { type: 'array', items: { type: 'string' } },
    pendencias: { type: 'array', items: { type: 'string' } },
    recomendacaoAcordo: { type: ['string', 'null'] },
  },
  required: ['resumo', 'teses', 'riscos', 'pendencias'],
};

export const schemaFatos = {
  type: 'object',
  properties: { sinteseFatos: { type: 'string' } },
  required: ['sinteseFatos'],
};

export const schemaDecisaoJudicial = {
  type: 'object',
  properties: {
    determinouExibicao: { type: 'boolean' },
    sancao: { type: 'boolean', description: 'multa, busca e apreensão, "sob as penas da lei" ou art. 400 do CPC' },
    tutelaDeferida: { type: ['boolean', 'null'] },
    descricao: { type: 'string' },
  },
  required: ['determinouExibicao', 'sancao', 'descricao'],
};
