import type { Categoria, GrupoOpcionais, ItemCardapio } from "@/lib/tipos"
import { compararNomesMesa, type MesaComComandas } from "@/lib/data/mesas-mapper"
import type { FonteMesas } from "@/lib/mesas-fonte"

export const CHAVE_TOKEN = "nosso_modo_local_token"
export const CHAVE_NOME_GARCOM = "nosso_modo_local_garcom"
const INTERVALO_POLL_MS = 5000

// Sem timeout, um blip na rede local (comum bem na hora que a internet cai)
// deixava o fetch pendurado pra sempre: botão trava, sem erro nem sucesso.
const TIMEOUT_API_MS = 12000

const ERRO_SEM_RESPOSTA = "Sem resposta do PC — confere se já foi feito antes de tentar de novo."
const ERRO_FORA_DA_REDE = "Não deu pra falar com o PC — confere se o celular está na rede Wi-Fi da loja."

interface OpcionalLocal {
  grupoNome: string
  opcoes: { id: string; nome: string; preco: number }[]
}

interface ItemLocal {
  itemCardapioId: string
  nome: string
  quantidade: number
  observacao: string
  opcionaisSelecionados: OpcionalLocal[]
  ref?: { origem: "local" | "nuvem"; pedidoId: string; indice: number }
}

interface ComandaLocal {
  id: string
  idLocal: string | null
  nomeCliente: string | null
  pendenteSincronizar: boolean
  fechamentoPendente: boolean
  quantidadePessoas: number
  quantidadeCriancas: number
  itens: ItemLocal[]
  nomeGarcomAbertura: string | null
  subtotal: number
  valorJaPago: number
  abertaEm: string | null
  ultimaAtividadeEm: string | null
}

export interface EstadoLocal {
  cardapio: {
    categorias: { id: string; nome: string }[]
    itensCardapio: { id: string; nome: string; descricao: string; preco: number; categoriaId: string; gruposOpcionaisIds: string[] }[]
    gruposOpcionais: {
      id: string
      nome: string
      tipo: "unica" | "multipla"
      obrigatorio: boolean
      cobrarMaior?: boolean
      maxSelecoes?: number | null
      opcoes: { id: string; nome: string; preco: number }[]
    }[]
    mesas: { id: string; nome: string; mesaPrincipalId?: string | null }[]
    configuracaoFechamento: {
      couvertAtivo: boolean
      couvertValor: number
      brinquedotecaAtiva: boolean
      brinquedotecaValor: number
      taxaServicoAtiva: boolean
    }
  }
  comandasPorMesa: Record<string, ComandaLocal[]>
  totalPendente: number
  online: boolean
  central: boolean
  alertaImpressora: string | null
  versaoUi: string
  aparencia: {
    corPrimaria: string | null
    corSecundaria: string | null
    logoUrl: string
    categorias: { id: string; nome: string }[]
    itens: Record<string, { foto: string; precoDe: number | null }>
    grupos: Record<string, { minSelecoes: number | null; diasPorOpcao: Record<string, number[]> }>
  } | null
}

export function lerToken(): string {
  return localStorage.getItem(CHAVE_TOKEN) || ""
}

export function lerNomeGarcom(): string {
  return localStorage.getItem(CHAVE_NOME_GARCOM) || ""
}

async function chamarApi(caminho: string, corpo?: unknown): Promise<Response> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_API_MS)
  try {
    return await fetch(caminho, {
      method: corpo === undefined ? "GET" : "POST",
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "X-Modo-Local-Token": lerToken(),
        // Vai em toda chamada: é assim que a lista de "aparelhos conectados"
        // sabe o nome. encodeURIComponent porque header não aceita acento.
        "X-Modo-Local-Garcom": encodeURIComponent(lerNomeGarcom()),
      },
    })
  } finally {
    clearTimeout(timeoutId)
  }
}

function mensagemDeFalha(erro: unknown): string {
  return erro instanceof DOMException && erro.name === "AbortError" ? ERRO_SEM_RESPOSTA : ERRO_FORA_DA_REDE
}

// Escrita: sempre devolve {error}, nunca rejeita.
async function acao(caminho: string, corpo: unknown, erroPadrao: string): Promise<{ error: string | null; dados?: Record<string, unknown> }> {
  try {
    const resposta = await chamarApi(caminho, corpo)
    const dados = (await resposta.json().catch(() => ({}))) as Record<string, unknown>
    if (!resposta.ok) return { error: (dados.erro as string) || erroPadrao }
    return { error: null, dados }
  } catch (erro) {
    return { error: mensagemDeFalha(erro) }
  }
}

function precoDoItem(estado: EstadoLocal, itemCardapioId: string): number {
  return estado.cardapio.itensCardapio.find((i) => i.id === itemCardapioId)?.preco ?? 0
}

