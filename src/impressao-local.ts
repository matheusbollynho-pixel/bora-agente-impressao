// Imprime o pedido do Modo Local NA HORA, direto no PC do restaurante, sem
// esperar sincronizar com o Supabase — resolve o problema de a cozinha
// ficar "cega" durante uma queda de internet (antes, o pedido só imprimia
// depois que a conexão voltasse e o motor de impressão online enxergasse
// ele no banco). Reaproveita montarComanda/enviarComanda, que já existiam
// pro fluxo online.
//
// Recorte por setor igual ao online (pedidos_pendentes_impressao): a
// impressora principal recebe o pedido inteiro, cada setor só os itens das
// categorias vinculadas a ele (e nada, se não tiver item dele). A conta vai
// só na principal. Usa o cache de setores (fila.setoresImpressao, atualizado
// com internet); sem cache de alguma impressora, cai no jeito antigo
// (completo em todas) — imprimir demais é melhor que a cozinha não receber.
import { lerConfig, impressoraCompleta, type ConfigImpressora } from "./config"
import {
  buscarPedidoParaReimpressaoLocal,
  calcularTotalComandaLocal,
  itensDaComandaLocal,
  lerFila,
  marcarFalhasImpressaoLocal,
  marcarSetorImpressoLocalmente,
  type ItemPedidoLocal,
  type PedidoLocal,
} from "./fila-local"
import { montarComanda, montarContaMesa, type PedidoParaImprimir } from "./escpos"
import { enviarComanda } from "./polling"
import { registrarLog } from "./logger"

function calcularValorTotalItens(itens: ItemPedidoLocal[]): number {
  const fila = lerFila()
  let total = 0
  for (const item of itens) {
    const itemCache = fila.cardapio.itensCardapio.find((i) => i.id === item.itemCardapioId)
    const precoItem = itemCache?.preco ?? 0
    const precoOpcionais = item.opcionaisSelecionados.reduce(
      (soma, grupo) => soma + grupo.opcoes.reduce((s, o) => s + o.preco, 0),
      0,
    )
    total += (precoItem + precoOpcionais) * item.quantidade
  }
  return total
}

interface DestinoImpressao {
  impressora: ConfigImpressora
  itens: ItemPedidoLocal[]
  setorNome: string | null
  completo: boolean
}

function rotearPedido(impressoras: ConfigImpressora[], itens: ItemPedidoLocal[]): DestinoImpressao[] {
  const fila = lerFila()
  const setores = fila.setoresImpressao ?? {}
  if (impressoras.some((i) => !setores[i.token])) {
    return impressoras.map((impressora) => ({ impressora, itens, setorNome: null, completo: true }))
  }
  const categoriaDoItem = new Map(fila.cardapio.itensCardapio.map((i) => [i.id, i.categoriaId]))
  return impressoras.flatMap((impressora): DestinoImpressao[] => {
    const setor = setores[impressora.token]
    const setorNome = setor.multiplos ? setor.nome : null
    if (setor.padrao && !setor.principalSoSobra) return [{ impressora, itens, setorNome, completo: true }]
    if (setor.padrao) {
      // Só o que não vai pra outra impressora (item sem categoria conhecida
      // também fica aqui — nunca some).
      const deOutras = new Set(setor.categoriasDeOutras ?? [])
      const sobra = itens.filter((item) => !deOutras.has(categoriaDoItem.get(item.itemCardapioId) ?? ""))
      return sobra.length > 0 ? [{ impressora, itens: sobra, setorNome, completo: false }] : []
    }
    const categorias = new Set(setor.categoriaIds)
    const doSetor = itens.filter((item) => categorias.has(categoriaDoItem.get(item.itemCardapioId) ?? ""))
    return doSetor.length > 0 ? [{ impressora, itens: doSetor, setorNome, completo: false }] : []
  })
}

// Conta do cliente: só na principal. Principal não configurada nesse agente
// (está em outro PC/TV box) → a primeira daqui; sem cache → todas (antigo).
function impressorasDaConta(impressoras: ConfigImpressora[]): ConfigImpressora[] {
  const setores = lerFila().setoresImpressao ?? {}
  if (impressoras.some((i) => !setores[i.token])) return impressoras
  const principal = impressoras.find((i) => setores[i.token].padrao)
  return [principal ?? impressoras[0]]
}

