import { lerConfig, impressoraCompleta, type ConfigAgente, type ConfigImpressora } from "./config"
import {
  montarComanda,
  montarCupomCodigoComanda,
  montarTiqueteMototaxi,
  type CodigoComandaParaImprimir,
  type DadosRestauranteImpressao,
  type PedidoParaImprimir,
} from "./escpos"
import { enviarParaImpressora } from "./impressora"
import { enviarParaImpressoraUsb } from "./impressoraUsb"
import { conferirDepoisDeImprimir } from "./vigia-impressora"
import { supabase } from "./supabase"
import { registrarLog } from "./logger"

// Base do site — mesma convenção de login-agente.ts (URL_LOGIN). Usada só
// pra montar o link do QR code do tíquete de mototáxi.
const URL_SITE = "https://nosso.food"

interface PedidoMototaxi {
  pedido_id: string
  restaurante_nome: string
  restaurante_endereco: string | null
  restaurante_telefone: string | null
  cliente_nome: string | null
  bairro_nome: string | null
  endereco: string | null
  numero: string | null
  referencia: string | null
  forma_pagamento: string
  valor_total: number
  criado_em: string
  codigo_confirmacao_entrega: string | null
}

export type StatusAgente = "ocioso" | "imprimindo" | "erro" | "sem-config"

// 1 entrada por impressora configurada — o tray/janela agrega isso num
// status só (pior status entre todas), mas cada impressora tem o dela.
export type StatusPorImpressora = Record<string, { status: StatusAgente; detalhe?: string }>

interface Callbacks {
  onStatus?: (status: StatusPorImpressora) => void
}

const INTERVALO_MS = 5000

let rodando = false

export function iniciarPolling(callbacks: Callbacks = {}): void {
  if (rodando) return
  rodando = true
  loop(callbacks)
}

export function pararPolling(): void {
  rodando = false
}

async function loop(callbacks: Callbacks): Promise<void> {
  while (rodando) {
    await processarUmaRodada(callbacks)
    await esperar(INTERVALO_MS)
  }
}

// Aviso de tempo real (tempo-real.ts) chegou: corta a espera e roda a
// próxima rodada já. Se chegar no meio de uma rodada, marca pra não esperar
// depois dela — senão o pedido que gerou o aviso só sairia 5s depois.
let acordarEspera: (() => void) | null = null
let acordarPendente = false

export function acordarPolling(): void {
  if (acordarEspera) acordarEspera()
  else acordarPendente = true
}

function esperar(ms: number): Promise<void> {
  if (acordarPendente) {
    acordarPendente = false
    return Promise.resolve()
  }
  return new Promise((resolver) => {
    const id = setTimeout(fim, ms)
    function fim() {
      clearTimeout(id)
      acordarEspera = null
      resolver()
    }
    acordarEspera = fim
  })
}

// Melhor esforço, igual o heartbeat — reportar a falha não pode gerar uma
// segunda falha que trave o agente.
function registrarErroServidor(token: string, mensagem: string): void {
  supabase.rpc("registrar_erro_impressao", { p_token: token, p_mensagem: mensagem }).then(
    () => {},
    () => {},
  )
}

export async function enviarComanda(impressora: ConfigImpressora, comanda: Buffer): Promise<void> {
  if (impressora.tipoConexao === "usb") {
    await enviarParaImpressoraUsb(comanda, impressora.id)
    // Windows aceitar na fila não é papel saindo — confere daqui a pouco.
    conferirDepoisDeImprimir(impressora)
    return
  }
  await enviarParaImpressora(impressora.impressoraHost, impressora.impressoraPorta, comanda)
}