export function mapearMesas(estado: EstadoLocal): MesaComComandas[] {
  const agora = new Date().toISOString()
  return estado.cardapio.mesas
    .map((mesa) => ({
      id: mesa.id,
      nome: mesa.nome,
      qrToken: "",
      mesaPrincipalId: mesa.mesaPrincipalId ?? null,
      comandasAbertas: (estado.comandasPorMesa[mesa.id] ?? [])
        // Conta já fechada aqui: pro garçom a mesa está livre, mesmo antes de
        // confirmar com a nuvem.
        .filter((c) => !c.fechamentoPendente)
        .map((c) => ({
          id: c.id,
          idLocal: c.idLocal,
          nomeCliente: c.nomeCliente,
          codigoAcesso: null,
          abertaEm: c.abertaEm ?? agora,
          ultimaAtividadeEm: c.ultimaAtividadeEm ?? agora,
          quantidadePessoas: c.quantidadePessoas,
          quantidadeCriancas: c.quantidadeCriancas,
          total: c.subtotal,
          valorPago: c.valorJaPago,
          pagamentos: [],
          nota: [c.pendenteSincronizar ? "Pendente de sincronizar" : null, c.nomeGarcomAbertura ? `Aberta por ${c.nomeGarcomAbertura}` : null]
            .filter(Boolean)
            .join(" · "),
          itens: c.itens.map((item, i) => ({
            // Remover item endereça por pedido + posição (ver /api/remover-item).
            id: item.ref ? `${item.ref.origem}|${item.ref.pedidoId}|${item.ref.indice}` : `sem-ref|${c.id}|${i}`,
            nome: item.nome,
            quantidade: item.quantidade,
            precoUnitario: precoDoItem(estado, item.itemCardapioId),
            observacao: item.observacao || null,
            opcionais: item.opcionaisSelecionados ?? [],
          })),
        })),
    }))
    .sort(compararNomesMesa)
}

export function mapearCategorias(estado: EstadoLocal): Categoria[] {
  // aparencia traz a ordem do painel e a categoria oculta do cliente (a equipe vê).
  return (estado.aparencia?.categorias ?? estado.cardapio.categorias) as Categoria[]
}

export function mapearItens(estado: EstadoLocal): ItemCardapio[] {
  const itens = estado.aparencia?.itens ?? {}
  const posicao = new Map(Object.keys(itens).map((id, i) => [id, i]))
  return estado.cardapio.itensCardapio
    .map((i) => ({
      id: i.id,
      nome: i.nome,
      descricao: i.descricao ?? "",
      preco: i.preco,
      imagemUrl: itens[i.id]?.foto ?? "",
      videoUrl: "",
      fotoVerticalUrl: "",
      videoMiniUrl: "",
      categoriaId: i.categoriaId,
      tipoItem: "",
      esgotado: false,
      visivel: true,
      diaPromo: null,
      precoDe: itens[i.id]?.precoDe ?? null,
      gruposOpcionaisIds: i.gruposOpcionaisIds ?? [],
      receitaInsumos: [],
    }))
    .sort((a, b) => (posicao.get(a.id) ?? 0) - (posicao.get(b.id) ?? 0))
}

export function mapearGrupos(estado: EstadoLocal): GrupoOpcionais[] {
  return estado.cardapio.gruposOpcionais.map((g) => {
    const extra = estado.aparencia?.grupos[g.id]
    return {
      id: g.id,
      nome: g.nome,
      tipo: g.tipo,
      obrigatorio: g.obrigatorio,
      cobrarMaior: g.cobrarMaior ?? false,
      maxSelecoes: g.maxSelecoes ?? null,
      minSelecoes: extra?.minSelecoes ?? null,
      categoriaIds: [],
      opcoes: g.opcoes.map((o) => ({ ...o, diasSemana: extra?.diasPorOpcao[o.id] ?? null })),
    }
  })
}