function montarTiquete(pedido: PedidoLocal, destino: DestinoImpressao): Buffer {
  const config = lerConfig()
  const fila = lerFila()
  const comanda = fila.comandas.find((c) => c.idLocal === pedido.comandaIdLocal)
  const mesa = comanda ? fila.cardapio.mesas.find((m) => m.id === comanda.mesaId) : null

  const pedidoParaImprimir: PedidoParaImprimir = {
    pedido_id: pedido.idLocal,
    cliente_nome: null,
    cliente_telefone: null,
    bairro_nome: null,
    endereco: null,
    numero: null,
    referencia: null,
    tipo_entrega: "mesa",
    forma_pagamento: "mesa",
    troco_para: null,
    valor_total: calcularValorTotalItens(pedido.itens),
    criado_em: pedido.criadoEm,
    itens: destino.itens.map((item) => ({
      nome: item.nome,
      quantidade: item.quantidade,
      observacao: item.observacao || null,
      opcionais: item.opcionaisSelecionados.map((g) => ({
        grupoNome: g.grupoNome,
        opcoes: g.opcoes.map((o) => ({ nome: o.nome, preco: o.preco })),
      })),
    })),
    mesa_nome: mesa?.nome ?? "Mesa",
    comanda_cliente: comanda?.nomeCliente ?? null,
    garcom_nome: pedido.nomeGarcom,
    setor_nome: destino.setorNome,
    ticket_completo: destino.completo,
  }

  return montarComanda(
    { nome: config.nomeRestaurante, endereco: config.enderecoRestaurante || null, telefone: config.telefoneRestaurante || null },
    pedidoParaImprimir,
  )
}

// Cada impressora de restaurante configurada é tentada e marcada por conta
// própria (setor por setor) — antes disso era tudo ou nada: se UMA
// impressora falhasse, o pedido inteiro ficava marcado como não impresso e
// o motor online reimprimia em TODAS de novo ao sincronizar, duplicando
// cupom nas que já tinham funcionado. Agora só a(s) que realmente falharam
// ficam sob responsabilidade do motor online (rede de segurança).
export async function imprimirPedidoModoLocalmente(pedido: PedidoLocal): Promise<void> {
  const config = lerConfig()
  const impressorasRestaurante = config.impressoras.filter(
    (i) => i.tipoImpressora !== "mototaxi" && impressoraCompleta(i),
  )

  if (impressorasRestaurante.length === 0) {
    registrarLog(
      "aviso",
      "impressao",
      "Modo Local: pedido não imprimiu na hora — nenhuma impressora de restaurante configurada (ou incompleta) nesse agente.",
    )
    return
  }

  const destinos = rotearPedido(impressorasRestaurante, pedido.itens)
  let sucessos = 0
  const falhas: string[] = []
  for (const destino of destinos) {
    const { impressora } = destino
    let tiquete: Buffer
    try {
      tiquete = montarTiquete(pedido, destino)
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : "Falha ao montar o tíquete"
      registrarLog("erro", "impressao", `Modo Local: falha ao montar o tíquete — ${mensagem}. Motor online vai tentar de novo quando a internet voltar.`)
      falhas.push(impressora.nome)
      continue
    }
    try {
      await enviarComanda(impressora, tiquete)
      marcarSetorImpressoLocalmente(pedido.idLocal, impressora.token)
      sucessos++
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : "Falha ao imprimir"
      falhas.push(impressora.nome)
      registrarLog(
        "erro",
        "impressao",
        `Modo Local: falha ao imprimir na hora em "${impressora.nome}" — ${mensagem}. Motor online vai tentar de novo só nessa impressora quando a internet voltar.`,
      )
    }
  }

  // Grava mesmo vazia (substitui, não acumula) — é essa lista que vira o
  // alerta vermelho no Kanban local pro garçom/cozinha reagirem na hora, em
  // vez de descobrir só quando o motor online reimprimir depois.
  marcarFalhasImpressaoLocal(pedido.idLocal, falhas)

  if (sucessos > 0) {
    registrarLog(
      "info",
      "impressao",
      `Modo Local: pedido impresso na hora (offline-first) em ${sucessos}/${destinos.length} impressora(s), mesa ${pedido.comandaIdLocal.slice(0, 8)}.`,
    )
  }
}

