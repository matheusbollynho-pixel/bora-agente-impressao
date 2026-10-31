import { createServer, type IncomingMessage, type ServerResponse } from "http"
import { existsSync, readFileSync } from "fs"
import { createHash } from "crypto"
import { join } from "path"
import { networkInterfaces } from "os"
import { lerConfig } from "./config"
import { healthCheck } from "./health-check"
import {
  abrirComandaLocal,
  adicionarPedidoLocal,
  atualizarQuantidadeComandaLocal,
  avancarStatusPedidoExistenteLocal,
  avancarStatusPedidoLocal,
  calcularTotalComandaLocal,
  cancelarPedidoExistenteLocal,
  cancelarPedidoLocal,
  estadoAtualParaUi,
  fecharComandaLocal,
  kanbanLocalParaUi,
  lerFila,
  removerItemPedidoNaoSincronizado,
  resolverMesaEComandaLocal,
  salvarFila,
  avisosFila,
  type FechamentoLocal,
  type ItemPedidoLocal,
} from "./fila-local"
import { removerItemNaNuvem, sincronizacaoEmAndamento, sincronizarModoLocal } from "./sync-modo-local"
import { imprimirContaLocalmente, imprimirPedidoModoLocalmente, imprimirPedidosDaMesaLocalmente, reimprimirPedidoLocal } from "./impressao-local"
import { registrarLog } from "./logger"
import { alertaImpressoras } from "./vigia-impressora"
import { aparenciaParaUi, caminhoFotoLocal, TIPO_POR_EXTENSAO_FOTO } from "./aparencia-local"

// A variável só existe pra testar sem brigar com o agente instalado no mesmo PC.
export const PORTA_MODO_LOCAL = Number(process.env.NOSSO_PORTA_MODO_LOCAL) || 4173

const PASTA_RENDERER_LOCAL = join(__dirname, "..", "renderer-local")
// Tela do garçom em React (mesma do painel online) — gerada por `npm run build:garcom`.
const PASTA_TELA_GARCOM = join(__dirname, "..", "renderer-garcom-dist")

const TIPO_POR_EXTENSAO: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".svg": "image/svg+xml",
  ...TIPO_POR_EXTENSAO_FOTO,
}

let servidor: ReturnType<typeof createServer> | null = null

// Faixas de IP privado típicas de rede doméstica/comercial (RFC 1918) — um
// PC com Wi-Fi + Ethernet + VPN ligados ao mesmo tempo tem várias interfaces
// "não internas", e a VPN/interface virtual não é a rede que o celular do
// garçom consegue alcançar. Não tem como saber com certeza qual é a "certa"
// sem sondar a rede de verdade, mas priorizar essas faixas evita o caso mais
// comum de QR apontando pra rede errada.
function pareceRedeLocalTipica(ip: string): boolean {
  return (
    ip.startsWith("192.168.") ||
    ip.startsWith("10.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  )
}

// IPs da rede local desse PC — mostrado na tela de configuração pro dono
// saber qual endereço passar pro garçom (mesma ideia do QR code que já
// usamos pra testar o site local). Ordenado com as faixas de rede local
// típicas primeiro — é o endereço no índice 0 que o QR code usa, então essa
// ordem decide qual rede o QR aponta quando o PC tem mais de uma interface.
export function enderecosLan(): string[] {
  const interfaces = networkInterfaces()
  const enderecos: string[] = []
  for (const nome of Object.keys(interfaces)) {
    for (const info of interfaces[nome] ?? []) {
      if (info.family === "IPv4" && !info.internal) enderecos.push(info.address)
    }
  }
  return enderecos.sort((a, b) => Number(pareceRedeLocalTipica(b)) - Number(pareceRedeLocalTipica(a)))
}

function enviarJson(res: ServerResponse, status: number, corpo: unknown): void {
  const texto = JSON.stringify(corpo)
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(texto) })
  res.end(texto)
}

// Tempo real PC → celulares (Server-Sent Events): cada tela do garçom/cozinha
// deixa /api/eventos aberto e recebe "mudou" sempre que a fila local é
// gravada; aí ela chama /api/estado ou /api/kanban na hora. O poll de 5s das
// telas continua como rede de segurança (Wi-Fi oscila, conexão cai calada).
const telasConectadas = new Set<ServerResponse>()
let avisoAgendado: ReturnType<typeof setTimeout> | null = null

