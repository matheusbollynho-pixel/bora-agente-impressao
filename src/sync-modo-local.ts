import { supabase } from "./supabase"
import { atualizarAparenciaModoLocal } from "./aparencia-local"
import { registrarLog } from "./logger"
import {
  lerFila,
  salvarFila,
  atualizarCardapioCache,
  confirmadosNoServidor,
  type CancelamentoExternoLocal,
  type CardapioCache,
  type ComandaLocal,
  type FilaLocal,
  type ItemPedidoLocal,
  type PedidoLocal,
  type SetorImpressaoCache,
  salvarSetoresImpressao,
} from "./fila-local"
import { lerConfig } from "./config"

// Backoff exponencial com teto — antes disso, uma rodada que continuasse
// falhando tentava de novo a cada 30s pra sempre, sem distinguir "internet
// piscou, tenta de novo já" de "isso não vai resolver sozinho, para de
// martelar o servidor". Volta pro intervalo base assim que UMA rodada
// consegue sincronizar alguma coisa (sinal de que já não é mais um erro
// persistente), não exige a fila inteira zerar.
const RETENTATIVA_BASE_MS = 30_000
const RETENTATIVA_MAX_MS = 15 * 60_000
let tentativasSeguidasSemProgresso = 0

let sincronizando = false
// Pedido de sincronizar que chegou NO MEIO de uma rodada (ex: "Enviar tudo"
// do rascunho manda 1 pedido por comanda em sequência) — antes era só
// ignorado e o pedido novo esperava a retentativa (30s, crescendo até
// 15 min porque a contagem de pendências não caía). Agora roda de novo
// assim que a rodada atual termina.
let sincronizarDeNovo = false
let retentativaAgendada: NodeJS.Timeout | null = null

function contarPendentes(fila: FilaLocal): number {
  return (
    fila.comandas.filter((c) => c.status !== "sincronizado").length +
    fila.pedidos.filter((p) => p.status !== "sincronizado").length +
    fila.comandas.filter((c) => c.fechamento && c.fechamento.status !== "sincronizado").length +
    (fila.ajusteLoja && fila.ajusteLoja.status !== "sincronizado" ? 1 : 0) +
    fila.pedidos.filter((p) => p.status === "sincronizado" && p.statusPreparo !== p.statusPreparoSincronizado).length +
    fila.pedidos.filter((p) => p.cancelamento && p.cancelamento.status !== "sincronizado").length +
    fila.comandas.filter(
      (c) =>
        c.quantidadeSincronizada &&
        (c.quantidadePessoas !== c.quantidadeSincronizada.pessoas || c.quantidadeCriancas !== c.quantidadeSincronizada.criancas),
    ).length +
    fila.statusExternos.filter((s) => s.statusPreparo !== s.statusPreparoSincronizado).length +
    fila.cancelamentosExternos.filter((c) => c.status !== "sincronizado").length
  )
}

// Central (PC do agente) removendo 1 item de pedido que já está na nuvem —
// direto no servidor (precisa de internet; sem fila offline de propósito,
// é dinheiro). Depois puxa o cache: a reconciliação de atualizarCardapioCache
// já traz itens alterados por fora pros pedidos do próprio Modo Local.
export async function removerItemNaNuvem(alvo: {
  pedidoId: string | null
  idLocal: string | null
  item: ItemPedidoLocal
}): Promise<{ ok: true; resultado: string } | { ok: false; erro: string }> {
  const token = lerConfig().tokenModoLocal
  if (!token) return { ok: false, erro: "Modo Local sem token configurado" }
  const { data, error } = await supabase.rpc("remover_item_pedido_local", {
    p_token: token,
    p_pedido_id: alvo.pedidoId,
    p_id_local: alvo.idLocal,
    p_item: {
      itemCardapioId: alvo.item.itemCardapioId,
      nome: alvo.item.nome,
      quantidade: alvo.item.quantidade,
      opcionaisSelecionados: alvo.item.opcionaisSelecionados,
    },
  })
  if (error) return { ok: false, erro: mensagemErro(error) }
  await atualizarCacheModoLocal().catch(() => {})
  return { ok: true, resultado: String(data) }
}

