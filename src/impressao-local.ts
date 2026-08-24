// Imprime o pedido do Modo Local NA HORA, direto no PC do restaurante, sem
// esperar sincronizar com o Supabase — resolve o problema de a cozinha
// ficar "cega" durante uma queda de internet (antes, o pedido só imprimia
// depois que a conexão voltasse e o motor de impressão online enxergasse
// ele no banco). Reaproveita montarComanda/enviarComanda, que já existiam
// pro fluxo online.
//
// Simplificação assumida: manda o tíquete completo pra TODAS as
// impressoras do tipo "restaurante" configuradas (não faz o recorte por
// setor que o fluxo online faz em pedido-setor-impressao.sql) — no caso
// comum de 1 impressora só, não faz diferença nenhuma; num restaurante com
// múltiplos setores, ainda garante que a cozinha recebe o pedido, só não
// filtra por setor durante a janela offline.
import { lerConfig, impressoraCompleta } from "./config"
import { lerFila, marcarPedidoImpressoLocalmente, type PedidoLocal } from "./fila-local"
import { montarComanda, type PedidoParaImprimir } from "./escpos"
import { enviarComanda } from "./polling"
import { registrarLog } from "./logger"

function calcularValorTotal(pedido: PedidoLocal): number {
  const fila = lerFila()
  let total = 0
  for (const item of pedido.itens) {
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

function montarTiquete(pedido: PedidoLocal): Buffer {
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
    valor_total: calcularValorTotal(pedido),
    criado_em: pedido.criadoEm,
    itens: pedido.itens.map((item) => ({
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
    setor_nome: null,
    ticket_completo: true,
  }

  return montarComanda(
    { nome: config.nomeRestaurante, endereco: config.enderecoRestaurante || null, telefone: config.telefoneRestaurante || null },
    pedidoParaImprimir,
  )
}

// Só considera sucesso se TODAS as impressoras de restaurante configuradas
// receberam o tíquete — sucesso parcial ainda marca como falha, pra não
// impedir o motor online (rede de segurança) de tentar de novo quando a
// internet voltar.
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

  try {
    const tiquete = montarTiquete(pedido)
    for (const impressora of impressorasRestaurante) {
      await enviarComanda(impressora, tiquete)
    }
    marcarPedidoImpressoLocalmente(pedido.idLocal)
    registrarLog("info", "impressao", `Modo Local: pedido impresso na hora (offline-first), mesa ${pedido.comandaIdLocal.slice(0, 8)}.`)
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : "Falha ao imprimir"
    registrarLog("erro", "impressao", `Modo Local: falha ao imprimir na hora — ${mensagem}. Motor online vai tentar de novo quando a internet voltar.`)
  }
}
