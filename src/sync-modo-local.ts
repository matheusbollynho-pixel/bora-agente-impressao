import { supabase } from "./supabase"
import { registrarLog } from "./logger"
import {
  lerFila,
  salvarFila,
  atualizarCardapioCache,
  type CardapioCache,
  type ComandaLocal,
  type PedidoLocal,
} from "./fila-local"
import { lerConfig } from "./config"

const RETENTATIVA_MS = 30000

let sincronizando = false
let retentativaAgendada: NodeJS.Timeout | null = null

function mensagemErro(erro: unknown): string {
  if (erro instanceof Error) return erro.message
  if (erro && typeof erro === "object" && "message" in erro) return String((erro as { message: unknown }).message)
  return "Falha ao sincronizar"
}

async function sincronizarComanda(token: string, comanda: ComandaLocal): Promise<void> {
  const { data, error } = await supabase.rpc("abrir_comanda_local", {
    p_token: token,
    p_mesa_id: comanda.mesaId,
    p_nome_cliente: comanda.nomeCliente,
    p_quantidade_pessoas: comanda.quantidadePessoas,
    p_quantidade_criancas: comanda.quantidadeCriancas,
    p_id_local: comanda.idLocal,
    // Horário real de quando a comanda foi aberta, não de quando sincronizou
    // — sem isso, uma comanda aberta 20 min atrás aparecia como se tivesse
    // sido aberta agora mesmo.
    p_aberta_em: comanda.criadaEm,
  })

  const fila = lerFila()
  const alvo = fila.comandas.find((c) => c.idLocal === comanda.idLocal)
  if (!alvo) return

  if (error || !data || data.length === 0) {
    const mensagem = mensagemErro(error) || "Comanda não confirmada pelo servidor"
    alvo.status = "falhou"
    alvo.erroSincronizacao = mensagem
    salvarFila(fila)
    // Sem isso, uma comanda travada em "pendente de sincronizar" pra
    // sempre ficava muda — o erro só existia dentro do arquivo local, sem
    // aparecer em lugar nenhum visível pro dono investigar.
    registrarLog("erro", "sincronizacao", `Modo Local: comanda não sincronizou — ${mensagem}`)
    return
  }

  alvo.idReal = data[0].comanda_id
  alvo.status = "sincronizado"
  alvo.erroSincronizacao = null
  salvarFila(fila)
}

async function sincronizarPedido(token: string, pedido: PedidoLocal, comandaIdReal: string): Promise<void> {
  const { data, error } = await supabase.rpc("criar_pedido_mesa_local", {
    p_token: token,
    p_comanda_id: comandaIdReal,
    p_itens: pedido.itens.map((i) => ({
      itemCardapioId: i.itemCardapioId,
      quantidade: i.quantidade,
      observacao: i.observacao,
      opcionaisSelecionados: i.opcionaisSelecionados,
    })),
    p_id_local: pedido.idLocal,
    p_impresso_localmente: pedido.impressoLocalmente,
    // Idem — horário real de quando o pedido foi feito, não de quando
    // sincronizou. Sem isso, um pedido já preparado e servido durante a
    // queda aparecia no kanban como se tivesse chegado agora — risco real
    // de alguém da cozinha preparar de novo por engano.
    p_criado_em: pedido.criadoEm,
  })

  const fila = lerFila()
  const alvo = fila.pedidos.find((p) => p.idLocal === pedido.idLocal)
  if (!alvo) return

  if (error || !data) {
    const mensagem = mensagemErro(error) || "Pedido não confirmado pelo servidor"
    alvo.status = "falhou"
    alvo.erroSincronizacao = mensagem
    salvarFila(fila)
    registrarLog("erro", "sincronizacao", `Modo Local: pedido não sincronizou — ${mensagem}`)
    return
  }

  alvo.status = "sincronizado"
  alvo.erroSincronizacao = null
  salvarFila(fila)
}

// Só chamada depois que a comanda TEM idReal e TODOS os pedidos dela já
// sincronizaram — fechar com pedido pendente faltando resultaria num total
// menor que o real (o servidor recalcula do zero a partir das linhas de
// pedidos que existirem NA HORA, então um pedido que ainda não chegou lá
// simplesmente não entraria na conta).
async function sincronizarFechamento(token: string, comanda: ComandaLocal): Promise<void> {
  if (!comanda.idReal || !comanda.fechamento) return

  const { error } = await supabase.rpc("fechar_comanda_local", {
    p_token: token,
    p_comanda_id: comanda.idReal,
    p_forma_pagamento: comanda.fechamento.formaPagamento,
    p_taxa_servico_aceita: comanda.fechamento.taxaServicoAceita,
    p_desconto: comanda.fechamento.desconto,
  })

  const fila = lerFila()
  const alvo = fila.comandas.find((c) => c.idLocal === comanda.idLocal)
  if (!alvo?.fechamento) return

  if (error) {
    const mensagem = mensagemErro(error)
    alvo.fechamento.status = "falhou"
    alvo.fechamento.erroSincronizacao = mensagem
    salvarFila(fila)
    registrarLog("erro", "sincronizacao", `Modo Local: fechamento de comanda não sincronizou — ${mensagem}`)
    return
  }

  alvo.fechamento.status = "sincronizado"
  alvo.fechamento.erroSincronizacao = null
  salvarFila(fila)
  registrarLog("info", "sincronizacao", "Modo Local: fechamento de comanda confirmado pelo servidor.")
}