// "Enviar tudo" do rascunho da mesa: vários pedidos (um por comanda/
// cliente) viram UM papel por impressora, com uma seção por cliente — antes
// saía um papel por cliente. Mesmo recorte por setor do pedido avulso: cada
// setor só recebe as seções/itens dele. Cada pedido continua separado na
// fila/nuvem (a conta de cada cliente fica certa).
export async function imprimirPedidosDaMesaLocalmente(pedidos: PedidoLocal[]): Promise<void> {
  if (pedidos.length === 0) return
  if (pedidos.length === 1) return imprimirPedidoModoLocalmente(pedidos[0])

  const config = lerConfig()
  const impressorasRestaurante = config.impressoras.filter(
    (i) => i.tipoImpressora !== "mototaxi" && impressoraCompleta(i),
  )
  if (impressorasRestaurante.length === 0) {
    registrarLog("aviso", "impressao", "Modo Local: pedidos da mesa não imprimiram na hora — nenhuma impressora de restaurante configurada nesse agente.")
    return
  }

  const fila = lerFila()
  const primeiraComanda = fila.comandas.find((c) => c.idLocal === pedidos[0].comandaIdLocal)
  const mesa = primeiraComanda ? fila.cardapio.mesas.find((m) => m.id === primeiraComanda.mesaId) : null
  const nomeDaComanda = (pedido: PedidoLocal) =>
    fila.comandas.find((c) => c.idLocal === pedido.comandaIdLocal)?.nomeCliente || "Sem nome"
  // Por pedido: o que cada impressora deve receber dele (recorte por setor).
  const rotas = pedidos.map((pedido) => ({ pedido, destinos: rotearPedido(impressorasRestaurante, pedido.itens) }))
  const falhasPorPedido = new Map<string, string[]>(pedidos.map((p) => [p.idLocal, []]))
  let papeis = 0

  for (const impressora of impressorasRestaurante) {
    const doPapel = rotas.flatMap(({ pedido, destinos }) => {
      const destino = destinos.find((d) => d.impressora.id === impressora.id)
      return destino ? [{ pedido, destino }] : []
    })
    if (doPapel.length === 0) continue
    const { destino: primeiro } = doPapel[0]
    try {
      const tiquete = montarComanda(
        { nome: config.nomeRestaurante, endereco: config.enderecoRestaurante || null, telefone: config.telefoneRestaurante || null },
        {
          pedido_id: pedidos[0].idLocal,
          cliente_nome: null,
          cliente_telefone: null,
          bairro_nome: null,
          endereco: null,
          numero: null,
          referencia: null,
          tipo_entrega: "mesa",
          forma_pagamento: "mesa",
          troco_para: null,
          valor_total: pedidos.reduce((soma, p) => soma + calcularValorTotalItens(p.itens), 0),
          criado_em: pedidos[0].criadoEm,
          itens: [],
          secoes: doPapel.map(({ pedido, destino }) => ({
            titulo: nomeDaComanda(pedido),
            itens: destino.itens.map((item) => ({
              nome: item.nome,
              quantidade: item.quantidade,
              observacao: item.observacao || null,
              opcionais: item.opcionaisSelecionados.map((g) => ({
                grupoNome: g.grupoNome,
                opcoes: g.opcoes.map((o) => ({ nome: o.nome, preco: o.preco })),
              })),
            })),
          })),
          mesa_nome: mesa?.nome ?? "Mesa",
          comanda_cliente: null,
          garcom_nome: pedidos[0].nomeGarcom,
          setor_nome: primeiro.setorNome,
          ticket_completo: primeiro.completo,
        },
      )
      await enviarComanda(impressora, tiquete)
      for (const { pedido } of doPapel) marcarSetorImpressoLocalmente(pedido.idLocal, impressora.token)
      papeis++
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : "Falha ao imprimir"
      for (const { pedido } of doPapel) falhasPorPedido.get(pedido.idLocal)?.push(impressora.nome)
      registrarLog(
        "erro",
        "impressao",
        `Modo Local: falha ao imprimir os pedidos da mesa em "${impressora.nome}" — ${mensagem}. Motor online vai tentar de novo quando a internet voltar.`,
      )
    }
  }

  for (const [idLocal, falhas] of falhasPorPedido) marcarFalhasImpressaoLocal(idLocal, falhas)
  if (papeis > 0) {
    registrarLog("info", "impressao", `Modo Local: ${pedidos.length} pedidos da ${mesa?.nome ?? "mesa"} impressos juntos (${papeis} papel/papéis, separados por cliente).`)
  }
}

