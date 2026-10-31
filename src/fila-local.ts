import { existsSync, readFileSync, renameSync, writeFileSync } from "fs"
import { join } from "path"
import { app } from "electron"
import { randomUUID } from "crypto"
import { EventEmitter } from "events"
import { registrarLog } from "./logger"

export interface OpcaoCache {
  id: string
  nome: string
  preco: number
}

export interface GrupoOpcionaisCache {
  id: string
  nome: string
  tipo: "unica" | "multipla"
  obrigatorio: boolean
  opcoes: OpcaoCache[]
}

export interface ItemCardapioCache {
  id: string
  nome: string
  descricao: string
  preco: number
  categoriaId: string
  gruposOpcionaisIds: string[]
}

export interface CategoriaCache {
  id: string
  nome: string
}

export interface MesaCache {
  id: string
  nome: string
}

// Pedido que já existia no servidor ANTES dessa comanda entrar no cache do
// Modo Local — preserva id/status REAIS (não id_local, essa linha nunca
// passou por aqui). Dá pra AVANÇAR status e CANCELAR por aqui mesmo assim,
// endereçando pelo id real (ver StatusExternoLocal/CancelamentoExternoLocal
// abaixo e as RPCs *_existente_local) — achado real testando: sem isso, um
// pedido que já estava em andamento na hora que a internet caiu ficava
// travado (nem avançar, nem cancelar) até a conexão voltar, justo no
// momento em que mais precisava funcionar offline.
export interface PedidoExistenteCache {
  id: string
  // id_local do pedido no servidor, só quando ele foi criado pelo próprio
  // Modo Local (null se veio do painel online/outro canal) — usado pra
  // reconciliar sem contar em dobro: um pedido que o próprio Modo Local
  // lançou já aparece via fila.pedidos, então é descartado daqui na hora
  // de juntar os dois.
  idLocal: string | null
  status: StatusPreparoPedidoLocal | "aguardando_pagamento"
  criadoEm: string
  itens: ItemPedidoLocal[]
}

export interface ComandaAbertaCache {
  id: string
  mesaId: string
  nomeCliente: string | null
  quantidadePessoas: number
  quantidadeCriancas: number
  // Soma dos pedidos que já existiam no servidor ANTES da queda — o Modo
  // Local precisa disso pra calcular o total de fechamento certo (não só o
  // que ele mesmo lançou offline).
  valorItensExistente: number
  // Pagamento (parcial ou total) já registrado ONLINE antes da queda —
  // achado real: fechar_comanda_local cobrava o total INTEIRO de novo,
  // ignorando isso (dobrava o valor no caixa quando o cliente já tinha
  // pago parte da conta online e a internet caiu antes do resto).
  valorJaPago: number
  // Itemização de verdade (com status real de cada um) desses mesmos
  // pedidos pré-existentes — sem isso o garçom via só o valor total da
  // comanda, sem enxergar QUAIS itens já tinham sido lançados, e a cozinha
  // perdia visibilidade de pedido já em preparo assim que a internet caía
  // (achado real testando: pedido em andamento no Kanban online "sumia" no
  // Modo Local).
  pedidosExistentes: PedidoExistenteCache[]
}

// Taxa de serviço/couvert/brinquedoteca do restaurante — sem isso em cache,
// o Modo Local não tem como calcular o total de fechamento certo offline.
export interface ConfiguracaoFechamento {
  couvertAtivo: boolean
  couvertValor: number
  brinquedotecaAtiva: boolean
  brinquedotecaValor: number
  taxaServicoAtiva: boolean
}

const CONFIGURACAO_FECHAMENTO_VAZIA: ConfiguracaoFechamento = {
  couvertAtivo: false,
  couvertValor: 0,
  brinquedotecaAtiva: false,
  brinquedotecaValor: 0,
  taxaServicoAtiva: false,
}

export interface CardapioCache {
  atualizadoEm: string | null
  categorias: CategoriaCache[]
  itensCardapio: ItemCardapioCache[]
  gruposOpcionais: GrupoOpcionaisCache[]
  mesas: MesaCache[]
  // Comandas já abertas ANTES do agente montar a fila local — o garçom
  // enxerga elas como "abertas" mesmo sem terem sido abertas pelo Modo
  // Local. Some daqui assim que uma ComandaLocal com o mesmo idReal existir.
  comandasAbertas: ComandaAbertaCache[]
  // Último valor conhecido de "mesas abertas" vindo do servidor — só serve
  // de ponto de partida; se o dono mexer no interruptor local (ajusteLoja
  // abaixo), o valor local é que manda até sincronizar.
  mesaAberta: boolean
  configuracaoFechamento: ConfiguracaoFechamento
}

export type StatusSincronizacao = "pendente" | "sincronizado" | "falhou"

// Acompanhamento de cozinha (kanban local) — mesmos valores/ordem do
// StatusPedido online pra mesa (recebido → preparando → saiu_entrega,
// rotulado "Pronto" pra mesa → finalizado), assim o push de sincronização
// escreve direto na coluna `pedidos.status` sem precisar traduzir nada.
export type StatusPreparoPedidoLocal = "recebido" | "preparando" | "saiu_entrega" | "finalizado"

export const PROXIMO_STATUS_PREPARO_LOCAL: Record<StatusPreparoPedidoLocal, StatusPreparoPedidoLocal | null> = {
  recebido: "preparando",
  preparando: "saiu_entrega",
  saiu_entrega: "finalizado",
  finalizado: null,
}

export interface ItemPedidoLocal {
  itemCardapioId: string
  nome: string
  quantidade: number
  observacao: string
  opcionaisSelecionados: { grupoNome: string; opcoes: OpcaoCache[] }[]
}

// Fechamento pedido pelo garçom, ainda não confirmado pelo servidor — fica
// junto da comanda porque só faz sentido 1 fechamento por comanda por vez.
export interface FechamentoLocal {
  formaPagamento: "dinheiro" | "pix" | "cartao"
  taxaServicoAceita: boolean
  desconto: number
  criadoEm: string
  status: StatusSincronizacao
  erroSincronizacao: string | null
  // Quem fechou — digitado uma vez no aparelho (não é login de verdade,
  // não tem como validar). Só pra acompanhamento no Kanban/mesa, não
  // sincroniza pro servidor (não existe coluna pra isso online ainda).
  nomeGarcom: string | null
}

export interface ComandaLocal {
  idLocal: string
  idReal: string | null
  mesaId: string
  nomeCliente: string | null
  quantidadePessoas: number
  quantidadeCriancas: number
  // null = comanda ainda não confirmada pelo servidor (abrir_comanda_local
  // vai mandar quantidadePessoas/quantidadeCriancas ATUAIS nessa primeira
  // vez, não precisa de rastreamento extra). Depois de confirmada uma vez,
  // abrir_comanda_local NÃO atualiza mais esses valores em retry (só
  // devolve o que já existe) — se o grupo mudar de tamanho depois disso
  // (mais gente sentou, criança foi embora), precisa de uma sincronização
  // própria (atualizar_quantidade_comanda_local). Snapshot do que o
  // servidor já confirmou, pra saber se há mudança local pendente.
  quantidadeSincronizada: { pessoas: number; criancas: number } | null
  // Total que já existia no servidor quando essa comanda entrou no cache
  // (0 pra comanda aberta do zero pelo próprio Modo Local, sem histórico
  // anterior) — necessário pra calcular o fechamento certo offline.
  valorItensExistente: number
  // Pagamento já registrado online antes da queda — ver ComandaAbertaCache.
  valorJaPago: number
  // Pedidos pré-existentes (com id/status reais), capturados no momento em
  // que essa comanda foi espelhada localmente
  // (ComandaAbertaCache.pedidosExistentes) — congelado aqui porque, uma vez
  // espelhada, o cache de comandasAbertas não é mais consultado pra essa
  // comanda (ver estadoAtualParaUi/kanbanLocalParaUi).
  pedidosExistentes: PedidoExistenteCache[]
  criadaEm: string
  status: StatusSincronizacao
  erroSincronizacao: string | null
  fechamento: FechamentoLocal | null
  // Quem abriu — mesmo espírito de FechamentoLocal.nomeGarcom, só local.
  nomeGarcomAbertura: string | null
}

