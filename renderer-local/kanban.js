const CHAVE_TOKEN = "nosso_modo_local_token"
const CHAVE_NOME_GARCOM = "nosso_modo_local_garcom"
const INTERVALO_POLL_MS = 5000

const telaLogin = document.getElementById("telaLogin")
const telaPrincipal = document.getElementById("telaPrincipal")
const campoTokenLogin = document.getElementById("campoTokenLogin")
const botaoEntrar = document.getElementById("botaoEntrar")
const mensagemLogin = document.getElementById("mensagemLogin")
const faixaConexao = document.getElementById("faixaConexao")
const textoConexao = document.getElementById("textoConexao")
const quadro = document.getElementById("quadro")
const tituloRestaurante = document.getElementById("tituloRestaurante")
const subtituloGarcom = document.getElementById("subtituloGarcom")

let token = localStorage.getItem(CHAVE_TOKEN) || ""
let nomeRestaurante = ""
let nomeGarcom = localStorage.getItem(CHAVE_NOME_GARCOM) || ""

// Mesmo nome usado na tela do garçom (mesma chave de localStorage) — se for
// o mesmo aparelho, não pergunta de novo. Quem mexe no Kanban costuma ser
// cozinha, não garçom, mas o nome serve igual pra saber quem cancelou o quê.
function garantirNomeGarcom() {
  if (!nomeGarcom) {
    const digitado = prompt("Seu nome (aparece em cancelamentos que você fizer):", "")
    if (digitado && digitado.trim()) {
      nomeGarcom = digitado.trim()
      localStorage.setItem(CHAVE_NOME_GARCOM, nomeGarcom)
    }
  }
  atualizarCabecalho()
}

function atualizarCabecalho() {
  tituloRestaurante.textContent = nomeRestaurante ? `${nomeRestaurante} — Kanban` : "Kanban Local"
  subtituloGarcom.textContent = nomeGarcom ? `Você: ${nomeGarcom} (trocar)` : "Toque pra informar seu nome"
}

subtituloGarcom.addEventListener("click", () => {
  const digitado = prompt("Seu nome (aparece em cancelamentos que você fizer):", nomeGarcom)
  if (digitado === null) return
  nomeGarcom = digitado.trim()
  if (nomeGarcom) localStorage.setItem(CHAVE_NOME_GARCOM, nomeGarcom)
  else localStorage.removeItem(CHAVE_NOME_GARCOM)
  atualizarCabecalho()
})

// Mesma ordem/rótulo do kanban online (components/painel/kanban-board.tsx +
// order-card.tsx) pra mesa — "saiu_entrega" é rotulado "Pronto" porque não
// existe "saiu pra entrega" numa mesa, é só o próximo passo depois de
// preparando.
const COLUNAS = [
  { status: "recebido", titulo: "Recebido", rotuloBotao: "Iniciar preparo" },
  { status: "preparando", titulo: "Preparando", rotuloBotao: "Pronto" },
  { status: "saiu_entrega", titulo: "Pronto", rotuloBotao: "Finalizar" },
  { status: "finalizado", titulo: "Finalizado", rotuloBotao: null },
]

// Mesmo motivo do app.js do garçom: sem timeout, um blip de 1s na rede
// local deixava o fetch pendurado pra sempre.
const TIMEOUT_API_MS = 12000

function chamarApi(caminho, opcoes = {}) {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_API_MS)
  return fetch(caminho, {
    ...opcoes,
    signal: controller.signal,
    headers: {
      "Content-Type": "application/json",
      "X-Modo-Local-Token": token,
      // Mesma correção do app.js — sem isso o poll de /api/kanban a cada
      // 5s nunca informava o nome, e o aparelho aparecia "sem nome
      // informado" na lista de conectados até alguém cancelar um pedido.
      "X-Modo-Local-Garcom": encodeURIComponent(nomeGarcom || ""),
      ...(opcoes.headers || {}),
    },
  }).finally(() => clearTimeout(timeoutId))
}