function escreverPraTelas(texto: string): void {
  for (const res of telasConectadas) {
    if (res.destroyed || res.writableEnded) telasConectadas.delete(res)
    else res.write(texto)
  }
}

// Junta rajadas (um pedido grava a fila várias vezes seguidas) num aviso só.
avisosFila.on("mudou", () => {
  if (avisoAgendado) return
  avisoAgendado = setTimeout(() => {
    avisoAgendado = null
    escreverPraTelas("data: mudou\n\n")
  }, 150)
})

// Comentário a cada 25s mantém a conexão viva (roteador/navegador derrubam
// conexão parada).
setInterval(() => escreverPraTelas(": ping\n\n"), 25_000)

function abrirCanalEventos(req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" })
  res.write(": ok\n\n")
  telasConectadas.add(res)
  req.on("close", () => telasConectadas.delete(res))
}

function tokenValido(req: IncomingMessage): boolean {
  const token = lerConfig().tokenModoLocal
  if (!token) return false
  const enviado = req.headers["x-modo-local-token"]
  return typeof enviado === "string" && enviado === token
}

// Nome do garçom vem em TODA chamada agora (app.js/kanban.js mandam no
// header, não só nas rotas de escrita) — sem isso a lista de "aparelhos
// conectados" ficava "sem nome informado" até alguém fazer alguma ação,
// já que a maior parte do tráfego é só o poll de leitura a cada 5s.
function nomeGarcomDoHeader(req: IncomingMessage): string | null {
  const valor = req.headers["x-modo-local-garcom"]
  if (typeof valor !== "string" || !valor) return null
  try {
    const decodificado = decodeURIComponent(valor).trim()
    return decodificado || null
  } catch {
    return null
  }
}

// Monitor de aparelhos — o token de Modo Local é ÚNICO por restaurante (não
// por celular), então o servidor nunca teve como saber QUANTOS/QUAIS
// aparelhos estão de fato usando a rede local, só "o token é válido". Aqui
// rastreia por IP de origem (grátis, não depende de nada que o cliente
// mande) + nome do garçom quando disponível (enriquece só quando uma ação
// com nomeGarcom passa por ali). Em memória só — reinicia com o agente,
// não precisa persistir, é só um "quem tá ativo agora".
interface DispositivoVisto {
  ultimaAtividade: number
  ultimaRota: string
  nomeGarcom: string | null
}
const dispositivosVistos = new Map<string, DispositivoVisto>()

// Só os primeiros minutos de inatividade contam como "aparelho ainda por
// perto" — depois disso, mais provável que o celular só saiu do Wi-Fi ou
// trocou de tela, não vale mostrar como "conectado".
const JANELA_DISPOSITIVO_ATIVO_MS = 2 * 60 * 1000

// "Central" = o próprio PC do agente (localhost ou o IP dele mesmo na rede).
// Remover item já enviado é só daqui — nunca dos celulares dos garçons. O
// endereço de origem vem do socket TCP, não dá pra um aparelho da rede
// fingir que é o PC.
function ehCentral(req: IncomingMessage): boolean {
  const ip = ipDoCliente(req)
  return ip === "127.0.0.1" || ip === "::1" || enderecosLan().includes(ip)
}

function ipDoCliente(req: IncomingMessage): string {
  // Node prefixa endereço IPv4 mapeado em IPv6 com "::ffff:" — tira isso
  // pra mostrar só o IP de verdade (ex: 192.168.1.42, não ::ffff:192.168.1.42).
  const ip = req.socket.remoteAddress ?? "desconhecido"
  return ip.replace(/^::ffff:/, "")
}

function registrarAtividadeDispositivo(ip: string, rota: string, nomeGarcom?: string | null): void {
  const atual = dispositivosVistos.get(ip)
  dispositivosVistos.set(ip, {
    ultimaAtividade: Date.now(),
    ultimaRota: rota,
    nomeGarcom: nomeGarcom || atual?.nomeGarcom || null,
  })
}

export interface DispositivoConectado {
  ip: string
  nomeGarcom: string | null
  ultimaAtividade: string
  ultimaRota: string
}