// Cancelamento de um pedido (rodada) já lançado — pedido pedido pelo
// garçom quando tocou errado num item e o pedido já foi enviado/impresso
// (não dá pra desfazer o papel, mas dá pra avisar a cozinha e tirar da
// conta). Mesmo padrão do FechamentoLocal: fica junto do pedido porque só
// faz sentido 1 cancelamento por pedido por vez.
export interface CancelamentoLocal {
  motivo: string
  criadoEm: string
  status: StatusSincronizacao
  erroSincronizacao: string | null
}

export interface PedidoLocal {
  idLocal: string
  comandaIdLocal: string
  itens: ItemPedidoLocal[]
  criadoEm: string
  status: StatusSincronizacao
  erroSincronizacao: string | null
  // Quem lançou — digitado uma vez no aparelho (não é login de verdade,
  // não valida contra colaborador nenhum, é só pra acompanhamento no
  // Kanban e no tíquete impresso). Sincroniza pra uma coluna própria
  // (pedidos.nome_garcom_local), separada de dispositivo_local_id (que já
  // identifica o AGENTE, não a PESSOA).
  nomeGarcom: string | null
  // Pedido cancelado pelo garçom (motivo obrigatório, mesmo espírito do
  // cancelamento online) — pedido cancelado some do Kanban e da lista de
  // itens da comanda (não entra mais na conta), mas o registro em si fica
  // guardado aqui até confirmar a nuvem.
  cancelamento: CancelamentoLocal | null
  // Tokens de setor (ConfigImpressora.token — mesmo token de
  // setores_impressao) cuja impressão LOCAL (na hora, antes de sincronizar)
  // já deu certo — usado pra avisar o servidor (criar_pedido_mesa_local)
  // exatamente quais setores não precisam imprimir de novo quando esse
  // pedido sincronizar. Antes disso era um boolean único pra "todas as
  // impressoras" — se UMA falhasse, o pedido inteiro ficava marcado como
  // não impresso e o motor online reimprimia em TODAS de novo, duplicando
  // cupom nas que já tinham funcionado. Vazio = nenhuma imprimiu ainda,
  // nesse caso o motor de impressão online continua sendo a rede de
  // segurança normal (pra todos os setores).
  setoresImpressosLocalmente: string[]
  // Nome das impressoras que FALHARAM na tentativa de impressão imediata
  // (offline-first) — antes disso uma falha de impressora durante a queda
  // era completamente muda: ninguém (garçom, cozinha, dono) tinha como
  // saber que um pedido não saiu no papel. Aparece como alerta visível no
  // Kanban local. Vazio = nenhuma falhou (ou impressão ainda não tentada).
  impressaoFalhas: string[]
  // Status de preparo visto pela cozinha/garçom NESTE dispositivo, avançado
  // manualmente pelo Kanban local — existe pra dar visibilidade de
  // acompanhamento de pedido mesmo sem internet (gap real: antes do Kanban
  // local, não tinha NENHUM jeito de ver pedido pendente/preparando durante
  // uma queda, só a impressão do tíquete).
  statusPreparo: StatusPreparoPedidoLocal
  // Último valor de statusPreparo que o servidor já confirmou — enquanto
  // diferente de statusPreparo, o motor de sincronização sabe que precisa
  // empurrar a mudança pra nuvem.
  statusPreparoSincronizado: StatusPreparoPedidoLocal
}

// Interruptor "mesas abertas" — só existe 1 valor por restaurante (não é
// uma lista como comanda/pedido), então o ajuste local é só "qual o último
// valor que o dono escolheu aqui, e isso já chegou no servidor?".
export interface AjusteLojaLocal {
  mesaAberta: boolean
  status: StatusSincronizacao
  erroSincronizacao: string | null
  atualizadoEm: string
}

// Avanço de status pedido pelo garçom/cozinha NUM PEDIDO QUE JÁ EXISTIA no
// servidor antes da queda (PedidoExistenteCache, somenteLeitura no Kanban)
// — sem isso, um pedido já em andamento na hora que a internet caiu ficava
// travado pra sempre sem jeito de marcar como pronto/finalizado
// offline, só reimprimir. Endereça pelo id REAL do pedido (não id_local,
// esse pedido nunca passou pela criação local) — RPC própria
// (atualizar_status_pedido_existente_local) faz a mesma checagem
// forward-only.
export interface StatusExternoLocal {
  pedidoId: string
  // Comanda dona desse pedido (idLocal) — precisa disso pra fazer o
  // fechamento ESPERAR essa sincronização terminar antes de fechar a
  // comanda, mesmo espírito de fila.pedidos com comandaIdLocal.
  comandaIdLocal: string
  statusPreparo: StatusPreparoPedidoLocal
  statusPreparoSincronizado: StatusPreparoPedidoLocal
}

// Cancelamento de um pedido que já existia no servidor antes da queda —
// mesmo espírito de CancelamentoLocal, só que endereçado pelo id REAL do
// pedido (RPC própria, cancelar_pedido_existente_local). Achado real
// testando: cliente pede pra cancelar um item que o garçom já tinha
// anotado ANTES da internet cair — sem isso não tinha jeito nenhum de
// cancelar esse item offline, só esperar a conexão voltar (correndo o
// risco real de a cozinha preparar/servir um item que o cliente não quer
// mais, só porque a internet escolheu cair naquela hora).
export interface CancelamentoExternoLocal {
  pedidoId: string
  comandaIdLocal: string
  motivo: string
  criadoEm: string
  status: StatusSincronizacao
  erroSincronizacao: string | null
}

// Setor de cada impressora configurada nesse agente (chave = token da
// impressora), pra imprimir igual ao online mesmo sem internet: a principal
// recebe o pedido inteiro, cada setor só as categorias dele.
export interface SetorImpressaoCache {
  nome: string
  padrao: boolean
  multiplos: boolean
  categoriaIds: string[]
  // Opção do restaurante: a principal recebe só o que não vai pra outra
  // impressora (categoriasDeOutras = vinculadas a alguma não-principal).
  principalSoSobra?: boolean
  categoriasDeOutras?: string[]
}

export interface FilaLocal {
  setoresImpressao: Record<string, SetorImpressaoCache>
  cardapio: CardapioCache
  comandas: ComandaLocal[]
  pedidos: PedidoLocal[]
  statusExternos: StatusExternoLocal[]
  cancelamentosExternos: CancelamentoExternoLocal[]
  ajusteLoja: AjusteLojaLocal | null
}

const CARDAPIO_VAZIO: CardapioCache = {
  atualizadoEm: null,
  categorias: [],
  itensCardapio: [],
  gruposOpcionais: [],
  mesas: [],
  comandasAbertas: [],
  mesaAberta: true,
  configuracaoFechamento: CONFIGURACAO_FECHAMENTO_VAZIA,
}

const FILA_VAZIA: FilaLocal = {
  setoresImpressao: {},
  cardapio: CARDAPIO_VAZIO,
  comandas: [],
  pedidos: [],
  statusExternos: [],
  cancelamentosExternos: [],
  ajusteLoja: null,
}

function caminhoFila(): string {
  return join(app.getPath("userData"), "fila-local.json")
}

export function lerFila(): FilaLocal {
  const caminho = caminhoFila()
  if (!existsSync(caminho)) return structuredClone(FILA_VAZIA)
  try {
    return { ...structuredClone(FILA_VAZIA), ...JSON.parse(readFileSync(caminho, "utf-8")) }
  } catch {
    return structuredClone(FILA_VAZIA)
  }
}

// Grava em .tmp e renomeia por cima do arquivo final — troca atômica do
// SO, então uma queda de energia no meio da gravação nunca deixa o arquivo
// pela metade (PC de restaurante desliga na tomada com frequência).
// Toda gravação da fila = algo que as telas do garçom/cozinha mostram pode
// ter mudado. servidor-local.ts escuta isso e avisa os celulares na hora
// (em vez de esperarem o poll de 5s). EventEmitter em vez de importar o
// servidor daqui pra não criar import circular.
export const avisosFila = new EventEmitter()