async function validarEEntrar(valor) {
  if (!valor) return false
  try {
    const resposta = await fetch("/api/checar-token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: valor }),
    })
    const dados = await resposta.json()
    if (!dados.ok) return false
    token = valor
    localStorage.setItem(CHAVE_TOKEN, token)
    nomeRestaurante = dados.nomeRestaurante || ""
    iniciarTelaPrincipal()
    return true
  } catch {
    return false
  }
}

async function tentarEntrar() {
  const valor = campoTokenLogin.value.trim()
  if (!valor) return
  botaoEntrar.disabled = true
  mensagemLogin.textContent = "Verificando..."
  mensagemLogin.className = ""
  const ok = await validarEEntrar(valor)
  if (!ok) {
    mensagemLogin.textContent = "Token inválido ou não deu pra conectar no agente — confere o token e se está na mesma rede Wi-Fi."
    mensagemLogin.className = "erro"
    botaoEntrar.disabled = false
  }
}

// Áudio criado só depois de um clique de verdade (botão Entrar) — navegador
// bloqueia som iniciado sozinho sem gesto do usuário. Uma vez desbloqueado
// aqui, o resto da sessão consegue tocar sozinho no poll de 5s.
let audioContext = null
function iniciarAudio() {
  if (audioContext) return
  try {
    audioContext = new (window.AudioContext || window.webkitAudioContext)()
  } catch {
    // Sem suporte — o alerta sonoro só não toca, o resto do Kanban continua normal.
  }
}

// Achado revisando as duas telas com o dono: sem som nenhum, a cozinha só
// percebe pedido novo se estiver olhando a tela bem na hora — fácil de
// perder num rush. Dois beeps curtos (subindo de tom) toda vez que um
// pedido novo aparece em "Recebido".
function tocarAlerta() {
  if (!audioContext) return
  const tocarBeep = (frequencia, atraso) => {
    setTimeout(() => {
      const osc = audioContext.createOscillator()
      const ganho = audioContext.createGain()
      osc.connect(ganho)
      ganho.connect(audioContext.destination)
      osc.frequency.value = frequencia
      ganho.gain.setValueAtTime(0.25, audioContext.currentTime)
      ganho.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + 0.35)
      osc.start()
      osc.stop(audioContext.currentTime + 0.35)
    }, atraso)
  }
  tocarBeep(880, 0)
  tocarBeep(1174, 220)
}

botaoEntrar.addEventListener("click", () => {
  iniciarAudio()
  tentarEntrar()
})
campoTokenLogin.addEventListener("keydown", (e) => e.key === "Enter" && tentarEntrar())

function iniciarTelaPrincipal() {
  iniciarAudio()
  garantirNomeGarcom()
  telaLogin.classList.add("oculto")
  telaPrincipal.classList.remove("oculto")
  const atualizar = emSerie(atualizarKanban)
  atualizar()
  setInterval(atualizar, INTERVALO_POLL_MS)
  escutarAvisosDoPc(atualizar)
}

// Mesma ideia do app.js: PC avisa na hora (/api/eventos), poll de 5s cobre
// enquanto o EventSource reconecta sozinho.
function escutarAvisosDoPc(atualizar) {
  const fonte = new EventSource("/api/eventos?token=" + encodeURIComponent(token))
  fonte.onmessage = () => atualizar()
}

function emSerie(fn) {
  let rodando = false
  let deNovo = false
  return async function rodar() {
    if (rodando) {
      deNovo = true
      return
    }
    rodando = true
    try {
      await fn()
    } finally {
      rodando = false
      if (deNovo) {
        deNovo = false
        rodar()
      }
    }
  }
}

let online = true

// Agente atualizado = telas novas: recarrega sozinho em vez de seguir com o
// código antigo (o rascunho da mesa fica salvo no celular, não se perde).
let versaoUiCarregada = null
function recarregarSeAgenteAtualizou(versaoUi) {
  if (!versaoUi) return
  if (versaoUiCarregada === null) versaoUiCarregada = versaoUi
  else if (versaoUi !== versaoUiCarregada) location.reload()
}
let alertaImpressora = null
let totalPendente = 0
let idsConhecidos = null // null = ainda não carregou nada, não toca alerta na primeira carga

