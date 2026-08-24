import { existsSync, readFileSync, renameSync, writeFileSync } from "fs"
import { join } from "path"
import { app } from "electron"
import { randomUUID } from "crypto"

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
}

export interface ComandaLocal {
  idLocal: string
  idReal: string | null
  mesaId: string
  nomeCliente: string | null
  quantidadePessoas: number
  quantidadeCriancas: number
  // Total que já existia no servidor quando essa comanda entrou no cache
  // (0 pra comanda aberta do zero pelo próprio Modo Local, sem histórico
  // anterior) — necessário pra calcular o fechamento certo offline.
  valorItensExistente: number
  criadaEm: string
  status: StatusSincronizacao
  erroSincronizacao: string | null
  fechamento: FechamentoLocal | null
}

export interface PedidoLocal {
  idLocal: string
  comandaIdLocal: string
  itens: ItemPedidoLocal[]
  criadoEm: string
  status: StatusSincronizacao
  erroSincronizacao: string | null
  // true só depois que a impressão LOCAL (na hora, antes de sincronizar)
  // realmente deu certo — usado pra avisar o servidor (criar_pedido_mesa_local)
  // que não precisa imprimir de novo quando esse pedido sincronizar. Falso
  // por padrão (nunca impresso, ou impressão falhou) — nesse caso o motor
  // de impressão online continua sendo a rede de segurança normal.
  impressoLocalmente: boolean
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

export interface FilaLocal {
  cardapio: CardapioCache
  comandas: ComandaLocal[]
  pedidos: PedidoLocal[]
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
  cardapio: CARDAPIO_VAZIO,
  comandas: [],
  pedidos: [],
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
export function salvarFila(fila: FilaLocal): void {
  const caminho = caminhoFila()
  const tmp = `${caminho}.tmp`
  writeFileSync(tmp, JSON.stringify(fila, null, 2), "utf-8")
  renameSync(tmp, caminho)
}

export function gerarIdLocal(): string {
  return randomUUID()
}

export function atualizarCardapioCache(cardapio: Omit<CardapioCache, "atualizadoEm">): void {
  const fila = lerFila()
  fila.cardapio = { ...cardapio, atualizadoEm: new Date().toISOString() }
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

// Valor que a UI deve mostrar agora: prioriza o ajuste local (pode ainda
// não ter sincronizado) sobre o último valor conhecido vindo do servidor.
export function mesaAbertaAtual(): { mesaAberta: boolean; pendente: boolean; erro: string | null } {
  const fila = lerFila()
  if (fila.ajusteLoja) {
    return {
      mesaAberta: fila.ajusteLoja.mesaAberta,
      pendente: fila.ajusteLoja.status !== "sincronizado",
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
}): ComandaLocal {
  const fila = lerFila()
  const comanda: ComandaLocal = {
    idLocal: gerarIdLocal(),
    idReal: null,
    mesaId: dados.mesaId,
    nomeCliente: dados.nomeCliente,
    quantidadePessoas: dados.quantidadePessoas,
    quantidadeCriancas: dados.quantidadeCriancas,
    valorItensExistente: dados.valorItensExistente ?? 0,
    criadaEm: new Date().toISOString(),
    status: "pendente",
    erroSincronizacao: null,
    fechamento: null,
  }
  fila.comandas.push(comanda)
  salvarFila(fila)
  return comanda
}

export function adicionarPedidoLocal(comandaIdLocal: string, itens: ItemPedidoLocal[]): PedidoLocal {
  const fila = lerFila()
  const pedido: PedidoLocal = {
    idLocal: gerarIdLocal(),
    comandaIdLocal,
    itens,
    criadoEm: new Date().toISOString(),
    status: "pendente",
    erroSincronizacao: null,
    impressoLocalmente: false,
  }
  fila.pedidos.push(pedido)
  salvarFila(fila)
  return pedido
}

// Chamado depois que a impressão local (na hora, antes de sincronizar)
// termina com sucesso — não existe "desmarcar", uma vez impresso localmente
// fica impresso pra sempre (mesmo que o registro mude por outro motivo).
export function marcarPedidoImpressoLocalmente(idLocal: string): void {
  const fila = lerFila()
  const alvo = fila.pedidos.find((p) => p.idLocal === idLocal)
  if (!alvo) return
  alvo.impressoLocalmente = true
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
}

// Mesmo cálculo de valor_devido_comanda/fechar_comanda (auditoria-correcoes-
// criticas.sql), só que com o que está disponível localmente: soma o que já
// existia no servidor (valorItensExistente) com os pedidos lançados offline
// que ainda não sincronizaram — sem isso o Modo Local só enxergaria os
// pedidos que ELE MESMO lançou, ignorando o que já tinha antes da queda.
// Preço vem sempre do cache do cardápio (nunca do que o garçom digitou),
// mesmo espírito de nunca confiar em preço vindo do cliente.
export function calcularTotalComandaLocal(comandaIdLocal: string): TotalComandaLocal | null {
  const fila = lerFila()
  const comanda = fila.comandas.find((c) => c.idLocal === comandaIdLocal)
  if (!comanda) return null

  // ?? 0, não valor direto — comanda salva antes desse campo existir não
  // tem essa chave no JSON (undefined), e undefined + número vira NaN (que
  // depois virava "null" silenciosamente no JSON de resposta).
  let subtotal = comanda.valorItensExistente ?? 0
  for (const pedido of fila.pedidos) {
    if (pedido.comandaIdLocal !== comandaIdLocal) continue
    for (const item of pedido.itens) {
      const itemCache = fila.cardapio.itensCardapio.find((i) => i.id === item.itemCardapioId)
      const precoItem = itemCache?.preco ?? 0
      const precoOpcionais = item.opcionaisSelecionados.reduce(
        (soma, grupo) => soma + grupo.opcoes.reduce((s, o) => s + o.preco, 0),
        0,
      )
      subtotal += (precoItem + precoOpcionais) * item.quantidade
    }
  }

  const config = fila.cardapio.configuracaoFechamento
  const couvert = config.couvertAtivo ? config.couvertValor * Math.max(0, comanda.quantidadePessoas) : 0
  const brinquedoteca = config.brinquedotecaAtiva ? config.brinquedotecaValor * Math.max(0, comanda.quantidadeCriancas) : 0
  const taxaServico = config.taxaServicoAtiva ? subtotal * 0.1 : 0
  const totalSemTaxa = subtotal + couvert + brinquedoteca

  return { subtotal, couvert, brinquedoteca, taxaServico, totalComTaxa: totalSemTaxa + taxaServico, totalSemTaxa }
}

// Só grava a INTENÇÃO de fechar — quem confirma de verdade (recalculando
// tudo do zero, nunca confiando nesse total) é o servidor, na sincronização
// (fechar_comanda_local). Enquanto isso não acontece, a comanda continua
// "aberta" pro resto do sistema local.
export function fecharComandaLocal(
  comandaIdLocal: string,
  dados: { formaPagamento: FechamentoLocal["formaPagamento"]; taxaServicoAceita: boolean; desconto: number },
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
  }
  salvarFila(fila)
  return comanda
}

// Mesas/comandas/pedidos como o garçom enxerga na tela agora — junta
// comanda já aberta antes (cache) com comanda aberta pelo próprio Modo
// Local (sincronizada ou ainda pendente), sem duplicar quando uma mesma
// comanda tiver as duas origens.
export function estadoAtualParaUi(): {
  cardapio: CardapioCache
  comandasPorMesa: Record<
    string,
    { id: string; nomeCliente: string | null; pendenteSincronizar: boolean; fechamentoPendente: boolean }[]
  >
  totalPendente: number
} {
  const fila = lerFila()
  const comandasPorMesa: Record<
    string,
    { id: string; nomeCliente: string | null; pendenteSincronizar: boolean; fechamentoPendente: boolean }[]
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
      nomeCliente: c.nomeCliente,
      pendenteSincronizar: c.status !== "sincronizado",
      // Boolean(), não "!== null" — comanda salva ANTES desse campo existir
      // não tem a chave "fechamento" no JSON nenhuma (undefined, não null),
      // e "undefined !== null" dá true por engano, marcando fechamento
      // pendente em comanda nenhuma tendo pedido fechar.
      fechamentoPendente: Boolean(c.fechamento),
    })
    comandasPorMesa[c.mesaId] = lista
  }
  for (const c of fila.cardapio.comandasAbertas) {
    if (idsReaisJaVistos.has(c.id)) continue
    const lista = comandasPorMesa[c.mesaId] ?? []
    lista.push({ id: c.id, nomeCliente: c.nomeCliente, pendenteSincronizar: false, fechamentoPendente: false })
    comandasPorMesa[c.mesaId] = lista
  }

  const totalPendente =
    fila.comandas.filter((c) => c.status === "pendente").length +
    fila.pedidos.filter((p) => p.status === "pendente").length +
    fila.comandas.filter((c) => c.fechamento && c.fechamento.status !== "sincronizado").length

  return { cardapio: fila.cardapio, comandasPorMesa, totalPendente }
}