export function salvarFila(fila: FilaLocal): void {
  const caminho = caminhoFila()
  const tmp = `${caminho}.tmp`
  writeFileSync(tmp, JSON.stringify(fila, null, 2), "utf-8")
  renameSync(tmp, caminho)
  avisosFila.emit("mudou")
}

export function salvarSetoresImpressao(setores: Record<string, SetorImpressaoCache>): void {
  const fila = lerFila()
  fila.setoresImpressao = setores
  salvarFila(fila)
}

export function gerarIdLocal(): string {
  return randomUUID()
}

// O que já estava confirmado no servidor ANTES de pedir a lista. Só o que está
// aqui pode ser dado como fechado/cancelado por faltar na resposta: o que
// sincronizou enquanto a resposta vinha ainda não aparece nela. Achado real:
// na volta da internet o cache e a sincronização rodam juntos, e uma comanda
// aberta offline era dada como "fechada no painel" e sumia sem o pagamento
// chegar à nuvem.
export interface ConfirmadosAntes {
  comandas: Set<string>
  pedidos: Set<string>
}

export function confirmadosNoServidor(): ConfirmadosAntes {
  const fila = lerFila()
  return {
    comandas: new Set(fila.comandas.flatMap((c) => (c.idReal ? [c.idReal] : []))),
    pedidos: new Set(fila.pedidos.filter((p) => p.status === "sincronizado").map((p) => p.idLocal)),
  }
}

export function atualizarCardapioCache(cardapio: Omit<CardapioCache, "atualizadoEm">, confirmadosAntes: ConfirmadosAntes): void {
  const fila = lerFila()
  fila.cardapio = { ...cardapio, atualizadoEm: new Date().toISOString() }

  // Reconciliação com a verdade do servidor — achado revisando um caso
  // real: uma comanda aberta pelo próprio Modo Local (fila.comandas, com
  // idReal já confirmado) só sai da tela de mesas quando o PRÓPRIO Modo
  // Local manda fechá-la (fechamento.status === "sincronizado"). Se ela foi
  // fechada por qualquer outro caminho — painel online, outro aparelho,
  // migração de mesa — o Modo Local nunca fica sabendo, e ela vira um
  // "fantasma" mostrando mesa ocupada com valor antigo pra sempre. A lista
  // de comandas_abertas que acabou de chegar É a verdade atual do servidor:
  // qualquer comanda local com idReal que não está mais nela já fechou lá,
  // então trata como fechada aqui também.
  const idsAindaAbertosNoServidor = new Set(cardapio.comandasAbertas.map((c) => c.id))
  let mudou = false
  for (const c of fila.comandas) {
    if (!c.idReal) continue
    if (c.fechamento?.status === "sincronizado") continue
    if (idsAindaAbertosNoServidor.has(c.idReal)) continue
    if (!confirmadosAntes.comandas.has(c.idReal)) continue
    c.fechamento = {
      formaPagamento: c.fechamento?.formaPagamento ?? "dinheiro",
      taxaServicoAceita: c.fechamento?.taxaServicoAceita ?? true,
      desconto: c.fechamento?.desconto ?? 0,
      criadoEm: c.fechamento?.criadoEm ?? new Date().toISOString(),
      status: "sincronizado",
      erroSincronizacao: null,
      nomeGarcom: c.fechamento?.nomeGarcom ?? null,
    }
    mudou = true
  }
  if (mudou) {
    registrarLog(
      "info",
      "modolocal",
      "Modo Local: uma ou mais comandas foram fechadas por outro caminho (painel online) — removidas da tela de mesas local.",
    )
  }

  // Mesma ideia, pra comanda que CONTINUA aberta: uma vez que o Modo Local
  // conhece uma comanda (idReal preenchido), ele nunca mais atualizava
  // mesaId/itens a partir do cache — só o que ele mesmo lançava depois
  // disso. Achado real: migração de mesa pelo painel online (mesa 2 -> 1)
  // não refletia aqui, e item lançado pelo painel numa comanda que o Modo
  // Local tinha aberto não aparecia. mesaId sempre pode vir do servidor
  // (Modo Local nunca migra mesa por conta própria, não tem escrita local
  // pra conflitar). pedidosExistentes é filtrado pra tirar o que o PRÓPRIO
  // Modo Local já lançou (por id_local) — esses já entram na conta via
  // fila.pedidos, incluir de novo aqui contaria em dobro.
  const freshPorIdReal = new Map(cardapio.comandasAbertas.map((c) => [c.id, c]))
  for (const c of fila.comandas) {
    if (!c.idReal) continue
    const fresco = freshPorIdReal.get(c.idReal)
    if (!fresco) continue
    c.mesaId = fresco.mesaId
    // nomeCliente não tem escrita local nenhuma (Modo Local nunca edita
    // isso depois de abrir a comanda) — sempre pode vir do servidor, mesmo
    // risco zero de conflito que mesaId.
    c.nomeCliente = fresco.nomeCliente
    // Pessoas/crianças JÁ tem escrita local própria
    // (atualizar_quantidade_comanda_local) — só pode vir do servidor
    // quando não há edição local pendente (quantidadeSincronizada bate com
    // o valor atual), senão um dono editando pelo painel bem na hora que o
    // garçom editou localmente apagaria a edição do garçom antes dela
    // sincronizar.
    const semEdicaoLocalPendente =
      !c.quantidadeSincronizada ||
      (c.quantidadeSincronizada.pessoas === c.quantidadePessoas && c.quantidadeSincronizada.criancas === c.quantidadeCriancas)
    if (semEdicaoLocalPendente) {
      c.quantidadePessoas = fresco.quantidadePessoas
      c.quantidadeCriancas = fresco.quantidadeCriancas
      c.quantidadeSincronizada = { pessoas: fresco.quantidadePessoas, criancas: fresco.quantidadeCriancas }
    }
    const idsLocaisConhecidos = new Set(fila.pedidos.filter((p) => p.comandaIdLocal === c.idLocal).map((p) => p.idLocal))
    const idsCanceladosExternamente = new Set(fila.cancelamentosExternos.map((cx) => cx.pedidoId))
    const pedidosDeFora = fresco.pedidosExistentes.filter(
      (p) => (!p.idLocal || !idsLocaisConhecidos.has(p.idLocal)) && !idsCanceladosExternamente.has(p.id),
    )
    c.pedidosExistentes = pedidosDeFora

    // Pedido que o PRÓPRIO Modo Local lançou e já sincronizou — mesmo
    // padrão: pedidos.status/pedido_itens são as MESMAS linhas que o
    // painel online lê/escreve, então qualquer mudança feita por lá (não
    // pelo Kanban/mesa local) nunca chegava até aqui. Cobre três casos
    // achados testando de verdade:
    // 1) status avançado pelo painel (ex: Kanban online) em vez do Kanban
    //    local;
    // 2) item removido/adicionado no pedido pelo painel (mesas-
    //    management.tsx "×" no item) — Modo Local nunca edita itens
    //    localmente depois de criar, então sempre pode vir do servidor,
    //    sem risco de sobrescrever edição local nenhuma;
    // 3) pedido cancelado por fora (ex: painel removeu o ÚLTIMO item, que
    //    cancela o pedido inteiro) — some de fresco.pedidosExistentes por
    //    completo (SQL já filtra status <> 'cancelado'), e sem isso o
    //    pedido ficava pendurado pra sempre no Kanban/mesa local.
    const pedidoServidorPorIdLocal = new Map(
      fresco.pedidosExistentes.filter((p): p is typeof p & { idLocal: string } => Boolean(p.idLocal)).map((p) => [p.idLocal, p]),
    )
    for (const p of fila.pedidos) {
      if (p.comandaIdLocal !== c.idLocal || p.cancelamento) continue
      const pedidoServidor = pedidoServidorPorIdLocal.get(p.idLocal)

      if (!pedidoServidor) {
        // Só considera "cancelado por fora" se já tínhamos certeza de que
        // esse pedido chegou a existir no servidor — senão um pedido AINDA
        // sincronizando (status "pendente"/"falhou") seria marcado
        // cancelado por engano só por ainda não aparecer no cache.
        if (p.status === "sincronizado" && confirmadosAntes.pedidos.has(p.idLocal)) {
          p.cancelamento = {
            motivo: "Cancelado por outro caminho (painel online)",
            criadoEm: new Date().toISOString(),
            status: "sincronizado",
            erroSincronizacao: null,
          }
        }
        continue
      }

      p.itens = pedidoServidor.itens

      if (p.statusPreparo === p.statusPreparoSincronizado) {
        // Só reconcilia status quando não há avanço local pendente ainda
        // não sincronizado — senão clonaria por cima um avanço que a
        // cozinha acabou de fazer aqui e ainda não chegou lá.
        const statusServidor = pedidoServidor.status
        if (statusServidor !== "aguardando_pagamento" && statusServidor !== p.statusPreparo) {
          p.statusPreparo = statusServidor
          p.statusPreparoSincronizado = statusServidor
        }
      }
    }
    // valorItensExistente não pode vir direto de fresco.valorItensExistente
    // (esse soma TODOS os pedidos da comanda no servidor, inclusive os que
    // o próprio Modo Local já lançou e sincronizou — que também entram na
    // conta de novo lá embaixo via fila.pedidos, contando em dobro). Só o
    // que veio "de fora" (pedidosDeFora, já filtrado) entra aqui.
    c.valorItensExistente = valorItens(pedidosDeFora.flatMap((p) => p.itens), cardapio)
    c.valorJaPago = fresco.valorJaPago
  }

  // Limpa avanço de status de pedido "somenteLeitura" (statusExternos) já
  // sincronizado E que o cache mais recente já confirma — sem isso o
  // arquivo cresceria pra sempre. Mantém quem ainda está pendente de
  // sincronizar, ou cuja comanda simplesmente não apareceu nessa leva do
  // cache (não custa nada guardar mais um pouco, o Kanban só usa isso como
  // prioridade sobre o cache quando ele existe).
  const statusFrescoPorPedidoId = new Map<string, string>()
  for (const c of cardapio.comandasAbertas) {
    for (const p of c.pedidosExistentes) statusFrescoPorPedidoId.set(p.id, p.status)
  }
  fila.statusExternos = fila.statusExternos.filter(
    (s) => s.statusPreparo !== s.statusPreparoSincronizado || statusFrescoPorPedidoId.get(s.pedidoId) !== s.statusPreparo,
  )

  // Mesma limpeza pra cancelamento de pedido externo — uma vez sincronizado,
  // a RPC já marca o pedido 'cancelado' no servidor, e o cache mais recente
  // já não traz mais esse id em pedidosExistentes (SQL filtra status <>
  // 'cancelado') — sinal seguro de que não precisa mais guardar aqui.
  fila.cancelamentosExternos = fila.cancelamentosExternos.filter(
    (c) => c.status !== "sincronizado" || statusFrescoPorPedidoId.has(c.pedidoId),
  )

  // Comanda fechada e confirmada pelo servidor há mais de 24h nunca mais
  // aparece em tela nenhuma do Modo Local (kanbanLocalParaUi já pula
  // comanda com fechamento via `if (comanda.fechamento) continue`) — mantê-
  // la aqui pra sempre só faz o arquivo crescer sem limite numa operação
  // real de meses (achado real: um único dia de teste intenso já deixou o
  // arquivo em ~100KB). As 24h de espera são só uma folga pra reimpressão
  // de conta/pedido logo depois de fechar (ex: papel emperrou) continuar
  // funcionando sem pressa — não tem nenhuma tela que precise de mais que
  // isso pra uma comanda que já fechou de verdade.
  const RETENCAO_COMANDA_FECHADA_MS = 24 * 60 * 60 * 1000
  const agora = Date.now()
  const idsComandasParaRemover = new Set(
    fila.comandas
      .filter((c) => c.fechamento?.status === "sincronizado" && agora - new Date(c.fechamento.criadoEm).getTime() > RETENCAO_COMANDA_FECHADA_MS)
      .map((c) => c.idLocal),
  )
  if (idsComandasParaRemover.size > 0) {
    fila.comandas = fila.comandas.filter((c) => !idsComandasParaRemover.has(c.idLocal))
    fila.pedidos = fila.pedidos.filter((p) => !idsComandasParaRemover.has(p.comandaIdLocal))
  }

  salvarFila(fila)
}