async function atualizarKanban() {
  try {
    const resposta = await chamarApi("/api/kanban")
    if (resposta.status === 401) {
      localStorage.removeItem(CHAVE_TOKEN)
      location.reload()
      return
    }
    const dados = await resposta.json()
    online = dados.online
    recarregarSeAgenteAtualizou(dados.versaoUi)
    alertaImpressora = dados.alertaImpressora || null

    if (idsConhecidos) {
      const novosRecebidos = dados.pedidos.filter((p) => p.statusPreparo === "recebido" && !idsConhecidos.has(p.id))
      if (novosRecebidos.length > 0) tocarAlerta()
    }
    idsConhecidos = new Set(dados.pedidos.map((p) => p.id))

    renderizarConexao()
    renderizarQuadro(dados.pedidos)
  } catch {
    // Blip de rede — mantém o último quadro renderizado na tela.
  }
}

function renderizarConexao() {
  const bolinha = faixaConexao.querySelector(".bolinha")
  if (online) {
    bolinha.style.background = "#4caf7d"
    textoConexao.textContent = "Online"
  } else {
    bolinha.style.background = "#e2555c"
    textoConexao.textContent = "Sem internet — pedidos do garçom continuam chegando; pedidos pelo QR só quando a internet voltar"
  }
  renderizarAlertaImpressora(alertaImpressora)
}

// Impressora USB travada (fila do Windows parada) — vem do agente.
function renderizarAlertaImpressora(alerta) {
  const caixa = document.getElementById("alertaImpressora")
  caixa.hidden = !alerta
  caixa.textContent = alerta || ""
}


// Quando ESTA tela viu cada pedido pela primeira vez — "NOVO" é pelo que
// chegou agora na cozinha, não pelo horário do pedido (pedido do QR feito
// durante uma queda chegava minutos depois com a hora antiga e passava
// batido). Na primeira carga nada é "novo", senão a tela abriria toda
// marcada.
const PEDIDO_NOVO_MS = 90_000
const MINUTOS_ATENCAO = 10
const MINUTOS_ATRASADO = 20
const vistoPelaPrimeiraVez = new Map()
let primeiraCarga = true

function marcarVistos(pedidos) {
  for (const p of pedidos) {
    if (!vistoPelaPrimeiraVez.has(p.id)) vistoPelaPrimeiraVez.set(p.id, primeiraCarga ? 0 : Date.now())
  }
  primeiraCarga = false
}

function ehNovo(pedido) {
  return Date.now() - (vistoPelaPrimeiraVez.get(pedido.id) || 0) < PEDIDO_NOVO_MS
}

// "há X min" + cor: só enquanto a cozinha ainda tem o que fazer.
function tempoHtml(pedido, coluna) {
  if (coluna.status !== "recebido" && coluna.status !== "preparando") return ""
  const minutos = Math.max(0, Math.floor((Date.now() - new Date(pedido.criadoEm).getTime()) / 60_000))
  const classe = minutos >= MINUTOS_ATRASADO ? "tempo atrasado" : minutos >= MINUTOS_ATENCAO ? "tempo atencao" : "tempo"
  const texto = minutos < 1 ? "agora" : minutos < 60 ? `há ${minutos} min` : `há ${Math.floor(minutos / 60)}h${String(minutos % 60).padStart(2, "0")}`
  return `<div class="${classe}">${minutos >= MINUTOS_ATRASADO ? "⏰ ATRASADO · " : ""}${texto}</div>`
}

function formatarHora(iso) {
  return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
}

function renderizarQuadro(pedidos) {
  marcarVistos(pedidos)
  quadro.innerHTML = ""
  for (const coluna of COLUNAS) {
    const doStatus = pedidos.filter((p) => p.statusPreparo === coluna.status)
    const colEl = document.createElement("div")
    colEl.className = "coluna"
    colEl.innerHTML = `
      <div class="coluna-topo">
        <h2>${coluna.titulo}</h2>
        <span class="contagem">${doStatus.length}</span>
      </div>
    `
    if (doStatus.length === 0) {
      const vazio = document.createElement("div")
      vazio.className = "coluna-vazia"
      vazio.textContent = "Nenhum pedido"
      colEl.appendChild(vazio)
    } else {
      for (const pedido of doStatus) {
        colEl.appendChild(montarCartaoPedido(pedido, coluna))
      }
    }
    quadro.appendChild(colEl)
  }
}