// Atualiza o cache local de cardápio/mesas/comandas abertas — chamado ao
// voltar internet e periodicamente enquanto online (main.ts). Preço
// desatualizado no cache não é problema (o servidor recalcula tudo na
// sincronização); o cuidado real é item apagado, que a RPC de sincronização
// já rejeita explicitamente.
export async function atualizarCacheModoLocal(): Promise<void> {
  const token = lerConfig().tokenModoLocal
  if (!token) return

  const { data, error } = await supabase.rpc("listar_dados_locais", { p_token: token })
  if (error || !data || data.length === 0) return

  const linha = data[0] as {
    categorias: unknown
    itens_cardapio: unknown
    grupos_opcionais: unknown
    mesas: unknown
    comandas_abertas: unknown
    mesa_aberta: boolean
    configuracao_fechamento: unknown
  }

  const configFechamento = linha.configuracao_fechamento as
    | { couvertAtivo: boolean; couvertValor: number; brinquedotecaAtiva: boolean; brinquedotecaValor: number; taxaServicoAtiva: boolean }
    | null

  atualizarCardapioCache({
    categorias: (linha.categorias ?? []) as CardapioCache["categorias"],
    itensCardapio: (linha.itens_cardapio ?? []) as CardapioCache["itensCardapio"],
    gruposOpcionais: (linha.grupos_opcionais ?? []) as CardapioCache["gruposOpcionais"],
    mesas: (linha.mesas ?? []) as CardapioCache["mesas"],
    comandasAbertas: (linha.comandas_abertas ?? []) as CardapioCache["comandasAbertas"],
    mesaAberta: linha.mesa_aberta,
    configuracaoFechamento: configFechamento ?? {
      couvertAtivo: false,
      couvertValor: 0,
      brinquedotecaAtiva: false,
      brinquedotecaValor: 0,
      taxaServicoAtiva: false,
    },
  })
}

async function sincronizarAjusteLoja(token: string): Promise<void> {
  const fila = lerFila()
  const ajuste = fila.ajusteLoja
  if (!ajuste || ajuste.status === "sincronizado") return

  const { error } = await supabase.rpc("alternar_mesas_local", {
    p_token: token,
    p_mesa_aberta: ajuste.mesaAberta,
  })

  const filaAtual = lerFila()
  if (!filaAtual.ajusteLoja || filaAtual.ajusteLoja.atualizadoEm !== ajuste.atualizadoEm) return // dono mudou de novo enquanto sincronizava — a tentativa mais nova que importa

  if (error) {
    filaAtual.ajusteLoja.status = "falhou"
    filaAtual.ajusteLoja.erroSincronizacao = mensagemErro(error)
  } else {
    filaAtual.ajusteLoja.status = "sincronizado"
    filaAtual.ajusteLoja.erroSincronizacao = null
  }
  salvarFila(filaAtual)
}

export async function sincronizarModoLocal(): Promise<void> {
  if (sincronizando) return
  const token = lerConfig().tokenModoLocal
  if (!token) return

  sincronizando = true
  if (retentativaAgendada) {
    clearTimeout(retentativaAgendada)
    retentativaAgendada = null
  }

  try {
    // Interruptor de loja não depende de nada mais — sincroniza solto,
    // antes ou depois tanto faz.
    await sincronizarAjusteLoja(token)

    // Comandas depois — pedidos dependem do id real da comanda pra
    // sincronizar. `falhou` entra na retentativa igual `pendente`: um erro
    // de rede transitório não deve travar pra sempre.
    const comandasPendentes = lerFila().comandas.filter((c) => c.status !== "sincronizado")
    for (const comanda of comandasPendentes) {
      await sincronizarComanda(token, comanda)
    }

    let sincronizados = 0
    let falharam = 0
    const pedidosPendentes = lerFila().pedidos.filter((p) => p.status !== "sincronizado")
    for (const pedido of pedidosPendentes) {
      const comanda = lerFila().comandas.find((c) => c.idLocal === pedido.comandaIdLocal)
      if (!comanda?.idReal) continue // comanda ainda não sincronizou — tenta de novo na próxima rodada

      await sincronizarPedido(token, pedido, comanda.idReal)
      const resultado = lerFila().pedidos.find((p) => p.idLocal === pedido.idLocal)
      if (resultado?.status === "sincronizado") sincronizados++
      else falharam++
    }

    if (sincronizados > 0 || falharam > 0) {
      registrarLog(
        falharam > 0 ? "aviso" : "info",
        "sincronizacao",
        `Modo Local: ${sincronizados} pedido(s) sincronizado(s)${falharam > 0 ? `, ${falharam} com falha (veja detalhes no pedido pendente)` : ""}.`,
      )
    }

    // Fechamento por último, e só quando a comanda tem idReal e nenhum
    // pedido dela ainda está pendente — fechar antes disso resultaria num
    // total menor que o real (fechar_comanda_local soma só o que já existe
    // de verdade na hora que roda).
    const comandasParaFechar = lerFila().comandas.filter(
      (c) => c.fechamento && c.fechamento.status !== "sincronizado" && c.idReal,
    )
    for (const comanda of comandasParaFechar) {
      const pedidosDaComandaPendentes = lerFila().pedidos.some(
        (p) => p.comandaIdLocal === comanda.idLocal && p.status !== "sincronizado",
      )
      if (pedidosDaComandaPendentes) continue
      await sincronizarFechamento(token, comanda)
    }

    const filaFinal = lerFila()
    const aindaPendente =
      filaFinal.comandas.some((c) => c.status !== "sincronizado") ||
      filaFinal.pedidos.some((p) => p.status !== "sincronizado") ||
      filaFinal.comandas.some((c) => c.fechamento && c.fechamento.status !== "sincronizado") ||
      (filaFinal.ajusteLoja !== null && filaFinal.ajusteLoja.status !== "sincronizado")
    if (aindaPendente) {
      retentativaAgendada = setTimeout(() => {
        sincronizarModoLocal().catch(() => {})
      }, RETENTATIVA_MS)
    }
  } finally {
    sincronizando = false
  }
}