// Chamado quando o dono mexe no interruptor "Mesas abertas" na janela do
// agente — grava local imediatamente (a tela reflete na hora, mesmo sem
// internet) e fica marcado "pendente" até o sync engine confirmar no banco.
export function definirMesaAbertaLocal(mesaAberta: boolean): void {
  const fila = lerFila()
  fila.ajusteLoja = { mesaAberta, status: "pendente", erroSincronizacao: null, atualizadoEm: new Date().toISOString() }
  salvarFila(fila)
}

// Valor que a UI deve mostrar agora: prioriza o ajuste local só enquanto
// ele ainda não sincronizou (pendente ou falhou) — depois de confirmado
// pelo servidor, mesaAberta some da conta e volta a valer o último valor
// do cache (fila.cardapio.mesaAberta, atualizado a cada 5s). Achado do
// mesmo padrão dos outros campos: sem isso, uma vez que o dono mexesse
// nesse interruptor localmente UMA VEZ, o agente nunca mais olhava pro
// servidor de novo — se o dono depois pausasse/reabrisse a loja pelo
// painel online, a tela do agente ficava presa mostrando o valor local
// antigo pra sempre.
export function mesaAbertaAtual(): { mesaAberta: boolean; pendente: boolean; erro: string | null } {
  const fila = lerFila()
  if (fila.ajusteLoja && fila.ajusteLoja.status !== "sincronizado") {
    return {
      mesaAberta: fila.ajusteLoja.mesaAberta,
      pendente: true,
      erro: fila.ajusteLoja.erroSincronizacao,
    }
  }
  return { mesaAberta: fila.cardapio.mesaAberta, pendente: false, erro: null }
}

export function abrirComandaLocal(dados: {
  mesaId: string
  nomeCliente: string | null
  quantidadePessoas: number
  quantidadeCriancas: number
  // Só preenchido quando a comanda já existia no servidor antes da queda
  // (mirror de uma ComandaAbertaCache) — comanda nova de verdade não tem
  // valor anterior nenhum.
  valorItensExistente?: number
  valorJaPago?: number
  pedidosExistentes?: PedidoExistenteCache[]
  nomeGarcomAbertura?: string | null
}): ComandaLocal {
  const fila = lerFila()
  const comanda: ComandaLocal = {
    idLocal: gerarIdLocal(),
    idReal: null,
    mesaId: dados.mesaId,
    nomeCliente: dados.nomeCliente,
    quantidadePessoas: dados.quantidadePessoas,
    quantidadeCriancas: dados.quantidadeCriancas,
    quantidadeSincronizada: null,
    valorItensExistente: dados.valorItensExistente ?? 0,
    valorJaPago: dados.valorJaPago ?? 0,
    pedidosExistentes: dados.pedidosExistentes ?? [],
    criadaEm: new Date().toISOString(),
    status: "pendente",
    erroSincronizacao: null,
    fechamento: null,
    nomeGarcomAbertura: dados.nomeGarcomAbertura ?? null,
  }
  fila.comandas.push(comanda)
  salvarFila(fila)
  return comanda
}

// Chamado quando o grupo muda de tamanho depois que a comanda já foi
// aberta (mais gente sentou, criança foi embora) — afeta o cálculo de
// couvert/brinquedoteca no fechamento. Só grava local; o motor de
// sincronização decide sozinho se precisa de uma RPC própria (comanda já
// confirmada pelo servidor) ou se já basta reenviar na criação (comanda
// ainda pendente de sincronizar pela primeira vez).
export function atualizarQuantidadeComandaLocal(
  comandaIdLocal: string,
  quantidadePessoas: number,
  quantidadeCriancas: number,
): ComandaLocal | null {
  const fila = lerFila()
  const comanda = fila.comandas.find((c) => c.idLocal === comandaIdLocal)
  if (!comanda) return null
  comanda.quantidadePessoas = Math.max(0, quantidadePessoas)
  comanda.quantidadeCriancas = Math.max(0, quantidadeCriancas)
  salvarFila(fila)
  return comanda
}