export function criarFonteLocal(aoAtualizarEstado: (estado: EstadoLocal | null) => void): FonteMesas {
  let ultimoEstado: EstadoLocal | null = null
  let ultimasMesas: MesaComComandas[] = []
  let versaoUiCarregada: string | null = null

  // Aviso + poll podem disparar juntos: uma busca por vez (resposta fora de
  // ordem mostrava dado velho por cima do novo).
  let buscaEmCurso: Promise<MesaComComandas[]> | null = null

  async function buscar(): Promise<MesaComComandas[]> {
    try {
      const resposta = await chamarApi("/api/estado")
      if (resposta.status === 401) {
        localStorage.removeItem(CHAVE_TOKEN)
        location.reload()
        return ultimasMesas
      }
      const estado = (await resposta.json()) as EstadoLocal
      // Agente atualizado = tela nova: recarrega em vez de seguir com o código
      // antigo (o rascunho fica salvo no celular, não se perde).
      if (versaoUiCarregada === null) versaoUiCarregada = estado.versaoUi
      else if (estado.versaoUi && estado.versaoUi !== versaoUiCarregada) location.reload()
      ultimoEstado = estado
      ultimasMesas = mapearMesas(estado)
      aoAtualizarEstado(estado)
    } catch {
      // Um poll perdido não derruba a tela: segue com o último estado bom.
      aoAtualizarEstado(null)
    }
    return ultimasMesas
  }

  function buscarMesas(): Promise<MesaComComandas[]> {
    if (!buscaEmCurso) buscaEmCurso = buscar().finally(() => (buscaEmCurso = null))
    return buscaEmCurso
  }

  // A rota grava pessoas e crianças juntas; a tela edita uma de cada vez.
  function comandaAtual(comandaId: string): ComandaLocal | undefined {
    if (!ultimoEstado) return undefined
    return Object.values(ultimoEstado.comandasPorMesa)
      .flat()
      .find((c) => c.id === comandaId || c.idLocal === comandaId)
  }

  return {
    buscarMesas,

    assinarMudancas(aoMudar) {
      // PC avisa na hora (/api/eventos); o EventSource reconecta sozinho e o
      // poll cobre enquanto isso (Wi-Fi oscila, conexão cai calada).
      const eventos = new EventSource("/api/eventos?token=" + encodeURIComponent(lerToken()))
      eventos.onmessage = () => aoMudar()
      const poll = setInterval(aoMudar, INTERVALO_POLL_MS)
      return () => {
        eventos.close()
        clearInterval(poll)
      }
    },

    async abrirComanda(mesa, nomeCliente, quantidadePessoas, quantidadeCriancas) {
      const { error, dados } = await acao(
        "/api/abrir-comanda",
        { mesaId: mesa.id, nomeCliente, quantidadePessoas, quantidadeCriancas, nomeGarcom: lerNomeGarcom() },
        "Não deu pra abrir a comanda",
      )
      return { comandaId: (dados?.comandaId as string) ?? null, error }
    },

    async enviarPedidos(grupos) {
      const { error, dados } = await acao(
        "/api/pedidos-mesa",
        {
          nomeGarcom: lerNomeGarcom(),
          grupos: grupos.map((g) => ({
            comandaId: g.comandaId,
            itens: g.itens.map((l) => ({
              itemCardapioId: l.itemCardapioId,
              nome: l.nome,
              quantidade: l.quantidade,
              observacao: l.observacao,
              opcionaisSelecionados: l.opcionaisSelecionados,
            })),
          })),
        },
        "Não deu pra enviar",
      )
      if (error) return grupos.map((g) => ({ comandaId: g.comandaId, error }))
      const resultados = (dados?.resultados ?? []) as { comandaId: string; ok: boolean; erro?: string }[]
      return resultados.map((r) => ({ comandaId: r.comandaId, error: r.ok ? null : r.erro || "Não deu pra enviar" }))
    },

    async fecharComanda(comandaId, formaPagamento, taxaServicoAceita, desconto) {
      const { error } = await acao(
        "/api/fechar-comanda",
        { comandaId, formaPagamento, taxaServicoAceita, desconto, nomeGarcom: lerNomeGarcom() },
        "Não deu pra fechar a comanda",
      )
      if (error) return { error }
      // Prestação de contas automática: se a impressora falhar a conta continua
      // fechada, só avisa.
      const impressao = await acao("/api/imprimir-conta", { comandaId }, "erro desconhecido")
      if (impressao.error) alert(`Comanda fechada, mas não deu pra imprimir a conta: ${impressao.error}`)
      return { error: null }
    },

    atualizarQuantidadePessoas(comandaId, quantidade) {
      const c = comandaAtual(comandaId)
      return acao("/api/comanda-quantidade", { comandaId, quantidadePessoas: quantidade, quantidadeCriancas: c?.quantidadeCriancas ?? 0 }, "Não deu pra salvar")
    },

    atualizarQuantidadeCriancas(comandaId, quantidade) {
      const c = comandaAtual(comandaId)
      return acao("/api/comanda-quantidade", { comandaId, quantidadePessoas: c?.quantidadePessoas ?? 1, quantidadeCriancas: quantidade }, "Não deu pra salvar")
    },

    removerItem(itemId) {
      const [origem, pedidoId, indice] = itemId.split("|")
      return acao("/api/remover-item", { origem, pedidoId, indice: Number(indice) }, "Não deu pra remover o item")
    },

    imprimirConta: (comandaId) => acao("/api/imprimir-conta", { comandaId }, "Não deu pra imprimir a conta"),

    imprimeSoNoAgente: true,
    confirmaAoFechar: true,
  }
}