// "Imprimir conta" do Modo Local — mesma ação que o painel online já tinha
// (mesas-management.tsx, via mesa-recibo.ts), só que aqui direto na térmica
// USB em vez de diálogo de impressão do navegador: quem está com o celular
// offline não tem impressora nenhuma nele, só o PC tem. Sob demanda (o
// garçom clica antes de fechar), não guarda fila nem retry — se falhar, o
// garçom só tenta de novo.
export async function imprimirContaLocalmente(comandaIdLocal: string): Promise<{ ok: boolean; erro?: string }> {
  const config = lerConfig()
  const impressorasRestaurante = config.impressoras.filter(
    (i) => i.tipoImpressora !== "mototaxi" && impressoraCompleta(i),
  )
  if (impressorasRestaurante.length === 0) {
    return { ok: false, erro: "Nenhuma impressora configurada nesse agente." }
  }

  const fila = lerFila()
  const comanda = fila.comandas.find((c) => c.idLocal === comandaIdLocal)
  if (!comanda) return { ok: false, erro: "Comanda não encontrada." }
  const mesa = fila.cardapio.mesas.find((m) => m.id === comanda.mesaId)
  const total = calcularTotalComandaLocal(comandaIdLocal)
  if (!total) return { ok: false, erro: "Não deu pra calcular o total da comanda." }

  const itens = itensDaComandaLocal(comandaIdLocal).map((item) => {
    const itemCache = fila.cardapio.itensCardapio.find((i) => i.id === item.itemCardapioId)
    return {
      nome: item.nome,
      quantidade: item.quantidade,
      precoUnitario: itemCache?.preco ?? 0,
      observacao: item.observacao || null,
      opcionais: item.opcionaisSelecionados.map((g) => ({
        grupoNome: g.grupoNome,
        opcoes: g.opcoes.map((o) => ({ nome: o.nome, preco: o.preco })),
      })),
    }
  })

  const tiquete = montarContaMesa(
    { nome: config.nomeRestaurante },
    {
      mesa_nome: mesa?.nome ?? "Mesa",
      nome_cliente: comanda.nomeCliente,
      itens,
      subtotal: total.subtotal,
      couvert: total.couvert,
      quantidade_pessoas: comanda.quantidadePessoas,
      brinquedoteca: total.brinquedoteca,
      quantidade_criancas: comanda.quantidadeCriancas,
      taxa_servico_ativa: fila.cardapio.configuracaoFechamento.taxaServicoAtiva,
      taxa_servico: total.taxaServico,
      total_com_taxa: total.totalComTaxa,
      total_sem_taxa: total.totalSemTaxa,
    },
  )

  let sucessos = 0
  const falhas: string[] = []
  for (const impressora of impressorasDaConta(impressorasRestaurante)) {
    try {
      await enviarComanda(impressora, tiquete)
      sucessos++
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : "Falha ao imprimir"
      falhas.push(`${impressora.nome}: ${mensagem}`)
    }
  }

  if (sucessos === 0) return { ok: false, erro: falhas.join("; ") || "Falha ao imprimir" }
  return { ok: true }
}

// Reimprimir a partir do Kanban local — tanto pedido lançado pelo próprio
// Modo Local (reimpressão de verdade, útil quando o alerta de falha de
// impressão aparece) quanto um que já estava em andamento antes da queda
// (só reimprime o tíquete com o que se sabe localmente, não depende do
// motor de impressão online). Sob demanda, sem fila/retry — igual
// imprimirContaLocalmente.
export async function reimprimirPedidoLocal(pedidoId: string): Promise<{ ok: boolean; erro?: string }> {
  const config = lerConfig()
  const impressorasRestaurante = config.impressoras.filter(
    (i) => i.tipoImpressora !== "mototaxi" && impressoraCompleta(i),
  )
  if (impressorasRestaurante.length === 0) {
    return { ok: false, erro: "Nenhuma impressora configurada nesse agente." }
  }

  const dados = buscarPedidoParaReimpressaoLocal(pedidoId)
  if (!dados) return { ok: false, erro: "Pedido não encontrado." }

  const destinos = rotearPedido(impressorasRestaurante, dados.itens)
  let sucessos = 0
  const falhas: string[] = []
  for (const destino of destinos) {
    let tiquete: Buffer
    try {
      const pedidoParaImprimir: PedidoParaImprimir = {
        pedido_id: dados.idCurto,
        cliente_nome: null,
        cliente_telefone: null,
        bairro_nome: null,
        endereco: null,
        numero: null,
        referencia: null,
        tipo_entrega: "mesa",
        forma_pagamento: "mesa",
        troco_para: null,
        valor_total: calcularValorTotalItens(dados.itens),
        criado_em: dados.criadoEm,
        itens: destino.itens.map((item) => ({
          nome: item.nome,
          quantidade: item.quantidade,
          observacao: item.observacao || null,
          opcionais: item.opcionaisSelecionados.map((g) => ({
            grupoNome: g.grupoNome,
            opcoes: g.opcoes.map((o) => ({ nome: o.nome, preco: o.preco })),
          })),
        })),
        mesa_nome: dados.mesaNome,
        comanda_cliente: dados.nomeCliente,
        garcom_nome: dados.garcomNome,
        setor_nome: destino.setorNome,
        ticket_completo: destino.completo,
      }
      tiquete = montarComanda(
        { nome: config.nomeRestaurante, endereco: config.enderecoRestaurante || null, telefone: config.telefoneRestaurante || null },
        pedidoParaImprimir,
      )
    } catch (erro) {
      falhas.push(`${destino.impressora.nome}: ${erro instanceof Error ? erro.message : "Falha ao montar o tíquete"}`)
      continue
    }
    try {
      await enviarComanda(destino.impressora, tiquete)
      sucessos++
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : "Falha ao imprimir"
      falhas.push(`${destino.impressora.nome}: ${mensagem}`)
    }
  }

  if (sucessos === 0) return { ok: false, erro: falhas.join("; ") || "Falha ao imprimir" }
  return { ok: true }
}