export function adicionarPedidoLocal(comandaIdLocal: string, itens: ItemPedidoLocal[], nomeGarcom: string | null = null): PedidoLocal {
  const fila = lerFila()
  const pedido: PedidoLocal = {
    idLocal: gerarIdLocal(),
    comandaIdLocal,
    itens,
    criadoEm: new Date().toISOString(),
    status: "pendente",
    erroSincronizacao: null,
    nomeGarcom,
    setoresImpressosLocalmente: [],
    impressaoFalhas: [],
    statusPreparo: "recebido",
    statusPreparoSincronizado: "recebido",
    cancelamento: null,
  }
  fila.pedidos.push(pedido)
  salvarFila(fila)
  return pedido
}

// Cancela um pedido (rodada) lançado pelo próprio Modo Local — se ainda
// nem chegou a sincronizar (nenhum registro real criado no servidor
// ainda), simplesmente some da fila local, sem deixar rastro nenhum pra
// sincronizar (nunca existiu de verdade lá). Se já sincronizou, grava a
// intenção de cancelar — o motor de sincronização confirma com o servidor
// depois, mesmo espírito do fechamento de comanda. Nome de quem cancelou
// entra dentro do próprio motivo (não existe coluna separada pra isso
// online) — só pra ficar registrado em algum lugar que sincroniza de
// verdade.
export function cancelarPedidoLocal(idLocal: string, motivo: string, nomeGarcom: string | null = null): PedidoLocal | null {
  const fila = lerFila()
  const indice = fila.pedidos.findIndex((p) => p.idLocal === idLocal)
  if (indice === -1) return null
  const pedido = fila.pedidos[indice]
  const motivoCompleto = nomeGarcom ? `${motivo} (cancelado por ${nomeGarcom})` : motivo

  if (pedido.status !== "sincronizado") {
    fila.pedidos.splice(indice, 1)
    salvarFila(fila)
    return pedido
  }

  pedido.cancelamento = { motivo: motivoCompleto, criadoEm: new Date().toISOString(), status: "pendente", erroSincronizacao: null }
  salvarFila(fila)
  return pedido
}

// Central remove 1 item de um pedido lançado aqui e AINDA NÃO enviado pra
// nuvem — edita só a fila (a sincronização manda o pedido já sem o item).
// Era o último item = o pedido some, igual cancelarPedidoLocal. Pedido já
// sincronizado não passa por aqui: a remoção vai direto pra nuvem
// (remover_item_pedido_local) e volta pela reconciliação do cache.
export function removerItemPedidoNaoSincronizado(
  idLocal: string,
  indice: number,
): { ok: true; pedidoRemovido: boolean } | { ok: false; jaSincronizado: boolean; erro: string } {
  const fila = lerFila()
  const posicao = fila.pedidos.findIndex((p) => p.idLocal === idLocal)
  if (posicao === -1) return { ok: false, jaSincronizado: false, erro: "Pedido não encontrado" }
  const pedido = fila.pedidos[posicao]
  if (pedido.cancelamento) return { ok: false, jaSincronizado: false, erro: "Esse pedido já foi cancelado" }
  if (pedido.status === "sincronizado") return { ok: false, jaSincronizado: true, erro: "" }
  if (!pedido.itens[indice]) return { ok: false, jaSincronizado: false, erro: "Item não encontrado" }

  pedido.itens.splice(indice, 1)
  const pedidoRemovido = pedido.itens.length === 0
  if (pedidoRemovido) fila.pedidos.splice(posicao, 1)
  salvarFila(fila)
  return { ok: true, pedidoRemovido }
}

// Chamado uma vez, logo depois da tentativa de impressão imediata — sempre
// com a lista completa de quem falhou (mesmo vazia), nunca incremental.
export function marcarFalhasImpressaoLocal(idLocal: string, nomesImpressoras: string[]): void {
  const fila = lerFila()
  const alvo = fila.pedidos.find((p) => p.idLocal === idLocal)
  if (!alvo) return
  alvo.impressaoFalhas = nomesImpressoras
  salvarFila(fila)
}

// Avança pro próximo status de preparo (mesma ordem do botão único do
// painel online) — parado em "finalizado" não faz nada. Só mexe no valor
// local; quem confirma no servidor é o motor de sincronização, guardando
// forward-only (nunca regride) lá do lado dele também.
export function avancarStatusPedidoLocal(idLocal: string): PedidoLocal | null {
  const fila = lerFila()
  const alvo = fila.pedidos.find((p) => p.idLocal === idLocal)
  if (!alvo) return null
  const proximo = PROXIMO_STATUS_PREPARO_LOCAL[alvo.statusPreparo]
  if (proximo) {
    alvo.statusPreparo = proximo
    salvarFila(fila)
  }
  return alvo
}

// Status atual "efetivo" de um pedido que já existia no servidor (não veio
// da criação local) — prioriza um avanço local ainda pendente/recente
// sobre o que o cache tinha na última atualização, senão um segundo clique
// rápido em "Finalizar" usaria sempre o valor desatualizado do cache.
// Acha um pedido que já existia no servidor (PedidoExistenteCache) em
// qualquer uma das duas fontes possíveis (comanda já espelhada localmente,
// ou ainda só no cache de comandasAbertas) — devolve o status atual
// (priorizando um override local ainda não sincronizado) e a comanda dona,
// necessários tanto pra avançar status quanto pra cancelar.
function localizarPedidoExistente(
  fila: FilaLocal,
  pedidoId: string,
): { comandaIdLocal: string; status: StatusPreparoPedidoLocal | null } | null {
  for (const c of fila.comandas) {
    const existente = (c.pedidosExistentes ?? []).find((p) => p.id === pedidoId)
    if (existente) return { comandaIdLocal: c.idLocal, status: existente.status === "aguardando_pagamento" ? null : existente.status }
  }
  for (const c of fila.cardapio.comandasAbertas) {
    const existente = (c.pedidosExistentes ?? []).find((p) => p.id === pedidoId)
    // Comanda ainda não espelhada localmente — usa o próprio id real dela
    // como "comandaIdLocal" (mesma convenção de kanbanLocalParaUi/
    // estadoAtualParaUi quando c.idReal não existe ainda).
    if (existente) return { comandaIdLocal: c.id, status: existente.status === "aguardando_pagamento" ? null : existente.status }
  }
  return null
}

// Mesma ideia de avancarStatusPedidoLocal, só que pra um pedido que já
// existia no servidor ANTES do Modo Local mirar essa comanda (Kanban
// somenteLeitura) — sem id_local pra endereçar a RPC normal, guarda a
// intenção separada (statusExternos) e sincroniza por id REAL
// (atualizar_status_pedido_existente_local).
export function avancarStatusPedidoExistenteLocal(pedidoId: string): StatusExternoLocal | null {
  const fila = lerFila()
  // Pedido com cancelamento (mesmo pendente) já não é mais avançável —
  // cancelar vence, sem sentido "preparar mais" um pedido que o cliente já
  // não quer.
  if (fila.cancelamentosExternos.some((c) => c.pedidoId === pedidoId)) return null
  const override = fila.statusExternos.find((s) => s.pedidoId === pedidoId)
  const localizado = localizarPedidoExistente(fila, pedidoId)
  const atual = override?.statusPreparo ?? localizado?.status
  if (!atual || !localizado) return null
  const proximo = PROXIMO_STATUS_PREPARO_LOCAL[atual]
  if (!proximo) return null
  if (override) {
    override.statusPreparo = proximo
  } else {
    fila.statusExternos.push({
      pedidoId,
      comandaIdLocal: localizado.comandaIdLocal,
      statusPreparo: proximo,
      statusPreparoSincronizado: atual,
    })
  }
  salvarFila(fila)
  return fila.statusExternos.find((s) => s.pedidoId === pedidoId) ?? null
}

