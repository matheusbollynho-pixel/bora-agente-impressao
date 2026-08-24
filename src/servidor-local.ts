import { createServer, type IncomingMessage, type ServerResponse } from "http"
import { readFileSync } from "fs"
import { join } from "path"
import { networkInterfaces } from "os"
import { lerConfig } from "./config"
import { healthCheck } from "./health-check"
import {
  abrirComandaLocal,
  adicionarPedidoLocal,
  calcularTotalComandaLocal,
  estadoAtualParaUi,
  fecharComandaLocal,
  lerFila,
  salvarFila,
  type FechamentoLocal,
  type ItemPedidoLocal,
} from "./fila-local"
import { sincronizarModoLocal } from "./sync-modo-local"
import { imprimirPedidoModoLocalmente } from "./impressao-local"
import { registrarLog } from "./logger"

export const PORTA_MODO_LOCAL = 4173

const PASTA_RENDERER_LOCAL = join(__dirname, "..", "renderer-local")

const TIPO_POR_EXTENSAO: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
}

let servidor: ReturnType<typeof createServer> | null = null

// IPs da rede local desse PC — mostrado na tela de configuração pro dono
// saber qual endereço passar pro garçom (mesma ideia do QR code que já
// usamos pra testar o site local).
export function enderecosLan(): string[] {
  const interfaces = networkInterfaces()
  const enderecos: string[] = []
  for (const nome of Object.keys(interfaces)) {
    for (const info of interfaces[nome] ?? []) {
      if (info.family === "IPv4" && !info.internal) enderecos.push(info.address)
    }
  }
  return enderecos
}

function enviarJson(res: ServerResponse, status: number, corpo: unknown): void {
  const texto = JSON.stringify(corpo)
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(texto) })
  res.end(texto)
}

function tokenValido(req: IncomingMessage): boolean {
  const token = lerConfig().tokenModoLocal
  if (!token) return false
  const enviado = req.headers["x-modo-local-token"]
  return typeof enviado === "string" && enviado === token
}

async function lerCorpoJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let dados = ""
    req.on("data", (pedaco) => {
      dados += pedaco
      if (dados.length > 1_000_000) req.destroy() // ~1MB — um pedido de mesa nunca chega perto disso
    })
    req.on("end", () => {
      try {
        resolve(dados ? JSON.parse(dados) : {})
      } catch (erro) {
        reject(erro)
      }
    })
    req.on("error", reject)
  })
}

function servirArquivoEstatico(res: ServerResponse, caminhoRelativo: string): void {
  const caminho = join(PASTA_RENDERER_LOCAL, caminhoRelativo)
  const extensao = caminho.slice(caminho.lastIndexOf("."))
  try {
    const conteudo = readFileSync(caminho)
    // Sem isso, o navegador do celular do garçom guarda a página em cache e
    // continua mostrando a versão antiga depois que o agente é atualizado —
    // achado numa sessão de teste real (tela desatualizada, "Enviar" com
    // comportamento de uma versão anterior do app.js).
    res.writeHead(200, {
      "Content-Type": TIPO_POR_EXTENSAO[extensao] ?? "application/octet-stream",
      "Cache-Control": "no-store",
    })
    res.end(conteudo)
  } catch {
    res.writeHead(404)
    res.end("Não encontrado")
  }
}

// O front manda o id que está mostrando (pode ser o id_local de uma comanda
// aberta agora mesmo, ou o id real de uma comanda que já existia antes do
// Modo Local) — resolve pra qual ComandaLocal.idLocal isso corresponde,
// criando um registro-espelho (com quantidade de pessoas/crianças e total já
// existente, necessários pro cálculo de fechamento) se for um id externo.
// Compartilhado entre /api/pedido, /api/comanda-total e /api/fechar-comanda
// — os três precisam resolver a mesma comanda do mesmo jeito.
function resolverComandaIdLocal(comandaId: string): string | null {
  const fila = lerFila()
  const existente = fila.comandas.find((c) => c.idLocal === comandaId || c.idReal === comandaId)
  if (existente) return existente.idLocal

  const comandaCache = fila.cardapio.comandasAbertas.find((c) => c.id === comandaId)
  if (!comandaCache) return null

  const nova = abrirComandaLocal({
    mesaId: comandaCache.mesaId,
    nomeCliente: comandaCache.nomeCliente,
    quantidadePessoas: comandaCache.quantidadePessoas,
    quantidadeCriancas: comandaCache.quantidadeCriancas,
    valorItensExistente: comandaCache.valorItensExistente,
  })
  // Já nasce com o id real preenchido (a comanda já existe de verdade no
  // Supabase) — marcada sincronizada direto, só o que for lançado/fechado
  // dali pra frente que precisa passar pela fila.
  const filaAtual = lerFila()
  const alvo = filaAtual.comandas.find((c) => c.idLocal === nova.idLocal)
  if (alvo) {
    alvo.idReal = comandaCache.id
    alvo.status = "sincronizado"
    salvarFila(filaAtual)
  }
  return nova.idLocal
}