// Processa UMA impressora — sequencial em relação às outras (rodada só
// avança pra próxima impressora depois que essa termina), simplicidade de
// v1, dado que 5s de intervalo já dá folga de sobra pro volume esperado.
// `aoComecarImprimir` é só pra feedback visual imediato (tray) — o status
// final da rodada é sempre o valor de retorno, esse callback é só o estado
// transitório "imprimindo agora".
// Fila do ponto de mototáxi — mesmo formato de resultado que
// processarImpressora, mas consulta pedidos_prontos_mototaxi (agrega
// pedidos de TODOS os restaurantes que apontam pra esse ponto) e imprime
// o tíquete de entrega (montarTiqueteMototaxi) em vez da comanda normal.
// Sem heartbeat próprio — o ponto não tem tela de "última vez visto" no
// admin ainda, não vale a pena criar RPC só pra isso agora.
async function processarImpressoraMototaxi(
  impressora: ConfigImpressora,
  aoComecarImprimir: () => void,
): Promise<{ status: StatusAgente; detalhe?: string }> {
  const { data, error } = await supabase.rpc("pedidos_prontos_mototaxi", { p_token: impressora.token })

  if (error) {
    return { status: "erro", detalhe: error.message }
  }

  const pedidos = (data ?? []) as PedidoMototaxi[]
  if (pedidos.length === 0) {
    return { status: "ocioso" }
  }

  for (const pedido of pedidos) {
    try {
      aoComecarImprimir()
      const tiquete = montarTiqueteMototaxi(
        { nome: pedido.restaurante_nome, endereco: pedido.restaurante_endereco, telefone: pedido.restaurante_telefone },
        {
          pedido_id: pedido.pedido_id,
          cliente_nome: pedido.cliente_nome,
          bairro_nome: pedido.bairro_nome,
          endereco: pedido.endereco,
          numero: pedido.numero,
          referencia: pedido.referencia,
          forma_pagamento: pedido.forma_pagamento,
          valor_total: pedido.valor_total,
          criado_em: pedido.criado_em,
        },
        `${URL_SITE}/entrega/${pedido.pedido_id}`,
      )
      await enviarComanda(impressora, tiquete)

      const { error: erroMarcar } = await supabase.rpc("marcar_pedido_impresso_mototaxi", {
        p_pedido_id: pedido.pedido_id,
        p_token: impressora.token,
      })
      if (erroMarcar) {
        const mensagem = `Impresso mas não confirmado: ${erroMarcar.message}`
        registrarErroServidor(impressora.token, mensagem)
        return { status: "erro", detalhe: mensagem }
      }
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : "Falha ao imprimir"
      registrarErroServidor(impressora.token, mensagem)
      return { status: "erro", detalhe: mensagem }
    }
  }

  return { status: "ocioso" }
}

async function processarImpressora(
  config: ConfigAgente,
  impressora: ConfigImpressora,
  aoComecarImprimir: () => void,
): Promise<{ status: StatusAgente; detalhe?: string }> {
  if (!impressoraCompleta(impressora)) {
    return { status: "sem-config" }
  }

  if (impressora.tipoImpressora === "mototaxi") {
    return processarImpressoraMototaxi(impressora, aoComecarImprimir)
  }

  // Melhor esforço — se o heartbeat falhar (ex: sem internet momentânea),
  // não deve travar a rodada de impressão em si. A cada 30s, não a cada
  // rodada de 5s: o painel só considera offline depois de 2 min, e cada
  // chamada conta no egress do Supabase (~17 mil por dia por impressora).
  const agora = Date.now()
  if (agora - (ultimoHeartbeatPorImpressora.get(impressora.id) ?? 0) >= INTERVALO_HEARTBEAT_MS) {
    ultimoHeartbeatPorImpressora.set(impressora.id, agora)
    supabase.rpc("registrar_heartbeat_agente", { p_token: impressora.token }).then(
      () => {},
      () => ultimoHeartbeatPorImpressora.delete(impressora.id),
    )
  }

  const { data, error } = await supabase.rpc("pedidos_pendentes_impressao", { p_token: impressora.token })

  if (error) {
    return { status: "erro", detalhe: error.message }
  }

  const pedidos = (data ?? []) as PedidoParaImprimir[]

  // Imprime um de cada vez, em ordem — se um falhar, para a rodada dessa
  // impressora (não pula pro próximo) pra não embaralhar a ordem de
  // chegada na próxima tentativa. Só marca como impresso DEPOIS que o
  // envio pra impressora terminou sem erro — se o agente cair no meio, o
  // pedido continua pendente e é reimpresso na próxima rodada.
  for (const pedido of pedidos) {
    try {
      aoComecarImprimir()
      const comanda = montarComanda(
        {
          nome: config.nomeRestaurante,
          endereco: config.enderecoRestaurante || null,
          telefone: config.telefoneRestaurante || null,
        },
        pedido,
      )
      await enviarComanda(impressora, comanda)

      const { error: erroMarcar } = await supabase.rpc("marcar_pedido_impresso", {
        p_pedido_id: pedido.pedido_id,
        p_token: impressora.token,
      })
      if (erroMarcar) {
        const mensagem = `Impresso mas não confirmado: ${erroMarcar.message}`
        registrarErroServidor(impressora.token, mensagem)
        return { status: "erro", detalhe: mensagem }
      }
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : "Falha ao imprimir"
      registrarErroServidor(impressora.token, mensagem)
      return { status: "erro", detalhe: mensagem }
    }
  }

  return processarCodigosComanda(config, impressora, aoComecarImprimir)
}