// Mesma ideia de cancelarPedidoLocal, só que pra um pedido que já existia
// no servidor ANTES do Modo Local mirar essa comanda — cancela por id
// REAL (RPC própria, cancelar_pedido_existente_local). Idempotente: chamar
// de novo num pedido já com cancelamento pendente/sincronizado não faz
// nada. Também limpa um avanço de status pendente pra esse mesmo pedido —
// não faz sentido empurrar "preparando"/"pronto" pra um pedido que está
// sendo cancelado ao mesmo tempo.
export function cancelarPedidoExistenteLocal(pedidoId: string, motivo: string, nomeGarcom: string | null = null): CancelamentoExternoLocal | null {
  const fila = lerFila()
  if (fila.cancelamentosExternos.some((c) => c.pedidoId === pedidoId)) {
    return fila.cancelamentosExternos.find((c) => c.pedidoId === pedidoId) ?? null
  }
  const localizado = localizarPedidoExistente(fila, pedidoId)
  if (!localizado || localizado.status === "finalizado") return null // já servido, não faz sentido cancelar
  const motivoCompleto = nomeGarcom ? `${motivo} (cancelado por ${nomeGarcom})` : motivo
  const cancelamento: CancelamentoExternoLocal = {
    pedidoId,
    comandaIdLocal: localizado.comandaIdLocal,
    motivo: motivoCompleto,
    criadoEm: new Date().toISOString(),
    status: "pendente",
    erroSincronizacao: null,
  }
  fila.cancelamentosExternos.push(cancelamento)
  fila.statusExternos = fila.statusExternos.filter((s) => s.pedidoId !== pedidoId)
  salvarFila(fila)
  return cancelamento
}

export interface PedidoKanbanLocal {
  id: string
  comandaId: string
  mesaId: string
  mesaNome: string
  nomeCliente: string | null
  itens: ItemPedidoLocal[]
  statusPreparo: StatusPreparoPedidoLocal
  criadoEm: string
  impressaoFalhas: string[]
  // true = pedido que já existia no servidor ANTES da queda/do Modo Local
  // assumir (PedidoExistenteCache) — dá pra avançar status e cancelar
  // (endereçado por id real, ver StatusExternoLocal/CancelamentoExternoLocal),
  // só não dá pra editar itens (isso continua só pelo painel online).
  somenteLeitura: boolean
  nomeGarcom: string | null
  // Motivo de o PEDIDO em si (não status/cancelamento) ter falhado ao
  // sincronizar de vez (ex: item apagado do cardápio enquanto offline) —
  // achado testando: sem isso, um pedido nessa situação fica pra sempre
  // tentando sincronizar no fundo (sem nunca conseguir, o item não existe
  // mais) e aparece no Kanban como um pedido normal, sem nenhum aviso pra
  // cozinha/garçom saberem que precisam cancelar esse pedido (ver
  // cancelarPedido) pra ele sumir da fila. null = sem falha desse tipo.
  erroSincronizacao: string | null
}

// Junta pedido lançado PELO PRÓPRIO Modo Local (avançável, sincroniza
// sozinho) com pedido que já estava em andamento no servidor antes da
// queda (somenteLeitura — sem isso, a cozinha perdia visibilidade de
// pedido já em preparo bem na hora que mais precisava dela: assim que a
// internet caía). Comanda com fechamento já pedido (mesmo pendente de
// sincronizar) some daqui — a cozinha não precisa mais acompanhar pedido de
// mesa que já está fechando a conta.
export function kanbanLocalParaUi(): PedidoKanbanLocal[] {
  const fila = lerFila()
  const resultado: PedidoKanbanLocal[] = []
  const idsReaisJaVistos = new Set<string>()
  // Avanço de status feito localmente num pedido somenteLeitura (ainda não
  // confirmado ou não refletido no cache) tem prioridade sobre o que
  // pedidosExistentes trouxe da última atualização — senão o Kanban
  // "voltava" pro status antigo por até 5s depois do garçom clicar.
  const overridePorId = new Map(fila.statusExternos.map((s) => [s.pedidoId, s.statusPreparo]))
  // Pedido externo com cancelamento pedido (mesmo pendente) some do
  // Kanban — mesmo espírito de fila.pedidos com !p.cancelamento.
  const idsCanceladosExternos = new Set(fila.cancelamentosExternos.map((c) => c.pedidoId))

  for (const comanda of fila.comandas) {
    if (comanda.idReal) idsReaisJaVistos.add(comanda.idReal)
    // Comanda fechando sai da cozinha, menos o pedido que a nuvem recusou: ele
    // segura o fechamento, e sem o card ninguém ficava sabendo nem tinha onde
    // cancelar.
    const fechando = Boolean(comanda.fechamento)
    const mesa = fila.cardapio.mesas.find((m) => m.id === comanda.mesaId)

    // ?? [] — fila-local.json gravado antes desse campo existir não tem
    // essa chave (undefined, não []), e "for...of undefined" derrubava o
    // Kanban inteiro (erro 500 silencioso, board ficava vazio pra sempre).
    for (const existente of fechando ? [] : comanda.pedidosExistentes ?? []) {
      if (idsCanceladosExternos.has(existente.id)) continue
      const status = overridePorId.get(existente.id) ?? existente.status
      if (status === "aguardando_pagamento") continue
      resultado.push({
        id: existente.id,
        comandaId: comanda.idReal ?? comanda.idLocal,
        mesaId: comanda.mesaId,
        mesaNome: mesa?.nome ?? "Mesa",
        nomeCliente: comanda.nomeCliente,
        itens: existente.itens,
        statusPreparo: status,
        criadoEm: existente.criadoEm,
        impressaoFalhas: [],
        somenteLeitura: true,
        nomeGarcom: null,
        erroSincronizacao: null,
      })
    }

    for (const pedido of fila.pedidos) {
      // Cancelado some do Kanban — a cozinha não precisa mais acompanhar.
      if (pedido.comandaIdLocal !== comanda.idLocal || pedido.cancelamento) continue
      if (fechando && pedido.status !== "falhou") continue
      resultado.push({
        id: pedido.idLocal,
        comandaId: comanda.idReal ?? comanda.idLocal,
        mesaId: comanda.mesaId,
        mesaNome: mesa?.nome ?? "Mesa",
        nomeCliente: comanda.nomeCliente,
        itens: pedido.itens,
        statusPreparo: pedido.statusPreparo,
        criadoEm: pedido.criadoEm,
        impressaoFalhas: pedido.impressaoFalhas,
        somenteLeitura: false,
        nomeGarcom: pedido.nomeGarcom,
        erroSincronizacao: pedido.status === "falhou" ? pedido.erroSincronizacao : null,
      })
    }
  }

  // Comanda ainda não espelhada (ninguém mexeu nela pelo Modo Local ainda)
  // — só existe no cache, então só tem pedido somenteLeitura pra mostrar.
  for (const comandaCache of fila.cardapio.comandasAbertas) {
    if (idsReaisJaVistos.has(comandaCache.id)) continue
    const mesa = fila.cardapio.mesas.find((m) => m.id === comandaCache.mesaId)
    for (const existente of comandaCache.pedidosExistentes ?? []) {
      if (idsCanceladosExternos.has(existente.id)) continue
      const status = overridePorId.get(existente.id) ?? existente.status
      if (status === "aguardando_pagamento") continue
      resultado.push({
        id: existente.id,
        comandaId: comandaCache.id,
        mesaId: comandaCache.mesaId,
        mesaNome: mesa?.nome ?? "Mesa",
        nomeCliente: comandaCache.nomeCliente,
        itens: existente.itens,
        statusPreparo: status,
        criadoEm: existente.criadoEm,
        impressaoFalhas: [],
        somenteLeitura: true,
        nomeGarcom: null,
        erroSincronizacao: null,
      })
    }
  }

  return resultado.sort((a, b) => a.criadoEm.localeCompare(b.criadoEm))
}

// Todos os itens de uma comanda (já espelhada localmente) — junta o que já
// existia no servidor antes da queda (pedidosExistentes, congelado no
// espelhamento) com o que foi lançado pelo próprio Modo Local dali pra
// frente. Usado tanto pela tela de mesa (mostrar o que já foi pedido)
// quanto pela impressão da conta (imprimir tudo, não só o que o agente
// mesmo lançou).
export function itensDaComandaLocal(comandaIdLocal: string): ItemPedidoLocal[] {
  const fila = lerFila()
  const comanda = fila.comandas.find((c) => c.idLocal === comandaIdLocal)
  if (!comanda) return []
  return [
    ...(comanda.pedidosExistentes ?? []).flatMap((p) => p.itens),
    ...fila.pedidos.filter((p) => p.comandaIdLocal === comandaIdLocal && !p.cancelamento).flatMap((p) => p.itens),
  ]
}