async function tratarRequisicao(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost")

  // Página e script são públicos (é a própria tela que pede o token pro
  // garçom digitar) — só as rotas /api/* exigem o token no header.
  if (req.method === "GET" && url.pathname === "/") return servirArquivoEstatico(res, "index.html")
  if (req.method === "GET" && url.pathname === "/app.js") return servirArquivoEstatico(res, "app.js")

  if (!url.pathname.startsWith("/api/")) {
    res.writeHead(404)
    res.end("Não encontrado")
    return
  }

  if (url.pathname === "/api/checar-token" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as { token?: string } | null
    const tokenConfigurado = lerConfig().tokenModoLocal
    const ok = Boolean(tokenConfigurado) && corpo?.token === tokenConfigurado
    return enviarJson(res, ok ? 200 : 401, { ok })
  }

  if (!tokenValido(req)) {
    return enviarJson(res, 401, { erro: "Token inválido" })
  }

  if (url.pathname === "/api/estado" && req.method === "GET") {
    const estado = estadoAtualParaUi()
    return enviarJson(res, 200, { ...estado, online: healthCheck.estaOnline() })
  }

  if (url.pathname === "/api/abrir-comanda" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as {
      mesaId?: string
      nomeCliente?: string
      quantidadePessoas?: number
      quantidadeCriancas?: number
    } | null
    if (!corpo?.mesaId) return enviarJson(res, 400, { erro: "Mesa é obrigatória" })

    const comanda = abrirComandaLocal({
      mesaId: corpo.mesaId,
      nomeCliente: corpo.nomeCliente?.trim() || null,
      quantidadePessoas: Math.max(1, corpo.quantidadePessoas ?? 1),
      quantidadeCriancas: Math.max(0, corpo.quantidadeCriancas ?? 0),
    })
    if (healthCheck.estaOnline()) sincronizarModoLocal().catch(() => {})
    return enviarJson(res, 200, { comandaId: comanda.idLocal })
  }

  if (url.pathname === "/api/pedido" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as { comandaId?: string; itens?: ItemPedidoLocal[] } | null
    if (!corpo?.comandaId || !corpo.itens || corpo.itens.length === 0) {
      return enviarJson(res, 400, { erro: "Comanda e itens são obrigatórios" })
    }

    const comandaIdLocal = resolverComandaIdLocal(corpo.comandaId)
    if (!comandaIdLocal) return enviarJson(res, 404, { erro: "Comanda não encontrada" })

    const pedido = adicionarPedidoLocal(comandaIdLocal, corpo.itens)
    // Imprime na hora, ANTES de tentar sincronizar — precisa terminar (e
    // marcar impressoLocalmente) antes da sincronização ler esse valor,
    // senão o motor online podia reimprimir por não ver a marca ainda.
    await imprimirPedidoModoLocalmente(pedido)
    if (healthCheck.estaOnline()) sincronizarModoLocal().catch(() => {})
    return enviarJson(res, 200, { pedidoId: pedido.idLocal })
  }

  // Prévia do total antes de mostrar a tela de fechamento pro garçom — só
  // leitura, não muda nada. O total de VERDADE é sempre recalculado do zero
  // pelo servidor na hora de sincronizar (fechar_comanda_local); isso aqui é
  // só pra não fechar "no escuro".
  if (url.pathname === "/api/comanda-total" && req.method === "GET") {
    const comandaId = url.searchParams.get("comandaId")
    if (!comandaId) return enviarJson(res, 400, { erro: "Comanda é obrigatória" })
    const comandaIdLocal = resolverComandaIdLocal(comandaId)
    if (!comandaIdLocal) return enviarJson(res, 404, { erro: "Comanda não encontrada" })
    const total = calcularTotalComandaLocal(comandaIdLocal)
    if (!total) return enviarJson(res, 404, { erro: "Comanda não encontrada" })
    return enviarJson(res, 200, { ...total, taxaServicoAtiva: lerFila().cardapio.configuracaoFechamento.taxaServicoAtiva })
  }

  if (url.pathname === "/api/fechar-comanda" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as {
      comandaId?: string
      formaPagamento?: FechamentoLocal["formaPagamento"]
      taxaServicoAceita?: boolean
      desconto?: number
    } | null
    if (!corpo?.comandaId || !corpo.formaPagamento) {
      return enviarJson(res, 400, { erro: "Comanda e forma de pagamento são obrigatórios" })
    }
    if (!["dinheiro", "pix", "cartao"].includes(corpo.formaPagamento)) {
      return enviarJson(res, 400, { erro: "Forma de pagamento inválida" })
    }

    const comandaIdLocal = resolverComandaIdLocal(corpo.comandaId)
    if (!comandaIdLocal) return enviarJson(res, 404, { erro: "Comanda não encontrada" })

    const comanda = fecharComandaLocal(comandaIdLocal, {
      formaPagamento: corpo.formaPagamento,
      taxaServicoAceita: corpo.taxaServicoAceita ?? true,
      desconto: Math.max(0, corpo.desconto ?? 0),
    })
    if (!comanda) return enviarJson(res, 404, { erro: "Comanda não encontrada" })

    registrarLog("info", "sincronizacao", "Modo Local: fechamento de comanda registrado, aguardando confirmação do servidor.")
    if (healthCheck.estaOnline()) sincronizarModoLocal().catch(() => {})
    return enviarJson(res, 200, { ok: true })
  }

  res.writeHead(404)
  res.end("Não encontrado")
}

export function iniciarServidorLocal(): void {
  if (servidor) return
  servidor = createServer((req, res) => {
    tratarRequisicao(req, res).catch((erro) => {
      registrarLog("erro", "sistema", `Modo Local: erro no servidor local — ${erro instanceof Error ? erro.message : erro}`)
      if (!res.headersSent) enviarJson(res, 500, { erro: "Erro interno" })
    })
  })
  servidor.listen(PORTA_MODO_LOCAL, "0.0.0.0")
}