function montarCartaoPedido(pedido, coluna) {
  const cartao = document.createElement("div")
  const novo = ehNovo(pedido) && coluna.status === "recebido"
  cartao.className = "cartao-pedido" + (novo ? " novo" : "")

  const itensHtml = pedido.itens
    .map((item) => {
      const opcionaisHtml = (item.opcionaisSelecionados || [])
        .map((g) => `<span class="opcional">${g.grupoNome}: ${g.opcoes.map((o) => o.nome).join(", ")}</span>`)
        .join("")
      // Observação é texto livre digitado pelo garçom — escapa antes de ir
      // pro innerHTML do tablet da cozinha.
      const obsHtml = item.observacao ? `<span class="observacao">Obs: ${escaparHtml(item.observacao)}</span>` : ""
      return `<div class="item-linha">${item.quantidade}x ${item.nome}${opcionaisHtml}${obsHtml}</div>`
    })
    .join("")

  const alertaHtml =
    pedido.impressaoFalhas && pedido.impressaoFalhas.length > 0
      ? `<div class="alerta-impressao">⚠ Não imprimiu em: ${pedido.impressaoFalhas.join(", ")} — avisa a cozinha ou reimprime na mão.</div>`
      : ""

  // Pedido que nunca vai conseguir sincronizar de verdade (ex: item apagado
  // do cardápio enquanto offline) — sem esse aviso, ele fica parecendo um
  // pedido normal pra sempre, a cozinha prepara e serve, mas o pedido nunca
  // entra no sistema/financeiro de verdade. Único jeito de resolver é
  // cancelar esse pedido (motivo já vem pronto abaixo).
  const alertaSincronizacaoHtml = pedido.erroSincronizacao
    ? `<div class="alerta-sincronizacao">⛔ Não vai sincronizar: ${pedido.erroSincronizacao}</div>`
    : ""

  // Pedido que já estava em andamento no servidor antes da queda — ainda dá
  // pra avançar o status por aqui (endereçado por id real, ver
  // avancarStatus), só não dá pra CANCELAR (sem id_local pra endereçar
  // aquela RPC, esse continua só cancelável pelo painel online).
  const tagSomenteLeituraHtml = pedido.somenteLeitura
    ? `<div class="tag-somente-leitura">🌐 Já estava em andamento no painel online</div>`
    : ""

  cartao.innerHTML = `
    <div class="topo">
      <div>
        <div class="mesa">${novo ? '<span class="tag-novo">NOVO</span> ' : ""}${pedido.mesaNome}</div>
        <div class="cliente">${pedido.nomeCliente || "Sem nome"}${pedido.nomeGarcom ? ` · ${pedido.nomeGarcom}` : ""}</div>
      </div>
      <div class="hora">${formatarHora(pedido.criadoEm)}</div>
    </div>
    ${tempoHtml(pedido, coluna)}
    <div class="itens">${itensHtml}</div>
    ${alertaHtml}
    ${alertaSincronizacaoHtml}
    ${tagSomenteLeituraHtml}
  `

  if (coluna.rotuloBotao) {
    const botao = document.createElement("button")
    botao.className = "botao-avancar"
    botao.textContent = coluna.rotuloBotao
    botao.addEventListener("click", () => avancarStatus(pedido.id, botao, pedido.somenteLeitura))
    cartao.appendChild(botao)
  }

  const botaoReimprimir = document.createElement("button")
  botaoReimprimir.className = "botao-reimprimir"
  botaoReimprimir.textContent = "🖨 Reimprimir"
  botaoReimprimir.addEventListener("click", () => reimprimirPedido(pedido.id, botaoReimprimir))
  cartao.appendChild(botaoReimprimir)

  // Finalizado não se cancela mais (a rota já recusava, mas o botão ficava
  // ali, grande, convidando toque errado).
  if (coluna.status !== "finalizado") {
    const botaoCancelar = document.createElement("button")
    botaoCancelar.className = "botao-cancelar"
    botaoCancelar.textContent = "Cancelar pedido"
    botaoCancelar.addEventListener("click", () => cancelarPedido(pedido.id, botaoCancelar, pedido.somenteLeitura))
    cartao.appendChild(botaoCancelar)
  }

  return cartao
}