// Link inteligente do garçom (nosso.food/g/<token>): a nuvem guarda o IP
// atual do PC pra redirecionar o celular — dispensa IP fixo no roteador.
export async function informarEnderecoLocal(ip: string): Promise<boolean> {
  const token = lerConfig().tokenModoLocal
  if (!token) return false
  const { error } = await supabase.rpc("registrar_endereco_local", { p_token: token, p_endereco: ip })
  return !error
}

export function sincronizacaoEmAndamento(): boolean {
  return sincronizando
}

// Usado pra só instalar atualização quando não tem nada do Modo Local
// esperando subir pro servidor.
export function temPendenciasModoLocal(): boolean {
  return contarPendentes(lerFila()) > 0
}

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
  // Snapshot do que acabou de ser confirmado — abrir_comanda_local não
  // atualiza esses valores em retry (só devolve o que já existe), então é
  // esse snapshot que decide se uma mudança de tamanho de grupo depois
  // disso precisa de sincronização própria.
  alvo.quantidadeSincronizada = { pessoas: alvo.quantidadePessoas, criancas: alvo.quantidadeCriancas }
  salvarFila(fila)
}

// Empurra mudança de quantidade de pessoas/crianças feita DEPOIS que a
// comanda já tinha sido confirmada pelo servidor (grupo mudou de tamanho
// no meio do atendimento) — abrir_comanda_local não serve pra isso porque
// não atualiza mais nada num retry, só confirma o que já existe.
async function sincronizarQuantidadeComanda(token: string, comanda: ComandaLocal): Promise<void> {
  const { error } = await supabase.rpc("atualizar_quantidade_comanda_local", {
    p_token: token,
    p_id_local: comanda.idLocal,
    p_quantidade_pessoas: comanda.quantidadePessoas,
    p_quantidade_criancas: comanda.quantidadeCriancas,
  })

  if (error) {
    registrarLog(
      "erro",
      "sincronizacao",
      `Modo Local: quantidade de pessoas/crianças da comanda não sincronizou — ${mensagemErro(error)}`,
    )
    return
  }

  const fila = lerFila()
  const alvo = fila.comandas.find((c) => c.idLocal === comanda.idLocal)
  if (!alvo) return
  alvo.quantidadeSincronizada = { pessoas: alvo.quantidadePessoas, criancas: alvo.quantidadeCriancas }
  salvarFila(fila)
}