export interface PedidoParaReimpressaoLocal {
  idCurto: string
  criadoEm: string
  mesaNome: string
  nomeCliente: string | null
  itens: ItemPedidoLocal[]
  garcomNome: string | null
}

// Acha um pedido pelo id mostrado no Kanban local (que pode ser o idLocal
// de um PedidoLocal lançado pelo próprio Modo Local, OU o id real de um
// PedidoExistenteCache que já estava em andamento antes da queda) — junta
// os dois caminhos num resultado só, pra reimpressão funcionar igual dos
// dois jeitos.
export function buscarPedidoParaReimpressaoLocal(pedidoId: string): PedidoParaReimpressaoLocal | null {
  const fila = lerFila()

  const pedidoLocal = fila.pedidos.find((p) => p.idLocal === pedidoId)
  if (pedidoLocal) {
    const comanda = fila.comandas.find((c) => c.idLocal === pedidoLocal.comandaIdLocal)
    const mesa = comanda ? fila.cardapio.mesas.find((m) => m.id === comanda.mesaId) : null
    return {
      idCurto: pedidoLocal.idLocal,
      criadoEm: pedidoLocal.criadoEm,
      mesaNome: mesa?.nome ?? "Mesa",
      nomeCliente: comanda?.nomeCliente ?? null,
      itens: pedidoLocal.itens,
      garcomNome: pedidoLocal.nomeGarcom,
    }
  }

  for (const comanda of fila.comandas) {
    const existente = (comanda.pedidosExistentes ?? []).find((p) => p.id === pedidoId)
    if (existente) {
      const mesa = fila.cardapio.mesas.find((m) => m.id === comanda.mesaId)
      return {
        idCurto: existente.id,
        criadoEm: existente.criadoEm,
        mesaNome: mesa?.nome ?? "Mesa",
        nomeCliente: comanda.nomeCliente,
        itens: existente.itens,
        garcomNome: null,
      }
    }
  }
  for (const comandaCache of fila.cardapio.comandasAbertas) {
    const existente = (comandaCache.pedidosExistentes ?? []).find((p) => p.id === pedidoId)
    if (existente) {
      const mesa = fila.cardapio.mesas.find((m) => m.id === comandaCache.mesaId)
      return {
        idCurto: existente.id,
        criadoEm: existente.criadoEm,
        mesaNome: mesa?.nome ?? "Mesa",
        nomeCliente: comandaCache.nomeCliente,
        itens: existente.itens,
        garcomNome: null,
      }
    }
  }
  return null
}

// Chamado por impressora que teve sucesso na impressão local (na hora,
// antes de sincronizar) — pode ser chamado várias vezes pro mesmo pedido, um
// token de setor por vez, conforme cada impressora termina. Não existe
// "desmarcar": um setor que já imprimiu localmente fica marcado pra sempre.
export function marcarSetorImpressoLocalmente(idLocal: string, setorToken: string): void {
  const fila = lerFila()
  const alvo = fila.pedidos.find((p) => p.idLocal === idLocal)
  if (!alvo) return
  if (!alvo.setoresImpressosLocalmente.includes(setorToken)) {
    alvo.setoresImpressosLocalmente.push(setorToken)
  }
  salvarFila(fila)
}

// Resolve nome da mesa + nome de quem abriu a comanda, a partir do
// comandaIdLocal de um PedidoLocal — usado só pra montar o cabeçalho do
// tíquete impresso na hora (não precisa ser perfeito, é só o que já está em
// cache local).
export function resolverMesaEComandaLocal(comandaIdLocal: string): { mesaNome: string | null; nomeCliente: string | null } {
  const fila = lerFila()
  const comanda = fila.comandas.find((c) => c.idLocal === comandaIdLocal)
  if (!comanda) return { mesaNome: null, nomeCliente: null }
  const mesa = fila.cardapio.mesas.find((m) => m.id === comanda.mesaId)
  return { mesaNome: mesa?.nome ?? null, nomeCliente: comanda.nomeCliente }
}

export interface TotalComandaLocal {
  subtotal: number
  couvert: number
  brinquedoteca: number
  taxaServico: number
  totalComTaxa: number
  totalSemTaxa: number
  // Pagamento (parcial ou total) já registrado online antes da queda —
  // sem isso o garçom via o total BRUTO na prévia de fechamento, mesmo
  // quando o cliente já tinha pago parte da conta (o servidor já cobra
  // certo por trás desde a correção de fechar_comanda_local, mas a prévia
  // continuava mostrando o valor errado pro garçom/cliente conferirem).
  valorJaPago: number
  faltaComTaxa: number
  faltaSemTaxa: number
}

// Mesmo cálculo de valor_devido_comanda/fechar_comanda (auditoria-correcoes-
// criticas.sql), só que com o que está disponível localmente: soma o que já
// existia no servidor (valorItensExistente) com os pedidos lançados offline
// que ainda não sincronizaram — sem isso o Modo Local só enxergaria os
// pedidos que ELE MESMO lançou, ignorando o que já tinha antes da queda.
// Preço vem sempre do cache do cardápio (nunca do que o garçom digitou),
// mesmo espírito de nunca confiar em preço vindo do cliente.
// Preço vem sempre do cache do cardápio (nunca do que o garçom digitou nem
// do que veio pronto do servidor), mesmo espírito de nunca confiar em
// preço vindo do cliente. Compartilhado entre o cálculo de fechamento e a
// reconciliação de comanda que continua aberta (valorItensExistente
// precisa ser recalculado do mesmo jeito quando um pedido "de fora" entra
// na comanda depois que o Modo Local já conhecia ela).
function valorItens(itens: ItemPedidoLocal[], cardapio: Pick<CardapioCache, "itensCardapio">): number {
  let total = 0
  for (const item of itens) {
    const itemCache = cardapio.itensCardapio.find((i) => i.id === item.itemCardapioId)
    const precoItem = itemCache?.preco ?? 0
    const precoOpcionais = item.opcionaisSelecionados.reduce(
      (soma, grupo) => soma + grupo.opcoes.reduce((s, o) => s + o.preco, 0),
      0,
    )
    total += (precoItem + precoOpcionais) * item.quantidade
  }
  return total
}

export function calcularTotalComandaLocal(comandaIdLocal: string): TotalComandaLocal | null {
  const fila = lerFila()
  const comanda = fila.comandas.find((c) => c.idLocal === comandaIdLocal)
  if (!comanda) return null

  // ?? 0, não valor direto — comanda salva antes desse campo existir não
  // tem essa chave no JSON (undefined), e undefined + número vira NaN (que
  // depois virava "null" silenciosamente no JSON de resposta).
  let subtotal = comanda.valorItensExistente ?? 0
  for (const pedido of fila.pedidos) {
    // Pedido cancelado não entra na conta — crítico, sem esse filtro o
    // total de fechamento cobraria item que o garçom já cancelou.
    if (pedido.comandaIdLocal !== comandaIdLocal || pedido.cancelamento) continue
    subtotal += valorItens(pedido.itens, fila.cardapio)
  }

  const config = fila.cardapio.configuracaoFechamento
  const couvert = config.couvertAtivo ? config.couvertValor * Math.max(0, comanda.quantidadePessoas) : 0
  const brinquedoteca = config.brinquedotecaAtiva ? config.brinquedotecaValor * Math.max(0, comanda.quantidadeCriancas) : 0
  const taxaServico = config.taxaServicoAtiva ? subtotal * 0.1 : 0
  const totalSemTaxa = subtotal + couvert + brinquedoteca
  const totalComTaxa = totalSemTaxa + taxaServico
  const valorJaPago = comanda.valorJaPago ?? 0

  return {
    subtotal,
    couvert,
    brinquedoteca,
    taxaServico,
    totalComTaxa,
    totalSemTaxa,
    valorJaPago,
    faltaComTaxa: Math.max(0, totalComTaxa - valorJaPago),
    faltaSemTaxa: Math.max(0, totalSemTaxa - valorJaPago),
  }
}