export function listarDispositivosConectados(): DispositivoConectado[] {
  const agora = Date.now()
  const resultado: DispositivoConectado[] = []
  for (const [ip, info] of dispositivosVistos) {
    if (agora - info.ultimaAtividade > JANELA_DISPOSITIVO_ATIVO_MS) continue
    resultado.push({
      ip,
      nomeGarcom: info.nomeGarcom,
      ultimaAtividade: new Date(info.ultimaAtividade).toISOString(),
      ultimaRota: info.ultimaRota,
    })
  }
  return resultado.sort((a, b) => b.ultimaAtividade.localeCompare(a.ultimaAtividade))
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

// Impressão digital das telas (garçom/Kanban) — vai junto em /api/estado e
// /api/kanban. A página guarda a que carregou e se recarrega sozinha quando
// muda: sem isso, depois de uma atualização do agente os celulares ficavam
// rodando a tela antiga até alguém recarregar na mão (no-store só vale pra
// quando a página É recarregada).
const VERSAO_UI = (() => {
  try {
    const hash = createHash("md5")
    for (const arquivo of ["index.html", "app.js", "kanban.html", "kanban.js"]) hash.update(readFileSync(join(PASTA_RENDERER_LOCAL, arquivo)))
    if (existsSync(join(PASTA_TELA_GARCOM, "index.html"))) hash.update(readFileSync(join(PASTA_TELA_GARCOM, "index.html")))
    return hash.digest("hex").slice(0, 12)
  } catch {
    return "0"
  }
})()

// Arquivo com nome que muda a cada versão (assets do build, fotos pelo hash da
// URL): o navegador guarda à vontade — celular não baixa foto de novo a cada tela.
function servirArquivoImutavel(res: ServerResponse, caminho: string): void {
  try {
    const conteudo = readFileSync(caminho)
    res.writeHead(200, {
      "Content-Type": TIPO_POR_EXTENSAO[caminho.slice(caminho.lastIndexOf("."))] ?? "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable",
    })
    res.end(conteudo)
  } catch {
    res.writeHead(404)
    res.end("Não encontrado")
  }
}

function servirTelaGarcom(res: ServerResponse): void {
  const caminho = join(PASTA_TELA_GARCOM, "index.html")
  if (!existsSync(caminho)) return servirArquivoEstatico(res, "index.html")
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
  res.end(readFileSync(caminho))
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
    valorJaPago: comandaCache.valorJaPago,
    pedidosExistentes: comandaCache.pedidosExistentes,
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
  if (req.method === "GET" && url.pathname === "/") return servirTelaGarcom(res)
  // Tela antiga fica de reserva até a nova ser testada na loja.
  if (req.method === "GET" && url.pathname === "/classico") return servirArquivoEstatico(res, "index.html")
  if (req.method === "GET" && /^\/assets\/[\w.-]+$/.test(url.pathname)) return servirArquivoImutavel(res, join(PASTA_TELA_GARCOM, url.pathname))
  // Foto de cardápio é pública (a mesma do cardápio online) e <img> não manda header.
  if (req.method === "GET" && url.pathname.startsWith("/fotos/")) {
    const caminho = caminhoFotoLocal(url.pathname.slice("/fotos/".length))
    if (caminho) return servirArquivoImutavel(res, caminho)
    res.writeHead(404)
    res.end("Não encontrado")
    return
  }
  if (req.method === "GET" && url.pathname === "/app.js") return servirArquivoEstatico(res, "app.js")
  if (req.method === "GET" && url.pathname === "/kanban") return servirArquivoEstatico(res, "kanban.html")
  if (req.method === "GET" && url.pathname === "/kanban.js") return servirArquivoEstatico(res, "kanban.js")

  if (!url.pathname.startsWith("/api/")) {
    res.writeHead(404)
    res.end("Não encontrado")
    return
  }

  if (url.pathname === "/api/checar-token" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as { token?: string } | null
    const config = lerConfig()
    const ok = Boolean(config.tokenModoLocal) && corpo?.token === config.tokenModoLocal
    return enviarJson(res, ok ? 200 : 401, { ok, nomeRestaurante: ok ? config.nomeRestaurante || null : null })
  }

  // EventSource do navegador não manda header customizado — token vem na
  // query (mesmo token que já vai no link do QR do garçom).
  if (url.pathname === "/api/eventos" && req.method === "GET") {
    const tokenConfig = lerConfig().tokenModoLocal
    if (!tokenConfig || url.searchParams.get("token") !== tokenConfig) return enviarJson(res, 401, { erro: "Token inválido" })
    return abrirCanalEventos(req, res)
  }

  if (!tokenValido(req)) {
    return enviarJson(res, 401, { erro: "Token inválido" })
  }

  registrarAtividadeDispositivo(ipDoCliente(req), url.pathname, nomeGarcomDoHeader(req))

  if (url.pathname === "/api/estado" && req.method === "GET") {
    const estado = estadoAtualParaUi()
    return enviarJson(res, 200, { ...estado, online: healthCheck.estaOnline(), central: ehCentral(req), alertaImpressora: alertaImpressoras(), versaoUi: VERSAO_UI, aparencia: aparenciaParaUi() })
  }

  if (url.pathname === "/api/kanban" && req.method === "GET") {
    return enviarJson(res, 200, { pedidos: kanbanLocalParaUi(), online: healthCheck.estaOnline(), alertaImpressora: alertaImpressoras(), versaoUi: VERSAO_UI })
  }

  if (url.pathname === "/api/pedido-avancar-status" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as { pedidoId?: string } | null
    if (!corpo?.pedidoId) return enviarJson(res, 400, { erro: "Pedido é obrigatório" })
    const pedido = avancarStatusPedidoLocal(corpo.pedidoId)
    if (!pedido) return enviarJson(res, 404, { erro: "Pedido não encontrado" })
    if (healthCheck.estaOnline()) sincronizarModoLocal().catch(() => {})
    return enviarJson(res, 200, { statusPreparo: pedido.statusPreparo })
  }

  // Mesma ideia, pra um pedido que já existia no servidor ANTES do Modo
  // Local mirar essa comanda (somenteLeitura no Kanban) — sem isso, um
  // pedido já em andamento na hora que a internet caísse ficava travado
  // pra sempre sem jeito de marcar como pronto/finalizado offline.
  if (url.pathname === "/api/pedido-avancar-status-existente" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as { pedidoId?: string } | null
    if (!corpo?.pedidoId) return enviarJson(res, 400, { erro: "Pedido é obrigatório" })
    const resultado = avancarStatusPedidoExistenteLocal(corpo.pedidoId)
    if (!resultado) return enviarJson(res, 404, { erro: "Pedido não encontrado ou já finalizado" })
    if (healthCheck.estaOnline()) sincronizarModoLocal().catch(() => {})
    return enviarJson(res, 200, { statusPreparo: resultado.statusPreparo })
  }

  // Reimprimir a partir do Kanban local — útil quando o alerta de falha de
  // impressão aparece no cartão, ou quando o papel simplesmente acabou no
  // meio do pedido.
  if (url.pathname === "/api/pedido-reimprimir" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as { pedidoId?: string } | null
    if (!corpo?.pedidoId) return enviarJson(res, 400, { erro: "Pedido é obrigatório" })
    const resultado = await reimprimirPedidoLocal(corpo.pedidoId)
    if (!resultado.ok) return enviarJson(res, 502, { erro: resultado.erro ?? "Falha ao imprimir" })
    return enviarJson(res, 200, { ok: true })
  }

  // Cancelar um pedido (rodada) lançado pelo próprio Modo Local — pro
  // garçom desfazer um item lançado errado, com motivo obrigatório (mesmo
  // espírito do cancelamento online). Só vale pra pedido que passou por
  // aqui (tem id_local) — pedido pré-existente vai pela rota abaixo.
  if (url.pathname === "/api/pedido-cancelar" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as { pedidoId?: string; motivo?: string; nomeGarcom?: string } | null
    if (!corpo?.pedidoId || !corpo.motivo?.trim()) {
      return enviarJson(res, 400, { erro: "Pedido e motivo são obrigatórios" })
    }
    registrarAtividadeDispositivo(ipDoCliente(req), url.pathname, corpo.nomeGarcom)
    const pedido = cancelarPedidoLocal(corpo.pedidoId, corpo.motivo.trim(), corpo.nomeGarcom?.trim() || null)
    if (!pedido) return enviarJson(res, 404, { erro: "Pedido não encontrado" })
    registrarLog(
      "aviso",
      "modolocal",
      `Pedido cancelado — motivo: ${corpo.motivo.trim()}${corpo.nomeGarcom?.trim() ? ` (por ${corpo.nomeGarcom.trim()})` : ""}.`,
    )
    if (healthCheck.estaOnline()) sincronizarModoLocal().catch(() => {})
    return enviarJson(res, 200, { ok: true })
  }

  // Mesma ideia, pra um pedido que já existia no servidor ANTES do Modo
  // Local mirar essa comanda (somenteLeitura no Kanban) — sem isso, o
  // cliente pedindo pra cancelar um item já anotado antes da queda não
  // tinha jeito nenhum de ser atendido offline.
  if (url.pathname === "/api/pedido-cancelar-existente" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as { pedidoId?: string; motivo?: string; nomeGarcom?: string } | null
    if (!corpo?.pedidoId || !corpo.motivo?.trim()) {
      return enviarJson(res, 400, { erro: "Pedido e motivo são obrigatórios" })
    }
    registrarAtividadeDispositivo(ipDoCliente(req), url.pathname, corpo.nomeGarcom)
    const cancelamento = cancelarPedidoExistenteLocal(corpo.pedidoId, corpo.motivo.trim(), corpo.nomeGarcom?.trim() || null)
    if (!cancelamento) return enviarJson(res, 404, { erro: "Pedido não encontrado ou já finalizado/cancelado" })
    registrarLog(
      "aviso",
      "modolocal",
      `Pedido pré-existente cancelado — motivo: ${corpo.motivo.trim()}${corpo.nomeGarcom?.trim() ? ` (por ${corpo.nomeGarcom.trim()})` : ""}.`,
    )
    if (healthCheck.estaOnline()) sincronizarModoLocal().catch(() => {})
    return enviarJson(res, 200, { ok: true })
  }

  // Grupo mudou de tamanho depois que a comanda já foi aberta (mais gente
  // sentou, criança foi embora) — afeta couvert/brinquedoteca no
  // fechamento.
  if (url.pathname === "/api/comanda-quantidade" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as {
      comandaId?: string
      quantidadePessoas?: number
      quantidadeCriancas?: number
    } | null
    if (!corpo?.comandaId) return enviarJson(res, 400, { erro: "Comanda é obrigatória" })
    const comandaIdLocal = resolverComandaIdLocal(corpo.comandaId)
    if (!comandaIdLocal) return enviarJson(res, 404, { erro: "Comanda não encontrada" })
    const comanda = atualizarQuantidadeComandaLocal(
      comandaIdLocal,
      Math.max(0, corpo.quantidadePessoas ?? 0),
      Math.max(0, corpo.quantidadeCriancas ?? 0),
    )
    if (!comanda) return enviarJson(res, 404, { erro: "Comanda não encontrada" })
    if (healthCheck.estaOnline()) sincronizarModoLocal().catch(() => {})
    return enviarJson(res, 200, { quantidadePessoas: comanda.quantidadePessoas, quantidadeCriancas: comanda.quantidadeCriancas })
  }

  if (url.pathname === "/api/abrir-comanda" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as {
      mesaId?: string
      nomeCliente?: string
      quantidadePessoas?: number
      quantidadeCriancas?: number
      nomeGarcom?: string
    } | null
    if (!corpo?.mesaId) return enviarJson(res, 400, { erro: "Mesa é obrigatória" })
    registrarAtividadeDispositivo(ipDoCliente(req), url.pathname, corpo.nomeGarcom)

    const comanda = abrirComandaLocal({
      mesaId: corpo.mesaId,
      nomeCliente: corpo.nomeCliente?.trim() || null,
      quantidadePessoas: Math.max(1, corpo.quantidadePessoas ?? 1),
      quantidadeCriancas: Math.max(0, corpo.quantidadeCriancas ?? 0),
      nomeGarcomAbertura: corpo.nomeGarcom?.trim() || null,
    })
    const mesaNome = lerFila().cardapio.mesas.find((m) => m.id === corpo.mesaId)?.nome ?? "mesa"
    registrarLog(
      "info",
      "modolocal",
      `Comanda aberta em ${mesaNome}${corpo.nomeCliente?.trim() ? ` — ${corpo.nomeCliente.trim()}` : ""}${corpo.nomeGarcom?.trim() ? ` (por ${corpo.nomeGarcom.trim()})` : ""}.`,
    )
    if (healthCheck.estaOnline()) sincronizarModoLocal().catch(() => {})
    return enviarJson(res, 200, { comandaId: comanda.idLocal })
  }

  if (url.pathname === "/api/remover-item" && req.method === "POST") {
    if (!ehCentral(req)) return enviarJson(res, 403, { erro: "Remover item só pode ser feito na central (o PC do caixa)." })
    const corpo = (await lerCorpoJson(req).catch(() => null)) as {
      origem?: "local" | "nuvem"
      pedidoId?: string
      indice?: number
    } | null
    if (!corpo?.pedidoId || typeof corpo.indice !== "number" || (corpo.origem !== "local" && corpo.origem !== "nuvem")) {
      return enviarJson(res, 400, { erro: "Pedido e item são obrigatórios" })
    }
    // A sincronização lê o pedido e manda pro servidor — editar no meio
    // disso podia mandar a versão com o item e marcar como sincronizado.
    if (sincronizacaoEmAndamento()) return enviarJson(res, 409, { erro: "Sincronizando agora — tenta de novo em alguns segundos." })

    let idLocalNuvem: string | null = null
    let itemNuvem: ItemPedidoLocal | null = null
    if (corpo.origem === "local") {
      const local = removerItemPedidoNaoSincronizado(corpo.pedidoId, corpo.indice)
      if (local.ok) {
        registrarLog("info", "modolocal", `Central removeu 1 item de um pedido ainda não sincronizado${local.pedidoRemovido ? " (era o último — pedido cancelado)" : ""}.`)
        return enviarJson(res, 200, { ok: true })
      }
      if (!local.jaSincronizado) return enviarJson(res, 404, { erro: local.erro })
      const pedido = lerFila().pedidos.find((p) => p.idLocal === corpo.pedidoId)
      idLocalNuvem = corpo.pedidoId
      itemNuvem = pedido?.itens[corpo.indice] ?? null
    } else {
      const fila = lerFila()
      const pedido = [...fila.comandas.flatMap((c) => c.pedidosExistentes ?? []), ...fila.cardapio.comandasAbertas.flatMap((c) => c.pedidosExistentes ?? [])].find(
        (p) => p.id === corpo.pedidoId,
      )
      itemNuvem = pedido?.itens[corpo.indice] ?? null
    }
    if (!itemNuvem) return enviarJson(res, 404, { erro: "Item não encontrado" })
    if (!healthCheck.estaOnline()) {
      return enviarJson(res, 409, {
        erro: "Sem internet: esse pedido já está no sistema, então o item só pode ser removido quando a internet voltar. Se precisar agora, cancele o pedido inteiro no Kanban e lance de novo.",
      })
    }
    const resultado = await removerItemNaNuvem({
      pedidoId: corpo.origem === "nuvem" ? corpo.pedidoId : null,
      idLocal: idLocalNuvem,
      item: itemNuvem,
    })
    if (!resultado.ok) return enviarJson(res, 400, { erro: resultado.erro })
    registrarLog("info", "modolocal", `Central removeu "${itemNuvem.nome}" de um pedido${resultado.resultado === "pedido_cancelado" ? " (era o último — pedido cancelado)" : ""}.`)
    return enviarJson(res, 200, { ok: true })
  }

  // "Enviar tudo" do rascunho da mesa: um pedido por comanda, impressos
  // juntos (um papel por impressora, separado por cliente). Comanda que
  // falhar (fechada, sumiu) volta no resultado e os itens dela continuam no
  // rascunho do garçom; as outras seguem normalmente.
  if (url.pathname === "/api/pedidos-mesa" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as {
      grupos?: { comandaId?: string; itens?: ItemPedidoLocal[] }[]
      nomeGarcom?: string
    } | null
    if (!corpo?.grupos || corpo.grupos.length === 0) return enviarJson(res, 400, { erro: "Nenhum pedido pra enviar" })
    registrarAtividadeDispositivo(ipDoCliente(req), url.pathname, corpo.nomeGarcom)

    const nomeGarcom = corpo.nomeGarcom?.trim() || null
    const resultados: { comandaId: string; ok: boolean; erro?: string }[] = []
    const criados: ReturnType<typeof adicionarPedidoLocal>[] = []
    for (const grupo of corpo.grupos) {
      const comandaId = grupo.comandaId ?? ""
      if (!grupo.comandaId || !grupo.itens || grupo.itens.length === 0) {
        resultados.push({ comandaId, ok: false, erro: "Comanda e itens são obrigatórios" })
        continue
      }
      const comandaIdLocal = resolverComandaIdLocal(grupo.comandaId)
      if (!comandaIdLocal) {
        resultados.push({ comandaId, ok: false, erro: "Comanda não encontrada" })
        continue
      }
      if (lerFila().comandas.find((c) => c.idLocal === comandaIdLocal)?.fechamento) {
        resultados.push({ comandaId, ok: false, erro: "Essa comanda já foi fechada. Abra uma comanda nova pra lançar o pedido." })
        continue
      }
      criados.push(adicionarPedidoLocal(comandaIdLocal, grupo.itens, nomeGarcom))
      resultados.push({ comandaId, ok: true })
    }

    if (criados.length > 0) {
      const { mesaNome } = resolverMesaEComandaLocal(criados[0].comandaIdLocal)
      registrarLog("info", "modolocal", `Pedidos lançados em ${mesaNome ?? "mesa"} — ${criados.length} cliente(s) de uma vez${nomeGarcom ? ` (por ${nomeGarcom})` : ""}.`)
      // Mesma ordem do pedido avulso: imprime (e marca os setores) ANTES de
      // sincronizar.
      await imprimirPedidosDaMesaLocalmente(criados)
      if (healthCheck.estaOnline()) sincronizarModoLocal().catch(() => {})
    }
    return enviarJson(res, 200, { resultados })
  }

  if (url.pathname === "/api/pedido" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as {
      comandaId?: string
      itens?: ItemPedidoLocal[]
      nomeGarcom?: string
    } | null
    if (!corpo?.comandaId || !corpo.itens || corpo.itens.length === 0) {
      return enviarJson(res, 400, { erro: "Comanda e itens são obrigatórios" })
    }
    registrarAtividadeDispositivo(ipDoCliente(req), url.pathname, corpo.nomeGarcom)

    const comandaIdLocal = resolverComandaIdLocal(corpo.comandaId)
    if (!comandaIdLocal) return enviarJson(res, 404, { erro: "Comanda não encontrada" })
    // Tela já desabilita o botão, mas uma tela desatualizada (outro aparelho
    // fechou a conta há poucos segundos) ainda conseguia lançar pedido numa
    // comanda já fechada — item que nunca seria cobrado.
    if (lerFila().comandas.find((c) => c.idLocal === comandaIdLocal)?.fechamento) {
      return enviarJson(res, 409, { erro: "Essa comanda já foi fechada. Abra uma comanda nova pra lançar o pedido." })
    }

    const pedido = adicionarPedidoLocal(comandaIdLocal, corpo.itens, corpo.nomeGarcom?.trim() || null)
    const { mesaNome: mesaNomePedido } = resolverMesaEComandaLocal(comandaIdLocal)
    const totalItensPedido = corpo.itens.reduce((soma, i) => soma + i.quantidade, 0)
    registrarLog(
      "info",
      "modolocal",
      `Pedido lançado em ${mesaNomePedido ?? "mesa"} — ${totalItensPedido} ite${totalItensPedido === 1 ? "m" : "ns"}${corpo.nomeGarcom?.trim() ? ` (por ${corpo.nomeGarcom.trim()})` : ""}.`,
    )
    // Imprime na hora, ANTES de tentar sincronizar — precisa terminar (e
    // marcar quais setores já imprimiram) antes da sincronização ler esse
    // valor, senão o motor online podia reimprimir por não ver a marca ainda.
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

  // "Imprimir conta" — o garçom mostra/entrega pro cliente conferir antes
  // de fechar, mesma ação que já existia no painel online. Sob demanda, não
  // bloqueia o fechamento se falhar (o garçom só tenta de novo ou fecha
  // sem imprimir).
  if (url.pathname === "/api/imprimir-conta" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as { comandaId?: string } | null
    if (!corpo?.comandaId) return enviarJson(res, 400, { erro: "Comanda é obrigatória" })
    const comandaIdLocal = resolverComandaIdLocal(corpo.comandaId)
    if (!comandaIdLocal) return enviarJson(res, 404, { erro: "Comanda não encontrada" })
    const resultado = await imprimirContaLocalmente(comandaIdLocal)
    if (!resultado.ok) return enviarJson(res, 502, { erro: resultado.erro ?? "Falha ao imprimir" })
    return enviarJson(res, 200, { ok: true })
  }

  if (url.pathname === "/api/fechar-comanda" && req.method === "POST") {
    const corpo = (await lerCorpoJson(req).catch(() => null)) as {
      comandaId?: string
      formaPagamento?: FechamentoLocal["formaPagamento"]
      taxaServicoAceita?: boolean
      desconto?: number
      nomeGarcom?: string
    } | null
    if (!corpo?.comandaId || !corpo.formaPagamento) {
      return enviarJson(res, 400, { erro: "Comanda e forma de pagamento são obrigatórios" })
    }
    if (!["dinheiro", "pix", "cartao"].includes(corpo.formaPagamento)) {
      return enviarJson(res, 400, { erro: "Forma de pagamento inválida" })
    }
    registrarAtividadeDispositivo(ipDoCliente(req), url.pathname, corpo.nomeGarcom)

    const comandaIdLocal = resolverComandaIdLocal(corpo.comandaId)
    if (!comandaIdLocal) return enviarJson(res, 404, { erro: "Comanda não encontrada" })

    const comanda = fecharComandaLocal(comandaIdLocal, {
      formaPagamento: corpo.formaPagamento,
      taxaServicoAceita: corpo.taxaServicoAceita ?? true,
      desconto: Math.max(0, corpo.desconto ?? 0),
      nomeGarcom: corpo.nomeGarcom?.trim() || null,
    })
    if (!comanda) return enviarJson(res, 404, { erro: "Comanda não encontrada" })

    registrarLog(
      "info",
      "modolocal",
      `Comanda fechada — ${corpo.formaPagamento}${corpo.desconto ? `, desconto de ${corpo.desconto}` : ""}${corpo.nomeGarcom?.trim() ? ` (por ${corpo.nomeGarcom.trim()})` : ""}. Aguardando confirmação do servidor.`,
    )
    if (healthCheck.estaOnline()) sincronizarModoLocal().catch(() => {})
    return enviarJson(res, 200, { ok: true })
  }

  res.writeHead(404)
  res.end("Não encontrado")
}

// Quantas vezes já tentou religar seguidas sem sucesso — zera assim que uma
// tentativa efetivamente consegue escutar a porta de novo.
let tentativasReligar = 0
const MAX_TENTATIVAS_RELIGAR = 5
const INTERVALO_RELIGAR_MS = 5000

function criarEIniciarServidor(): void {
  servidor = createServer((req, res) => {
    tratarRequisicao(req, res).catch((erro) => {
      registrarLog("erro", "sistema", `Modo Local: erro no servidor local — ${erro instanceof Error ? erro.message : erro}`)
      if (!res.headersSent) enviarJson(res, 500, { erro: "Erro interno" })
    })
  })

  // Sem isso, um erro no socket (ex: porta 4173 já em uso) sobe como evento
  // 'error' sem listener no http.Server — o Node trata isso como exceção não
  // tratada e derruba o processo Electron INTEIRO, matando a impressão
  // normal junto com o Modo Local. Loga e tenta religar em vez de deixar
  // cair o agente inteiro por causa só do servidor local.
  servidor.on("error", (erro: NodeJS.ErrnoException) => {
    registrarLog(
      "erro",
      "sistema",
      `Modo Local: servidor local caiu (${erro.code ?? erro.message}) — tentando religar em ${INTERVALO_RELIGAR_MS / 1000}s.`,
    )
    servidor = null
    tentativasReligar++
    if (tentativasReligar <= MAX_TENTATIVAS_RELIGAR) {
      setTimeout(criarEIniciarServidor, INTERVALO_RELIGAR_MS)
    } else {
      registrarLog(
        "erro",
        "sistema",
        "Modo Local: não deu pra religar o servidor local depois de várias tentativas — indisponível até reiniciar o agente manualmente.",
      )
    }
  })

  servidor.listen(PORTA_MODO_LOCAL, "0.0.0.0", () => {
    tentativasReligar = 0
    const enderecos = enderecosLan().map((ip) => `http://${ip}:${PORTA_MODO_LOCAL}`)
    registrarLog("info", "sistema", `Modo Local no ar: ${enderecos.join(", ") || "sem rede local ainda"}`)
  })
}

export function iniciarServidorLocal(): void {
  if (servidor) return
  criarEIniciarServidor()
}