async function cancelarPedido(pedidoId, botao, somenteLeitura) {
  const motivo = prompt("Motivo do cancelamento:", "")
  if (motivo === null) return
  if (!motivo.trim()) {
    alert("Motivo é obrigatório pra cancelar.")
    return
  }
  botao.disabled = true
  try {
    const rota = somenteLeitura ? "/api/pedido-cancelar-existente" : "/api/pedido-cancelar"
    const resposta = await chamarApi(rota, {
      method: "POST",
      body: JSON.stringify({ pedidoId, motivo: motivo.trim(), nomeGarcom }),
    })
    const dados = await resposta.json().catch(() => ({}))
    if (!resposta.ok) {
      alert(dados.erro || "Não deu pra cancelar")
      botao.disabled = false
      return
    }
    await atualizarKanban()
  } catch (erro) {
    botao.disabled = false
    if (erro?.name === "AbortError") {
      alert("Sem resposta do agente — confere se o pedido já sumiu do quadro antes de tentar de novo.")
    } else {
      alert("Não deu pra cancelar — confere a rede Wi-Fi.")
    }
  }
}

async function reimprimirPedido(pedidoId, botao) {
  botao.disabled = true
  const textoOriginal = botao.textContent
  botao.textContent = "Imprimindo..."
  try {
    const resposta = await chamarApi("/api/pedido-reimprimir", {
      method: "POST",
      body: JSON.stringify({ pedidoId }),
    })
    const dados = await resposta.json().catch(() => ({}))
    if (!resposta.ok) alert(dados.erro || "Não deu pra imprimir")
  } catch (erro) {
    if (erro?.name === "AbortError") {
      alert("Sem resposta do agente — confere o papel antes de tentar de novo.")
    } else {
      alert("Não deu pra imprimir — confere a rede Wi-Fi.")
    }
  } finally {
    botao.disabled = false
    botao.textContent = textoOriginal
  }
}

async function avancarStatus(pedidoId, botao, somenteLeitura) {
  botao.disabled = true
  try {
    const rota = somenteLeitura ? "/api/pedido-avancar-status-existente" : "/api/pedido-avancar-status"
    const resposta = await chamarApi(rota, {
      method: "POST",
      body: JSON.stringify({ pedidoId }),
    })
    if (!resposta.ok) {
      const dados = await resposta.json().catch(() => ({}))
      alert(dados.erro || "Não deu pra avançar o status")
      botao.disabled = false
      return
    }
    await atualizarKanban()
  } catch (erro) {
    botao.disabled = false
    if (erro?.name === "AbortError") {
      alert("Sem resposta do agente — confere se o status já mudou antes de tentar de novo.")
    } else {
      alert("Não deu pra avançar o status — confere a rede Wi-Fi.")
    }
  }
}

// QR do agente já embute o token no link (?token=...) — mesma ideia da
// tela do garçom (app.js), pra quem monta um tablet/monitor na cozinha
// só escanear e entrar sem digitar nada. Tira da URL depois pra não ficar
// exposto na barra de endereço/histórico do navegador.
const tokenNaUrl = new URLSearchParams(location.search).get("token")

async function iniciar() {
  if (tokenNaUrl) {
    const url = new URL(location.href)
    url.searchParams.delete("token")
    history.replaceState(null, "", url.pathname + url.search)
    const ok = await validarEEntrar(tokenNaUrl)
    if (ok) return
  }
  if (token) {
    iniciarTelaPrincipal()
    fetch("/api/checar-token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    })
      .then((r) => r.json())
      .then((dados) => {
        if (dados.ok && dados.nomeRestaurante) {
          nomeRestaurante = dados.nomeRestaurante
          atualizarCabecalho()
        }
      })
      .catch(() => {})
  }
}

iniciar()

function escaparHtml(texto) {
  return String(texto ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
}