// Só grava a INTENÇÃO de fechar — quem confirma de verdade (recalculando
// tudo do zero, nunca confiando nesse total) é o servidor, na sincronização
// (fechar_comanda_local). Enquanto isso não acontece, a comanda continua
// "aberta" pro resto do sistema local.
export function fecharComandaLocal(
  comandaIdLocal: string,
  dados: {
    formaPagamento: FechamentoLocal["formaPagamento"]
    taxaServicoAceita: boolean
    desconto: number
    nomeGarcom?: string | null
  },
): ComandaLocal | null {
  const fila = lerFila()
  const comanda = fila.comandas.find((c) => c.idLocal === comandaIdLocal)
  if (!comanda) return null
  comanda.fechamento = {
    formaPagamento: dados.formaPagamento,
    taxaServicoAceita: dados.taxaServicoAceita,
    desconto: dados.desconto,
    criadoEm: new Date().toISOString(),
    status: "pendente",
    erroSincronizacao: null,
    nomeGarcom: dados.nomeGarcom ?? null,
  }
  salvarFila(fila)
  return comanda
}

// Item como a tela mostra, com a referência de onde ele veio — só a
// central (PC do agente) usa isso, pra remover 1 item já enviado.
export type ItemUi = ItemPedidoLocal & { ref: { origem: "local" | "nuvem"; pedidoId: string; indice: number } }

function itensComRef<P extends { itens: ItemPedidoLocal[] }>(pedidos: P[], origem: "local" | "nuvem", idDe: (p: P) => string): ItemUi[] {
  return pedidos.flatMap((p) => p.itens.map((item, indice) => ({ ...item, ref: { origem, pedidoId: idDe(p), indice } })))
}

// Mesas/comandas/pedidos como o garçom enxerga na tela agora — junta
// comanda já aberta antes (cache) com comanda aberta pelo próprio Modo
// Local (sincronizada ou ainda pendente), sem duplicar quando uma mesma
// comanda tiver as duas origens.
export function estadoAtualParaUi(): {
  cardapio: CardapioCache
  comandasPorMesa: Record<
    string,
    {
      id: string
      // Comanda aberta aqui nasce com id local e ganha o id real ao
      // sincronizar — a tela (rascunho do garçom) pode ter guardado
      // qualquer um dos dois.
      idLocal: string | null
      nomeCliente: string | null
      pendenteSincronizar: boolean
      fechamentoPendente: boolean
      quantidadePessoas: number
      quantidadeCriancas: number
      itens: ItemUi[]
      nomeGarcomAbertura: string | null
      // Valores de verdade, mesma conta do fechamento (preço do item pode ter
      // mudado no cardápio depois do pedido).
      subtotal: number
      valorJaPago: number
      abertaEm: string | null
      ultimaAtividadeEm: string | null
    }[]
  >
  totalPendente: number
} {
  const fila = lerFila()
  const comandasPorMesa: Record<
    string,
    {
      id: string
      // Comanda aberta aqui nasce com id local e ganha o id real ao
      // sincronizar — a tela (rascunho do garçom) pode ter guardado
      // qualquer um dos dois.
      idLocal: string | null
      nomeCliente: string | null
      pendenteSincronizar: boolean
      fechamentoPendente: boolean
      quantidadePessoas: number
      quantidadeCriancas: number
      itens: ItemUi[]
      nomeGarcomAbertura: string | null
      // Valores de verdade, mesma conta do fechamento (preço do item pode ter
      // mudado no cardápio depois do pedido).
      subtotal: number
      valorJaPago: number
      abertaEm: string | null
      ultimaAtividadeEm: string | null
    }[]
  > = {}

  const idsReaisJaVistos = new Set<string>()
  for (const c of fila.comandas) {
    // Marca como "já visto" ANTES do continue de baixo — senão uma comanda
    // recém-fechada (que a gente pula de propósito) reaparecia pelo laço de
    // baixo, que ainda usa o cache de comandasAbertas do servidor (só
    // atualiza de tempos em tempos, ainda não sabe que essa fechou).
    if (c.idReal) idsReaisJaVistos.add(c.idReal)
    // Comanda com fechamento pedido (mesmo que já sincronizado) some da
    // lista de "abertas" — pro garçom não tentar lançar item numa comanda
    // que já foi fechada.
    if (c.fechamento && c.fechamento.status === "sincronizado") continue
    const id = c.idReal ?? c.idLocal
    const lista = comandasPorMesa[c.mesaId] ?? []
    lista.push({
      id,
      idLocal: c.idLocal,
      nomeCliente: c.nomeCliente,
      pendenteSincronizar: c.status !== "sincronizado",
      // Boolean(), não "!== null" — comanda salva ANTES desse campo existir
      // não tem a chave "fechamento" no JSON nenhuma (undefined, não null),
      // e "undefined !== null" dá true por engano, marcando fechamento
      // pendente em comanda nenhuma tendo pedido fechar.
      fechamentoPendente: Boolean(c.fechamento),
      quantidadePessoas: c.quantidadePessoas,
      quantidadeCriancas: c.quantidadeCriancas,
      // Itens que já existiam no servidor ANTES dessa comanda ser espelhada
      // localmente (pedidosExistentes, congelado no momento do espelhamento)
      // seguidos dos itens lançados PELO PRÓPRIO Modo Local dali pra frente
      // (fila.pedidos) — sem o primeiro pedaço, um pedido já em andamento no
      // Kanban online antes da queda simplesmente sumia da vista do garçom.
      itens: [
        ...itensComRef(c.pedidosExistentes ?? [], "nuvem", (p: PedidoExistenteCache) => p.id),
        ...itensComRef(
          fila.pedidos.filter((p) => p.comandaIdLocal === c.idLocal && !p.cancelamento),
          "local",
          (p: PedidoLocal) => p.idLocal,
        ),
      ],
      nomeGarcomAbertura: c.nomeGarcomAbertura,
      subtotal:
        (c.valorItensExistente ?? 0) +
        fila.pedidos
          .filter((p) => p.comandaIdLocal === c.idLocal && !p.cancelamento)
          .reduce((soma, p) => soma + valorItens(p.itens, fila.cardapio), 0),
      valorJaPago: c.valorJaPago ?? 0,
      abertaEm: c.criadaEm,
      ultimaAtividadeEm: [
        c.criadaEm,
        ...(c.pedidosExistentes ?? []).map((p) => p.criadoEm),
        ...fila.pedidos.filter((p) => p.comandaIdLocal === c.idLocal && !p.cancelamento).map((p) => p.criadoEm),
      ].reduce((a, b) => (b > a ? b : a)),
    })
    comandasPorMesa[c.mesaId] = lista
  }
  for (const c of fila.cardapio.comandasAbertas) {
    if (idsReaisJaVistos.has(c.id)) continue
    const lista = comandasPorMesa[c.mesaId] ?? []
    lista.push({
      id: c.id,
      idLocal: null,
      nomeCliente: c.nomeCliente,
      pendenteSincronizar: false,
      fechamentoPendente: false,
      quantidadePessoas: c.quantidadePessoas,
      quantidadeCriancas: c.quantidadeCriancas,
      nomeGarcomAbertura: null,
      itens: itensComRef(c.pedidosExistentes ?? [], "nuvem", (p: PedidoExistenteCache) => p.id),
      subtotal: c.valorItensExistente ?? 0,
      valorJaPago: c.valorJaPago ?? 0,
      abertaEm: null,
      ultimaAtividadeEm: (c.pedidosExistentes ?? []).map((p) => p.criadoEm).reduce<string | null>((a, b) => (a && a > b ? a : b), null),
    })
    comandasPorMesa[c.mesaId] = lista
  }

  const totalPendente =
    fila.comandas.filter((c) => c.status !== "sincronizado").length +
    fila.pedidos.filter((p) => p.status !== "sincronizado").length +
    fila.comandas.filter((c) => c.fechamento && c.fechamento.status !== "sincronizado").length +
    fila.pedidos.filter((p) => p.cancelamento && p.cancelamento.status !== "sincronizado").length +
    fila.comandas.filter(
      (c) => c.quantidadeSincronizada && (c.quantidadePessoas !== c.quantidadeSincronizada.pessoas || c.quantidadeCriancas !== c.quantidadeSincronizada.criancas),
    ).length

  return { cardapio: fila.cardapio, comandasPorMesa, totalPendente }
}