// Cupons de código de comanda pendentes — cliente abriu a comanda pelo QR da
// mesa com confirmação de comanda ligada, e o garçom precisa do papel com o
// código pra levar até a mesa. O servidor só devolve isso pra o setor
// principal (evita uma cópia por impressora), então aqui não tem filtro de
// setor. Mesma invariante da comanda: só marca impresso DEPOIS do envio
// físico ter sucesso; para a rodada no primeiro erro.
async function processarCodigosComanda(
  config: ConfigAgente,
  impressora: ConfigImpressora,
  aoComecarImprimir: () => void,
): Promise<{ status: StatusAgente; detalhe?: string }> {
  const { data, error } = await supabase.rpc("comandas_codigo_pendente_impressao", { p_token: impressora.token })

  if (error) {
    return { status: "erro", detalhe: error.message }
  }

  const codigos = (data ?? []) as CodigoComandaParaImprimir[]
  if (codigos.length === 0) {
    return { status: "ocioso" }
  }

  for (const codigo of codigos) {
    try {
      aoComecarImprimir()
      const cupom = montarCupomCodigoComanda({ nome: config.nomeRestaurante }, codigo)
      await enviarComanda(impressora, cupom)

      const { error: erroMarcar } = await supabase.rpc("marcar_codigo_comanda_impresso", {
        p_comanda_id: codigo.comanda_id,
        p_token: impressora.token,
      })
      if (erroMarcar) {
        const mensagem = `Código impresso mas não confirmado: ${erroMarcar.message}`
        registrarErroServidor(impressora.token, mensagem)
        return { status: "erro", detalhe: mensagem }
      }
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : "Falha ao imprimir código"
      registrarErroServidor(impressora.token, mensagem)
      return { status: "erro", detalhe: mensagem }
    }
  }

  return { status: "ocioso" }
}

// Só o status da última rodada de cada impressora — usado pra só logar
// TRANSIÇÕES de estado (entrou em erro / voltou do erro), não repetir o
// mesmo log a cada 5s enquanto o problema persiste (o arquivo de log
// ficaria ilegível de tão repetitivo).
const ultimoStatusPorImpressora: StatusPorImpressora = {}
const INTERVALO_HEARTBEAT_MS = 30_000
const ultimoHeartbeatPorImpressora = new Map<string, number>()

function logarTransicaoDeStatus(impressora: ConfigImpressora, novo: { status: StatusAgente; detalhe?: string }): void {
  const anterior = ultimoStatusPorImpressora[impressora.id]?.status
  if (anterior === novo.status) return
  if (novo.status === "erro") {
    registrarLog("erro", "impressao", `${impressora.nome || "Impressora"}: ${novo.detalhe ?? "falha ao imprimir"}`)
  } else if (anterior === "erro") {
    registrarLog("info", "impressao", `${impressora.nome || "Impressora"}: voltou a funcionar normalmente`)
  }
}

async function processarUmaRodada(callbacks: Callbacks): Promise<void> {
  const config = lerConfig()
  if (config.impressoras.length === 0) {
    callbacks.onStatus?.({ "": { status: "sem-config" } })
    return
  }

  const resultado: StatusPorImpressora = {}
  for (const impressora of config.impressoras) {
    resultado[impressora.id] = await processarImpressora(config, impressora, () => {
      callbacks.onStatus?.({ ...resultado, [impressora.id]: { status: "imprimindo" } })
    })
    logarTransicaoDeStatus(impressora, resultado[impressora.id])
    ultimoStatusPorImpressora[impressora.id] = resultado[impressora.id]
  }
  callbacks.onStatus?.(resultado)
}

const PEDIDO_TESTE: Omit<PedidoParaImprimir, "criado_em" | "setor_nome" | "ticket_completo"> = {
  pedido_id: "00000000-0000-0000-0000-000000000000",
  cliente_nome: "Cliente Teste",
  cliente_telefone: "(75) 90000-0000",
  bairro_nome: "Centro",
  endereco: "Rua de Teste",
  numero: "123",
  referencia: "Perto da praça",
  tipo_entrega: "entrega",
  forma_pagamento: "pix",
  troco_para: null,
  valor_total: 25.9,
  mesa_nome: null,
  comanda_cliente: null,
  itens: [
    {
      nome: "X-Burger",
      quantidade: 2,
      observacao: "Sem cebola",
      opcionais: [{ grupoNome: "Adicionais", opcoes: [{ nome: "Bacon", preco: 5 }] }],
    },
    { nome: "Refrigerante Lata", quantidade: 1, observacao: null, opcionais: [] },
  ],
}