// Confirma com o servidor um cancelamento de pedido (rodada) já registrado
// localmente — só faz sentido depois que o PEDIDO em si já existe lá
// (mesma lógica de sincronizarStatusPedido: chamar cedo demais não quebra,
// a RPC simplesmente não acha nada pra cancelar ainda).
async function sincronizarCancelamentoPedido(token: string, pedido: PedidoLocal): Promise<void> {
  if (!pedido.cancelamento) return

  const { error } = await supabase.rpc("cancelar_pedido_mesa_local", {
    p_token: token,
    p_id_local: pedido.idLocal,
    p_motivo: pedido.cancelamento.motivo,
  })

  const fila = lerFila()
  const alvo = fila.pedidos.find((p) => p.idLocal === pedido.idLocal)
  if (!alvo?.cancelamento) return

  if (error) {
    alvo.cancelamento.status = "falhou"
    alvo.cancelamento.erroSincronizacao = mensagemErro(error)
    salvarFila(fila)
    registrarLog("erro", "sincronizacao", `Modo Local: cancelamento de pedido não sincronizou — ${mensagemErro(error)}`)
    return
  }

  alvo.cancelamento.status = "sincronizado"
  alvo.cancelamento.erroSincronizacao = null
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
    p_setores_tokens_impressos: pedido.setoresImpressosLocalmente,
    // Idem — horário real de quando o pedido foi feito, não de quando
    // sincronizou. Sem isso, um pedido já preparado e servido durante a
    // queda aparecia no kanban como se tivesse chegado agora — risco real
    // de alguém da cozinha preparar de novo por engano.
    p_criado_em: pedido.criadoEm,
    p_nome_garcom_local: pedido.nomeGarcom,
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

// Empurra o status de preparo (kanban local) pra nuvem — só faz sentido
// depois que o PEDIDO em si já sincronizou (o servidor precisa da linha em
// `pedidos` existir pra ter o que atualizar; a RPC também não acha nada e
// simplesmente não faz nada se o id_local ainda não chegou lá, então
// chamar cedo demais não quebra, só não muda nada). Não usa `pedido`
// capturado no início da rodada pra decidir o valor final: relê a fila
// depois da chamada, porque a cozinha pode ter avançado o status de novo
// enquanto essa chamada de rede estava em voo.
async function sincronizarStatusPedido(token: string, pedido: PedidoLocal): Promise<void> {
  const { error } = await supabase.rpc("atualizar_status_pedido_local", {
    p_token: token,
    p_id_local: pedido.idLocal,
    p_status: pedido.statusPreparo,
  })

  if (error) {
    registrarLog("erro", "sincronizacao", `Modo Local: status de preparo do pedido não sincronizou — ${mensagemErro(error)}`)
    return
  }

  const fila = lerFila()
  const alvo = fila.pedidos.find((p) => p.idLocal === pedido.idLocal)
  if (!alvo) return
  alvo.statusPreparoSincronizado = alvo.statusPreparo
  salvarFila(fila)
}

// Mesma ideia, pra um pedido que já existia no servidor ANTES do Modo
// Local mirar essa comanda (statusExternos, endereçado pelo id REAL do
// pedido em vez de id_local — RPC própria porque esse pedido nunca passou
// pela criação local, não tem id_local nenhum).
async function sincronizarStatusExterno(token: string, pedidoId: string, statusPreparo: string): Promise<void> {
  const { error } = await supabase.rpc("atualizar_status_pedido_existente_local", {
    p_token: token,
    p_pedido_id: pedidoId,
    p_status: statusPreparo,
  })

  if (error) {
    registrarLog("erro", "sincronizacao", `Modo Local: status de pedido pré-existente não sincronizou — ${mensagemErro(error)}`)
    return
  }

  const fila = lerFila()
  const alvo = fila.statusExternos.find((s) => s.pedidoId === pedidoId)
  if (!alvo) return
  alvo.statusPreparoSincronizado = alvo.statusPreparo
  salvarFila(fila)
}

// Confirma com o servidor o cancelamento de um pedido que já existia lá
// ANTES do Modo Local mirar essa comanda — RPC própria (endereça por id
// real, não id_local).
async function sincronizarCancelamentoExterno(token: string, cancelamento: CancelamentoExternoLocal): Promise<void> {
  const { error } = await supabase.rpc("cancelar_pedido_existente_local", {
    p_token: token,
    p_pedido_id: cancelamento.pedidoId,
    p_motivo: cancelamento.motivo,
  })

  const fila = lerFila()
  const alvo = fila.cancelamentosExternos.find((c) => c.pedidoId === cancelamento.pedidoId)
  if (!alvo) return

  if (error) {
    alvo.status = "falhou"
    alvo.erroSincronizacao = mensagemErro(error)
    salvarFila(fila)
    registrarLog("erro", "sincronizacao", `Modo Local: cancelamento de pedido pré-existente não sincronizou — ${mensagemErro(error)}`)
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
// Checagem leve chamada a cada 5s: pergunta só a "impressão digital" das
// mesas (versao_dados_locais, ~32 bytes) e baixa o listar_dados_locais
// inteiro (~25 KB com o cardápio) só quando ela muda — ou a cada 5 min, que
// é o que traz mudança de cardápio e manda o heartbeat. Baixar tudo a cada
// 5s dava ~400 MB/dia de egress por restaurante no Supabase.
const REFRESH_COMPLETO_MS = 5 * 60_000
let ultimaVersaoDados: string | null = null
let ultimoRefreshCompleto = 0
let checando = false
// Aviso de tempo real chegou no meio de uma checagem: a checagem em curso
// pode ter lido a versão ANTES da mudança, então roda mais uma ao terminar.
let checarDeNovo = false

export async function checarMudancasModoLocal(): Promise<void> {
  const token = lerConfig().tokenModoLocal
  if (!token) return
  if (checando) {
    checarDeNovo = true
    return
  }
  checando = true
  try {
    if (Date.now() - ultimoRefreshCompleto >= REFRESH_COMPLETO_MS) return await atualizarCacheModoLocal()

    const { data, error } = await supabase.rpc("versao_dados_locais", { p_token: token })
    // Sem a função no banco ainda (ou erro qualquer): melhor baixar tudo do
    // que deixar o garçom sem ver pedido novo.
    if (error || typeof data !== "string") return await atualizarCacheModoLocal()
    if (data !== ultimaVersaoDados) await atualizarCacheModoLocal(data)
  } finally {
    checando = false
    if (checarDeNovo) {
      checarDeNovo = false
      checarMudancasModoLocal().catch(() => {})
    }
  }
}

// Junto do refresh completo (5 min): pergunta o setor de cada impressora
// desse agente. Falhou alguma → mantém o que já tinha (melhor do que
// imprimir errado; sem cache nenhum a impressão cai no "completo em todas").
async function atualizarSetoresImpressao(): Promise<void> {
  const impressoras = lerConfig().impressoras.filter((i) => i.tipoImpressora !== "mototaxi" && i.token)
  const setores: Record<string, SetorImpressaoCache> = {}
  for (const impressora of impressoras) {
    const { data, error } = await supabase.rpc("setor_impressao_por_token", { p_token: impressora.token })
    const linha = Array.isArray(data) ? data[0] : null
    if (error || !linha) return
    setores[impressora.token] = {
      nome: linha.setor_nome,
      padrao: Boolean(linha.padrao),
      multiplos: Boolean(linha.tem_multiplos_setores),
      categoriaIds: linha.categorias ?? [],
      principalSoSobra: Boolean(linha.principal_so_sobra),
      categoriasDeOutras: linha.categorias_de_outras ?? [],
    }
  }
  salvarSetoresImpressao(setores)
}

export async function atualizarCacheModoLocal(versao?: string): Promise<void> {
  const token = lerConfig().tokenModoLocal
  if (!token) return

  // Único jeito de o painel/uma futura notificação saber "o servidor local
  // ainda tá de pé" de verdade — antes disso só existia `ultimo_uso`, que só
  // mexia como efeito colateral de escrita (nunca atualizava numa noite sem
  // pedido nenhum, mesmo com o agente rodando normal). Best-effort: essa
  // função inteira já só roda enquanto online, mas um heartbeat que falhou
  // não pode impedir o resto de rodar.
  supabase.rpc("registrar_heartbeat_dispositivo_local", { p_token: token }).then(undefined, () => {})

  const confirmadosAntes = confirmadosNoServidor()
  const { data, error } = await supabase.rpc("listar_dados_locais", { p_token: token })
  if (error || !data || data.length === 0) return
  ultimoRefreshCompleto = Date.now()
  atualizarSetoresImpressao().catch(() => {})
  if (versao === undefined) atualizarAparenciaModoLocal(token).catch(() => {})
  // Sem versão (refresh completo de 5 min / volta da internet): zera, pra a
  // próxima checagem leve gravar a versão atual baixando de novo uma vez.
  ultimaVersaoDados = versao ?? null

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
  }, confirmadosAntes)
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
  if (sincronizando) {
    sincronizarDeNovo = true
    return
  }
  const token = lerConfig().tokenModoLocal
  if (!token) return

  sincronizando = true
  if (retentativaAgendada) {
    clearTimeout(retentativaAgendada)
    retentativaAgendada = null
  }

  const pendentesAntes = contarPendentes(lerFila())

  // Cada `await sincronizarX` individual é protegido por try/catch dentro
  // do próprio loop — achado real testando: sem isso, UM item com erro
  // (mesmo um bug isolado, não só falha de rede) abortava a função inteira
  // no meio, e como toda chamada externa a essa função já vem com
  // `.catch(() => {})`, o erro desaparecia sem log nenhum — os itens
  // seguintes da fila nunca chegavam a ser tentados, e do lado de fora
  // parecia só "não sincroniza", sem pista nenhuma do motivo.
  try {
    // Interruptor de loja não depende de nada mais — sincroniza solto,
    // antes ou depois tanto faz.
    try {
      await sincronizarAjusteLoja(token)
    } catch (erro) {
      registrarLog("erro", "sincronizacao", `Modo Local: erro ao sincronizar interruptor de mesas — ${mensagemErro(erro)}`)
    }

    // Comandas depois — pedidos dependem do id real da comanda pra
    // sincronizar. `falhou` entra na retentativa igual `pendente`: um erro
    // de rede transitório não deve travar pra sempre.
    const comandasPendentes = lerFila().comandas.filter((c) => c.status !== "sincronizado")
    for (const comanda of comandasPendentes) {
      try {
        await sincronizarComanda(token, comanda)
      } catch (erro) {
        registrarLog("erro", "sincronizacao", `Modo Local: erro ao sincronizar comanda ${comanda.idLocal.slice(0, 8)} — ${mensagemErro(erro)}`)
      }
    }

    let sincronizados = 0
    let falharam = 0
    const pedidosPendentes = lerFila().pedidos.filter((p) => p.status !== "sincronizado")
    for (const pedido of pedidosPendentes) {
      const comanda = lerFila().comandas.find((c) => c.idLocal === pedido.comandaIdLocal)
      if (!comanda?.idReal) continue // comanda ainda não sincronizou — tenta de novo na próxima rodada

      try {
        await sincronizarPedido(token, pedido, comanda.idReal)
        const resultado = lerFila().pedidos.find((p) => p.idLocal === pedido.idLocal)
        if (resultado?.status === "sincronizado") sincronizados++
        else falharam++
      } catch (erro) {
        falharam++
        registrarLog("erro", "sincronizacao", `Modo Local: erro ao sincronizar pedido ${pedido.idLocal.slice(0, 8)} — ${mensagemErro(erro)}`)
      }
    }

    if (sincronizados > 0 || falharam > 0) {
      registrarLog(
        falharam > 0 ? "aviso" : "info",
        "sincronizacao",
        `Modo Local: ${sincronizados} pedido(s) sincronizado(s)${falharam > 0 ? `, ${falharam} com falha (veja detalhes no pedido pendente)` : ""}.`,
      )
    }

    // Status de preparo (kanban local) — só depois dos pedidos em si, senão
    // a RPC não teria o que atualizar ainda.
    const statusPendentes = lerFila().pedidos.filter(
      (p) => p.status === "sincronizado" && p.statusPreparo !== p.statusPreparoSincronizado,
    )
    for (const pedido of statusPendentes) {
      try {
        await sincronizarStatusPedido(token, pedido)
      } catch (erro) {
        registrarLog("erro", "sincronizacao", `Modo Local: erro ao sincronizar status do pedido ${pedido.idLocal.slice(0, 8)} — ${mensagemErro(erro)}`)
      }
    }

    // Idem, pra status avançado num pedido que já existia no servidor
    // antes da queda (statusExternos) — endereça direto pelo id real, não
    // depende de nenhum outro passo ter sincronizado antes.
    const statusExternosPendentes = lerFila().statusExternos.filter((s) => s.statusPreparo !== s.statusPreparoSincronizado)
    for (const s of statusExternosPendentes) {
      try {
        await sincronizarStatusExterno(token, s.pedidoId, s.statusPreparo)
      } catch (erro) {
        registrarLog("erro", "sincronizacao", `Modo Local: erro ao sincronizar status de pedido pré-existente ${s.pedidoId.slice(0, 8)} — ${mensagemErro(erro)}`)
      }
    }

    // Cancelamento de pedido — idem, só depois do pedido já existir lá.
    const cancelamentosPendentes = lerFila().pedidos.filter(
      (p) => p.status === "sincronizado" && p.cancelamento && p.cancelamento.status !== "sincronizado",
    )
    for (const pedido of cancelamentosPendentes) {
      try {
        await sincronizarCancelamentoPedido(token, pedido)
      } catch (erro) {
        registrarLog("erro", "sincronizacao", `Modo Local: erro ao sincronizar cancelamento do pedido ${pedido.idLocal.slice(0, 8)} — ${mensagemErro(erro)}`)
      }
    }

    // Idem, pra cancelamento de pedido que já existia no servidor antes da
    // queda (cancelamentosExternos) — endereça direto pelo id real.
    const cancelamentosExternosPendentes = lerFila().cancelamentosExternos.filter((c) => c.status !== "sincronizado")
    for (const cancelamento of cancelamentosExternosPendentes) {
      try {
        await sincronizarCancelamentoExterno(token, cancelamento)
      } catch (erro) {
        registrarLog("erro", "sincronizacao", `Modo Local: erro ao sincronizar cancelamento de pedido pré-existente ${cancelamento.pedidoId.slice(0, 8)} — ${mensagemErro(erro)}`)
      }
    }

    // Quantidade de pessoas/crianças — só depende da comanda já ter idReal.
    const quantidadesPendentes = lerFila().comandas.filter(
      (c) =>
        c.idReal &&
        c.quantidadeSincronizada &&
        (c.quantidadePessoas !== c.quantidadeSincronizada.pessoas || c.quantidadeCriancas !== c.quantidadeSincronizada.criancas),
    )
    for (const comanda of quantidadesPendentes) {
      try {
        await sincronizarQuantidadeComanda(token, comanda)
      } catch (erro) {
        registrarLog("erro", "sincronizacao", `Modo Local: erro ao sincronizar quantidade da comanda ${comanda.idLocal.slice(0, 8)} — ${mensagemErro(erro)}`)
      }
    }

    // Fechamento por último, e só quando a comanda tem idReal, nenhum
    // pedido dela (próprio OU pré-existente) está pendente de criar,
    // avançar ou cancelar, e a quantidade de pessoas/crianças já está
    // confirmada — fechar antes disso resultaria num total errado
    // (fechar_comanda_local recalcula tudo a partir do que já existe DE
    // VERDADE no servidor na hora que roda: pedido cancelado só sai da
    // conta se o cancelamento já tiver chegado lá, e couvert/brinquedoteca
    // usam a quantidade que estiver salva lá, não a local). Achado real:
    // cancelamento de um pedido PRÉ-EXISTENTE (cancelamentosExternos) tinha
    // o mesmo risco de "esqueceu de esperar" que o de pedido próprio já
    // tinha antes — cobraria um item que o cliente acabou de cancelar se o
    // fechamento corresse na frente.
    const comandasParaFechar = lerFila().comandas.filter(
      (c) => c.fechamento && c.fechamento.status !== "sincronizado" && c.idReal,
    )
    for (const comanda of comandasParaFechar) {
      const filaAtual = lerFila()
      const pedidosDaComandaPendentes = filaAtual.pedidos.some(
        (p) =>
          p.comandaIdLocal === comanda.idLocal &&
          (p.status !== "sincronizado" || (p.cancelamento && p.cancelamento.status !== "sincronizado")),
      )
      if (pedidosDaComandaPendentes) continue

      const cancelamentosExternosPendentesDaComanda = filaAtual.cancelamentosExternos.some(
        (c) => c.comandaIdLocal === comanda.idLocal && c.status !== "sincronizado",
      )
      if (cancelamentosExternosPendentesDaComanda) continue

      const comandaAtual = filaAtual.comandas.find((c) => c.idLocal === comanda.idLocal)
      const quantidadePendente =
        comandaAtual?.quantidadeSincronizada &&
        (comandaAtual.quantidadePessoas !== comandaAtual.quantidadeSincronizada.pessoas ||
          comandaAtual.quantidadeCriancas !== comandaAtual.quantidadeSincronizada.criancas)
      if (quantidadePendente) continue

      try {
        await sincronizarFechamento(token, comanda)
      } catch (erro) {
        registrarLog("erro", "sincronizacao", `Modo Local: erro ao sincronizar fechamento da comanda ${comanda.idLocal.slice(0, 8)} — ${mensagemErro(erro)}`)
      }
    }

    const filaFinal = lerFila()
    const pendentesDepois = contarPendentes(filaFinal)
    if (pendentesDepois > 0) {
      // Progrediu (pendência caiu) mesmo sem zerar tudo — reseta o backoff,
      // é sinal de que a conexão/servidor tá respondendo de novo.
      tentativasSeguidasSemProgresso = pendentesDepois < pendentesAntes ? 0 : tentativasSeguidasSemProgresso + 1
      const atraso = Math.min(RETENTATIVA_BASE_MS * 2 ** tentativasSeguidasSemProgresso, RETENTATIVA_MAX_MS)
      retentativaAgendada = setTimeout(() => {
        sincronizarModoLocal().catch(() => {})
      }, atraso)
    } else {
      tentativasSeguidasSemProgresso = 0
    }
  } catch (erro) {
    // Rede de segurança final — nada dentro dos loops acima deveria deixar
    // escapar até aqui (cada um já tem seu próprio try/catch), mas se algo
    // inesperado escapar mesmo assim (ex: lerFila() falhar lendo o JSON),
    // melhor logar visível do que sumir sem rastro atrás do
    // `.catch(() => {})` que toda chamada externa já usa.
    registrarLog("erro", "sincronizacao", `Modo Local: erro inesperado na sincronização — ${mensagemErro(erro)}`)
  } finally {
    sincronizando = false
    if (sincronizarDeNovo) {
      sincronizarDeNovo = false
      sincronizarModoLocal().catch(() => {})
    }
  }
}