export async function imprimirTeste(config: ConfigAgente, impressora: ConfigImpressora): Promise<void> {
  const comanda = montarComanda(
    {
      nome: config.nomeRestaurante || "Impressão de teste",
      endereco: config.enderecoRestaurante || null,
      telefone: config.telefoneRestaurante || null,
    },
    { ...PEDIDO_TESTE, criado_em: new Date().toISOString(), setor_nome: impressora.nome || null, ticket_completo: true },
  )
  await enviarComanda(impressora, comanda)
}

// Busca nome/endereço/telefone do restaurante direto do banco a partir do
// token — evita depender de digitação manual (e erro de digitação) a cada
// instalação nova, já que o token sozinho já identifica o restaurante.
export async function buscarDadosRestaurante(token: string): Promise<DadosRestauranteImpressao | null> {
  if (!token) return null
  const { data, error } = await supabase.rpc("dados_restaurante_por_token", { p_token: token })
  if (error || !data || data.length === 0) return null
  const linha = data[0] as { nome: string; endereco: string | null; telefone: string | null; setor_nome: string | null }
  return { nome: linha.nome, endereco: linha.endereco, telefone: linha.telefone, setorNome: linha.setor_nome }
}

// Mesma ideia de buscarDadosRestaurante, mas pro token de ponto de
// mototáxi — só pra mostrar "achou o ponto tal" na tela ao colar o token,
// não alimenta o cabeçalho de nenhuma comanda (o tíquete de mototáxi
// mostra o nome do RESTAURANTE de cada pedido, que vem junto na resposta
// de pedidos_prontos_mototaxi, não o nome do ponto).
export async function buscarDadosPontoMototaxi(token: string): Promise<{ nome: string; cidade: string } | null> {
  if (!token) return null
  const { data, error } = await supabase.rpc("dados_ponto_mototaxi_por_token", { p_token: token })
  if (error || !data || data.length === 0) return null
  return data[0] as { nome: string; cidade: string }
}

// Descobre sozinho se um token colado é de restaurante ou de ponto de
// mototáxi — um token só existe numa das duas tabelas, nunca nas duas, então
// não precisa perguntar isso na tela (evita confundir quem tá instalando).
// null = token ainda não reconhecido (em branco, incompleto, ou errado).
// "nao-encontrado" (token confirmadamente não existe mais em lugar nenhum)
// e "erro" (falha de rede/RPC, sem confirmar nada) precisam ser valores
// DIFERENTES — achado ao construir a limpeza automática de impressora
// apagada no painel: se os dois caírem no mesmo "não achei", uma internet
// instável na hora de sincronizar apagaria impressora configurada certa só
// por causa da falha transitória, não porque ela realmente sumiu do painel.
export async function detectarTipoImpressora(
  token: string,
): Promise<"restaurante" | "mototaxi" | "nao-encontrado" | "erro"> {
  if (!token) return "nao-encontrado"
  const { data, error } = await supabase.rpc("tipo_impressora_do_token", { p_token: token })
  if (error) return "erro"
  if (!data) return "nao-encontrado"
  return data as "restaurante" | "mototaxi"
}

// Dado o token de QUALQUER impressora já configurada nesse restaurante,
// devolve a lista COMPLETA de impressoras (setores_impressao) daquele
// restaurante — usado por "Sincronizar com o painel" pra trazer impressora
// nova criada no site que o agente ainda não conhece (a metade que faltava:
// detectarTipoImpressora só sabia dizer "esse token específico ainda
// existe?", nunca "quais OUTRAS impressoras esse restaurante tem?").
export async function listarImpressorasDoRestaurante(token: string): Promise<{ id: string; nome: string; token: string }[]> {
  if (!token) return []
  const { data, error } = await supabase.rpc("listar_impressoras_do_restaurante", { p_token: token })
  if (error) {
    // Registra em vez de engolir — sem isso, uma falha aqui (RPC ainda não
    // aplicada, erro de rede, etc.) fica indistinguível de "não tinha
    // impressora nova nenhuma pra trazer", impossível de diagnosticar.
    registrarLog("aviso", "sistema", `Não deu pra buscar a lista de impressoras do painel — ${error.message}`)
    return []
  }
  return (data ?? []) as { id: string; nome: string; token: string }[]
}
