const containerImpressoras = document.getElementById("impressoras")
const modeloImpressora = document.getElementById("modeloImpressora")
const botaoAdicionarImpressora = document.getElementById("adicionarImpressora")
const botaoSincronizar = document.getElementById("sincronizar")
const botaoSalvar = document.getElementById("salvar")
const mensagem = document.getElementById("mensagem")
const bolinhaConexao = document.getElementById("bolinhaConexao")
const textoConexao = document.getElementById("textoConexao")
const historico = document.getElementById("historico")
const resumoConexao = document.getElementById("resumoConexao")
const listaDispositivos = document.getElementById("listaDispositivos")
const abasBotoes = document.querySelectorAll(".aba-botao")
const abasConteudo = {
  impressoras: document.getElementById("abaImpressoras"),
  modolocal: document.getElementById("abaModoLocal"),
  historico: document.getElementById("abaHistorico"),
}
const campoTokenModoLocal = document.getElementById("tokenModoLocal")
const botaoTokenModoLocalToggle = document.getElementById("tokenModoLocalToggle")
const tokenModoLocalPreview = document.getElementById("tokenModoLocalPreview")
const tokenModoLocalArea = document.getElementById("tokenModoLocalArea")
const enderecosModoLocalEl = document.getElementById("enderecosModoLocal")
const qrModoLocalContainer = document.getElementById("qrModoLocalContainer")
const qrModoLocalImg = document.getElementById("qrModoLocal")
const linkModoLocalEl = document.getElementById("linkModoLocal")
const linkModoLocalDiretoEl = document.getElementById("linkModoLocalDireto")
const botaoAbrirMesas = document.getElementById("botaoAbrirMesas")
const qrKanbanLocalContainer = document.getElementById("qrKanbanLocalContainer")
const qrKanbanLocalImg = document.getElementById("qrKanbanLocal")
const linkKanbanLocalEl = document.getElementById("linkKanbanLocal")
const botaoAbrirKanban = document.getElementById("botaoAbrirKanban")
const statusLojaLocalContainer = document.getElementById("statusLojaLocalContainer")
const bolinhaStatusLoja = document.getElementById("bolinhaStatusLoja")
const textoStatusLoja = document.getElementById("textoStatusLoja")
const botaoAlternarMesas = document.getElementById("botaoAlternarMesas")
const botaoLoginAgente = document.getElementById("botaoLoginAgente")
const contaConectadaTexto = document.getElementById("contaConectadaTexto")

// Nome/endereço/telefone do estabelecimento não têm campo próprio na
// tela — vêm do painel web (Configurações → Perfil) e só ficam em cache
// aqui pra sair no cabeçalho da comanda impressa, atualizando sozinhos
// quando o token de QUALQUER impressora de restaurante é colado/revalidado
// (são campos do restaurante, não da impressora — vale o mesmo pra todas).
let nomeRestauranteAtual = ""
let enderecoRestauranteAtual = ""
let telefoneRestauranteAtual = ""
let conectadoViaLoginAtual = false

// Card "Conta conectada" no topo — existe pra tirar a dúvida de "isso tá
// puxando dado de onde?" sem precisar abrir cada bloco de impressora.
function atualizarTextoContaConectada() {
  contaConectadaTexto.textContent = ""
  if (!nomeRestauranteAtual) {
    contaConectadaTexto.textContent = "Nenhuma conta conectada ainda — entra com login ou cola o token de uma impressora abaixo."
    return
  }
  const nomeEl = document.createElement("span")
  nomeEl.className = "destaque"
  nomeEl.textContent = nomeRestauranteAtual
  const via = conectadoViaLoginAtual ? " — conectado via login" : " — configurado via token colado à mão"
  contaConectadaTexto.appendChild(nomeEl)
  contaConectadaTexto.appendChild(document.createTextNode(via))
}

const corPorStatus = {
  ocioso: "#4caf7d",
  imprimindo: "#f0a93f",
  erro: "#e2555c",
  "sem-config": "#666",
}

const textoPorStatus = {
  ocioso: "Conectado — aguardando pedidos",
  imprimindo: "Imprimindo...",
  erro: "Erro",
  "sem-config": "Sem configuração",
}

function gerarId() {
  return Math.random().toString(36).slice(2, 10)
}

function mostrarMensagem(texto, tipo) {
  mensagem.textContent = texto
  mensagem.className = tipo ?? ""
  setTimeout(() => {
    mensagem.textContent = ""
    mensagem.className = ""
  }, 5000)
}

// Cria (ou reaproveita) 1 bloco de impressora na tela, a partir do
// <template>. `dados` é uma ConfigImpressora (ou um esqueleto vazio com só
// o id, pra impressora nova).
function criarBlocoImpressora(dados) {
  const fragmento = modeloImpressora.content.cloneNode(true)
  const bloco = fragmento.querySelector(".impressora-bloco")
  bloco.dataset.id = dados.id

  const campoNomeImpressora = bloco.querySelector(".campo-nome-impressora")
  const campoToken = bloco.querySelector(".campo-token")
  const dicaToken = bloco.querySelector(".dica-token")
  const botaoTokenToggle = bloco.querySelector(".token-toggle")
  const tokenPreview = bloco.querySelector(".token-preview")
  const tokenArea = bloco.querySelector(".token-area")
  const campoHost = bloco.querySelector(".campo-host")
  const campoPorta = bloco.querySelector(".campo-porta")
  const campoImpressoraUsb = bloco.querySelector(".campo-impressora-usb")
  const botaoTipoRede = bloco.querySelector(".tipo-rede")
  const botaoTipoUsb = bloco.querySelector(".tipo-usb")
  const secaoRede = bloco.querySelector(".secao-rede")
  const secaoUsb = bloco.querySelector(".secao-usb")
  const botaoAtualizarImpressoras = bloco.querySelector(".atualizar-impressoras")
  const botaoDetectar = bloco.querySelector(".detectar")
  const resultadosDeteccao = bloco.querySelector(".resultados-deteccao")
  const botaoTestar = bloco.querySelector(".testar")
  const botaoRemover = bloco.querySelector(".remover")

  campoNomeImpressora.value = dados.nome ?? ""
  campoToken.value = dados.token ?? ""
  campoHost.value = dados.impressoraHost || "127.0.0.1"
  campoPorta.value = String(dados.impressoraPorta || 9100)
  bloco.dataset.tipoConexao = dados.tipoConexao === "usb" ? "usb" : "rede"
  bloco.dataset.tipoImpressora = dados.tipoImpressora === "mototaxi" ? "mototaxi" : "restaurante"

  // Token vem sozinho da sincronização com o painel (login ou botão) na
  // grande maioria dos casos — não precisa ficar num campo grande sempre
  // visível. Minimizado por padrão quando já tem token (nada a fazer ali);
  // abre sozinho quando ainda está vazio (impressora nova, precisa colar).
  function atualizarPreviewToken() {
    const valor = campoToken.value.trim()
    tokenPreview.textContent = valor ? `Token: ${valor.slice(0, 6)}••••${valor.slice(-4)}` : "Colar token"
  }
  function alternarTokenArea(aberto) {
    tokenArea.classList.toggle("oculto", !aberto)
    botaoTokenToggle.classList.toggle("aberto", aberto)
  }
  atualizarPreviewToken()
  alternarTokenArea(!dados.token)
  botaoTokenToggle.addEventListener("click", () => alternarTokenArea(tokenArea.classList.contains("oculto")))
  campoToken.addEventListener("input", atualizarPreviewToken)

  // Descobre sozinho se o token é de restaurante ou de ponto de mototáxi —
  // um token só existe numa das duas tabelas no banco, nunca nas duas, então
  // não precisa perguntar isso na tela (evitava confundir quem instala).
  // Só o resultado "restaurante" alimenta nome/endereço/telefone
  // compartilhados do topo (usados no cabeçalho da comanda normal); ponto de
  // mototáxi não usa esses campos, o tíquete mostra o nome de CADA
  // restaurante que aparece na fila, não o nome de quem configurou.
  async function detectarTipoEAtualizar({ avisar } = { avisar: true }) {
    const token = campoToken.value.trim()
    if (!token) {
      dicaToken.textContent = ""
      return
    }
    dicaToken.textContent = "Verificando token..."
    const tipo = await window.agenteNosso.detectarTipoImpressora(token)
    bloco.dataset.tipoImpressora = tipo === "mototaxi" ? "mototaxi" : "restaurante"

    if (tipo === "mototaxi") {
      const ponto = await window.agenteNosso.buscarDadosPontoMototaxi(token)
      dicaToken.textContent = ponto ? `Ponto de mototáxi: ${ponto.nome} — ${ponto.cidade}` : "Ponto de mototáxi"
    } else if (tipo === "restaurante") {
      dicaToken.textContent = "Impressora de comanda do restaurante"
      await atualizarDadosRestaurante(token, { avisar })
    } else if (tipo === "erro") {
      dicaToken.textContent = "Sem conexão pra verificar o token agora — tenta de novo em instantes."
    } else {
      dicaToken.textContent = "Token não reconhecido — confira se copiou certo."
    }
  }
  campoToken.addEventListener("blur", () => detectarTipoEAtualizar())
  if (dados.token) detectarTipoEAtualizar({ avisar: false })

  // carregarUsb=false na configuração inicial: evita disparar
  // carregarImpressorasWindows() duas vezes ao mesmo tempo (essa função +
  // a chamada explícita logo abaixo pra restaurar o nome salvo) — as duas
  // mexiam no mesmo <select> em paralelo e corriam risco de se atropelar,
  // deixando selecionada a impressora que terminasse de carregar por
  // último em vez da que estava salva (achado numa sessão de teste real —
  // depois de reiniciar, vinha selecionada uma impressora qualquer, tipo
  // "AnyDesk Printer", em vez da que tava configurada).
  function selecionarTipoConexao(tipo, { carregarUsb = true } = {}) {
    bloco.dataset.tipoConexao = tipo
    botaoTipoRede.classList.toggle("ativo", tipo === "rede")
    botaoTipoUsb.classList.toggle("ativo", tipo === "usb")
    secaoRede.classList.toggle("visivel", tipo === "rede")
    secaoUsb.classList.toggle("visivel", tipo === "usb")
    if (tipo === "usb" && carregarUsb) carregarImpressorasWindows()
  }

  async function carregarImpressorasWindows() {
    const selecionada = campoImpressoraUsb.value
    // value="" no placeholder é importante: sem isso, um "Salvar tudo"
    // clicado bem durante o carregamento (ou algum autosave futuro) gravava
    // o TEXTO "Carregando..." como se fosse o nome real da impressora
    // escolhida — achado numa sessão de teste real, impressora nunca
    // compartilhava porque o Windows não tem impressora nenhuma com esse
    // nome. Com value="", o pior que acontece nesse caso é salvar vazio
    // (que já é tratado como "impressora incompleta" em outro lugar).
    campoImpressoraUsb.innerHTML = "<option value=''>Carregando...</option>"
    const nomes = await window.agenteNosso.listarImpressorasWindows()
    campoImpressoraUsb.innerHTML = ""
    if (nomes.length === 0) {
      campoImpressoraUsb.innerHTML = "<option value=''>Nenhuma impressora instalada encontrada</option>"
      return
    }
    for (const nome of nomes) {
      const opcao = document.createElement("option")
      opcao.value = nome
      opcao.textContent = nome
      campoImpressoraUsb.appendChild(opcao)
    }
    if (selecionada) campoImpressoraUsb.value = selecionada
  }

  selecionarTipoConexao(bloco.dataset.tipoConexao, { carregarUsb: false })
  if (bloco.dataset.tipoConexao === "usb") {
    carregarImpressorasWindows().then(() => {
      if (dados.impressoraUsbNome) campoImpressoraUsb.value = dados.impressoraUsbNome
    })
  }

  botaoTipoRede.addEventListener("click", () => selecionarTipoConexao("rede"))
  botaoTipoUsb.addEventListener("click", () => selecionarTipoConexao("usb"))
  botaoAtualizarImpressoras.addEventListener("click", carregarImpressorasWindows)

  botaoTestar.addEventListener("click", async () => {
    botaoTestar.disabled = true
    const resultado = await window.agenteNosso.imprimirTeste(montarConfig(), bloco.dataset.id)
    botaoTestar.disabled = false
    if (resultado.ok) {
      mostrarMensagem("Comanda de teste enviada.", "ok")
    } else {
      mostrarMensagem(`Falha: ${resultado.erro}`, "erro")
    }
  })

  botaoDetectar.addEventListener("click", async () => {
    botaoDetectar.disabled = true
    botaoDetectar.textContent = "Procurando na rede..."
    resultadosDeteccao.className = ""
    resultadosDeteccao.innerHTML = ""

    const encontradas = await window.agenteNosso.detectarImpressoras()

    botaoDetectar.disabled = false
    botaoDetectar.textContent = "Detectar impressora na rede"

    if (encontradas.length === 0) {
      resultadosDeteccao.innerHTML =
        "<p>Nenhuma impressora encontrada na rede. Confira se ela está ligada e conectada, ou digite o IP manualmente.</p>"
      resultadosDeteccao.className = "visivel"
      return
    }

    for (const ip of encontradas) {
      const item = document.createElement("button")
      item.type = "button"
      item.textContent = ip
      item.addEventListener("click", () => {
        campoHost.value = ip
        campoPorta.value = "9100"
        resultadosDeteccao.className = ""
        resultadosDeteccao.innerHTML = ""
      })
      resultadosDeteccao.appendChild(item)
    }
    resultadosDeteccao.className = "visivel"
  })

  botaoRemover.addEventListener("click", () => {
    bloco.remove()
  })

  containerImpressoras.appendChild(bloco)
}

function lerImpressorasDaTela() {
  return Array.from(containerImpressoras.querySelectorAll(".impressora-bloco")).map((bloco) => ({
    id: bloco.dataset.id,
    nome: bloco.querySelector(".campo-nome-impressora").value.trim() || "Impressora",
    token: bloco.querySelector(".campo-token").value.trim(),
    tipoImpressora: bloco.dataset.tipoImpressora === "mototaxi" ? "mototaxi" : "restaurante",
    tipoConexao: bloco.dataset.tipoConexao === "usb" ? "usb" : "rede",
    impressoraHost: bloco.querySelector(".campo-host").value.trim() || "127.0.0.1",
    impressoraPorta: Number.parseInt(bloco.querySelector(".campo-porta").value, 10) || 9100,
    impressoraUsbNome: bloco.querySelector(".campo-impressora-usb").value || "",
  }))
}

function montarConfig() {
  return {
    nomeRestaurante: nomeRestauranteAtual,
    enderecoRestaurante: enderecoRestauranteAtual,
    telefoneRestaurante: telefoneRestauranteAtual,
    impressoras: lerImpressorasDaTela(),
    tokenModoLocal: campoTokenModoLocal.value.trim(),
    conectadoViaLogin: conectadoViaLoginAtual,
  }
}

async function atualizarDadosRestaurante(token, { avisar } = { avisar: true }) {
  if (!token) return
  const dados = await window.agenteNosso.buscarDadosRestaurante(token)
  if (dados) {
    nomeRestauranteAtual = dados.nome
    enderecoRestauranteAtual = dados.endereco ?? ""
    telefoneRestauranteAtual = dados.telefone ?? ""
    atualizarTextoContaConectada()
    if (avisar) mostrarMensagem(`Restaurante detectado: ${dados.nome}`, "ok")
  }
}

function mostrarStatusPorImpressora(statusPorId) {
  for (const [id, info] of Object.entries(statusPorId)) {
    const bloco = containerImpressoras.querySelector(`.impressora-bloco[data-id="${id}"]`)
    if (!bloco) continue
    const bolinha = bloco.querySelector(".bolinha")
    const statusTexto = bloco.querySelector(".status-texto")
    const status = info?.status ?? "sem-config"
    bolinha.style.background = corPorStatus[status] ?? "#666"
    statusTexto.textContent = textoPorStatus[status] ?? status
    if (status === "erro" && info?.detalhe) {
      statusTexto.textContent += `: ${info.detalhe}`
    }
  }
}

function mostrarStatusConexao(info) {
  const online = info?.online ?? true
  bolinhaConexao.style.background = online ? "#4caf7d" : "#e2555c"
  textoConexao.textContent = online
    ? "🟢 Online — recebendo pedidos normalmente"
    : "🔴 Sem internet — não recebe pedidos novos até reconectar (volta sozinho)"
}

const textoPorNivel = { info: "ℹ️", aviso: "⚠️", erro: "❌" }

function formatarHorario(isoString) {
  return new Date(isoString).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })
}

// Queda/volta de internet já era logada (main.ts, categoria "conexao") mas
// ficava perdida no meio dos outros eventos — separa num resumo em
// destaque no topo do histórico, pra responder "quantas vezes caiu hoje e
// quando foi a última" sem precisar ler linha por linha.
function atualizarResumoConexao(entradas) {
  const quedas = entradas.filter((e) => e.categoria === "conexao" && e.nivel === "aviso")
  resumoConexao.innerHTML = `
    <div class="caixa">
      <div class="valor">${quedas.length}</div>
      <div class="rotulo">queda${quedas.length !== 1 ? "s" : ""} de internet registrada${quedas.length !== 1 ? "s" : ""}</div>
    </div>
    <div class="caixa">
      <div class="valor">${quedas.length > 0 ? formatarHorario(quedas[0].timestamp) : "—"}</div>
      <div class="rotulo">última queda</div>
    </div>
  `
}

// Guarda a última leitura pra filtrar por categoria na hora, sem precisar
// buscar de novo no disco a cada clique no filtro.
let entradasHistoricoAtuais = []
let categoriaFiltroAtiva = "todas"

function renderizarListaHistorico() {
  const entradas =
    categoriaFiltroAtiva === "todas"
      ? entradasHistoricoAtuais
      : entradasHistoricoAtuais.filter((e) => e.categoria === categoriaFiltroAtiva)

  historico.innerHTML = ""
  if (entradas.length === 0) {
    historico.innerHTML = "<p>Nenhum evento registrado ainda nessa categoria.</p>"
    return
  }
  for (const entrada of entradas) {
    const linha = document.createElement("div")
    linha.className = `linha-log nivel-${entrada.nivel} categoria-${entrada.categoria}`
    const hora = document.createElement("span")
    hora.className = "hora"
    hora.textContent = `${textoPorNivel[entrada.nivel] ?? ""} ${formatarHorario(entrada.timestamp)}`
    const texto = document.createElement("span")
    texto.textContent = entrada.mensagem
    linha.appendChild(hora)
    linha.appendChild(texto)
    historico.appendChild(linha)
  }
}

async function carregarHistorico() {
  entradasHistoricoAtuais = await window.agenteNosso.logsRecentes()
  atualizarResumoConexao(entradasHistoricoAtuais)
  renderizarListaHistorico()
}

for (const botaoFiltro of document.querySelectorAll("#filtrosHistorico button")) {
  botaoFiltro.addEventListener("click", () => {
    categoriaFiltroAtiva = botaoFiltro.dataset.categoria
    for (const b of document.querySelectorAll("#filtrosHistorico button")) {
      b.classList.toggle("filtro-ativo", b === botaoFiltro)
    }
    renderizarListaHistorico()
  })
}

function formatarTempoRelativo(isoString) {
  const segundos = Math.round((Date.now() - new Date(isoString).getTime()) / 1000)
  if (segundos < 5) return "agora"
  if (segundos < 60) return `há ${segundos}s`
  return `há ${Math.round(segundos / 60)}min`
}

async function carregarDispositivosConectados() {
  const dispositivos = await window.agenteNosso.dispositivosLocaisConectados()
  if (dispositivos.length === 0) {
    listaDispositivos.innerHTML = '<p class="vazio">Nenhum aparelho respondeu nos últimos 2 minutos.</p>'
    return
  }
  listaDispositivos.innerHTML = ""
  for (const d of dispositivos) {
    const linha = document.createElement("div")
    linha.className = "dispositivo-linha"
    linha.innerHTML = `
      <span class="bolinha"></span>
      <span class="info">${d.nomeGarcom || "Aparelho sem nome informado"}<span class="ip"> · ${d.ip} · ${formatarTempoRelativo(d.ultimaAtividade)}</span></span>
    `
    listaDispositivos.appendChild(linha)
  }
}

// Abas — só a aba ativa fica visível; recarrega os dados de cada uma na
// hora que ela abre, não fica atualizando em segundo plano à toa quando
// nem está sendo olhada (exceto Modo Local, que faz polling leve enquanto
// aberta, pra "aparelhos conectados" não parecer parado).
let pollDispositivosId = null
function abrirAba(nomeAba) {
  for (const botao of abasBotoes) botao.classList.toggle("ativa", botao.dataset.aba === nomeAba)
  for (const [nome, elemento] of Object.entries(abasConteudo)) elemento.classList.toggle("oculto", nome !== nomeAba)
  // Impressora ainda depende do "Salvar tudo" em lote (vários campos por
  // bloco); Modo Local salva sozinho campo a campo, e Histórico não tem
  // nada editável — nas duas o botão só ocuparia espaço à toa.
  botaoSalvar.classList.toggle("oculto", nomeAba !== "impressoras")

  if (pollDispositivosId) {
    clearInterval(pollDispositivosId)
    pollDispositivosId = null
  }

  if (nomeAba === "historico") carregarHistorico()
  if (nomeAba === "modolocal") {
    carregarDispositivosConectados()
    pollDispositivosId = setInterval(carregarDispositivosConectados, 10000)
  }
}

for (const botao of abasBotoes) {
  botao.addEventListener("click", () => abrirAba(botao.dataset.aba))
}

window.agenteNosso.aoMudarConexao(mostrarStatusConexao)

// O QR sempre reflete o token SALVO (não o que está no campo ainda sem
// clicar em "Salvar tudo") — evita mostrar um QR que aponta pra um token
// que nem foi persistido ainda.
async function atualizarQrModoLocal() {
  const resultado = await window.agenteNosso.qrModoLocal()
  if (resultado) {
    qrModoLocalImg.src = resultado.dataUrl
    linkModoLocalEl.textContent = resultado.url
    linkModoLocalDiretoEl.textContent = `Sem internet? Use: ${resultado.urlDireto}`
    qrModoLocalContainer.style.display = "block"
  } else {
    qrModoLocalContainer.style.display = "none"
  }
}

async function atualizarQrKanbanLocal() {
  const resultado = await window.agenteNosso.qrKanbanLocal()
  if (resultado) {
    qrKanbanLocalImg.src = resultado.dataUrl
    linkKanbanLocalEl.textContent = resultado.url
    qrKanbanLocalContainer.style.display = "block"
  } else {
    qrKanbanLocalContainer.style.display = "none"
  }
}

function renderizarStatusLoja(status) {
  bolinhaStatusLoja.style.background = status.mesaAberta ? "#4caf7d" : "#e2555c"
  let texto = status.mesaAberta ? "Mesas abertas" : "Mesas pausadas"
  if (status.pendente) texto += " — ainda confirmando com o servidor"
  if (status.erro) texto += ` (falhou: ${status.erro})`
  textoStatusLoja.textContent = texto
  botaoAlternarMesas.textContent = status.mesaAberta ? "Pausar mesas" : "Reabrir mesas"
}

async function atualizarStatusLojaLocal() {
  if (!campoTokenModoLocal.value.trim()) {
    statusLojaLocalContainer.style.display = "none"
    return
  }
  statusLojaLocalContainer.style.display = "block"
  renderizarStatusLoja(await window.agenteNosso.statusLojaLocal())
}

botaoAlternarMesas.addEventListener("click", async () => {
  const atual = await window.agenteNosso.statusLojaLocal()
  botaoAlternarMesas.disabled = true
  renderizarStatusLoja(await window.agenteNosso.alternarMesasLocal(!atual.mesaAberta))
  botaoAlternarMesas.disabled = false
})

// Mesmo tratamento minimizado das impressoras — token de Modo Local abre
// sozinho quando ainda está vazio (precisa colar), fecha quando já tem
// valor (nada a fazer ali no dia a dia).
function atualizarPreviewTokenModoLocal() {
  const valor = campoTokenModoLocal.value.trim()
  tokenModoLocalPreview.textContent = valor ? `Token: ${valor.slice(0, 6)}••••${valor.slice(-4)}` : "Colar token de Modo Local"
}
function alternarTokenModoLocalArea(aberto) {
  tokenModoLocalArea.classList.toggle("oculto", !aberto)
  botaoTokenModoLocalToggle.classList.toggle("aberto", aberto)
}
botaoTokenModoLocalToggle.addEventListener("click", () =>
  alternarTokenModoLocalArea(tokenModoLocalArea.classList.contains("oculto")),
)
campoTokenModoLocal.addEventListener("input", atualizarPreviewTokenModoLocal)

// Diferente das impressoras (vários campos por bloco, precisam do "Salvar
// tudo" em lote), esse é 1 campo só — salva sozinho ao perder o foco, sem
// precisar do botão. `ultimoTokenModoLocalSalvo` evita salvar (e mostrar
// mensagem) de novo se o valor não mudou, ex: só clicou no campo e saiu.
let ultimoTokenModoLocalSalvo = null
campoTokenModoLocal.addEventListener("blur", async () => {
  const valor = campoTokenModoLocal.value.trim()
  if (valor === ultimoTokenModoLocalSalvo) return
  const resultado = await window.agenteNosso.salvarConfig(montarConfig())
  ultimoTokenModoLocalSalvo = valor
  mostrarMensagem(
    resultado.avisoCompartilhamento
      ? `Token salvo, mas: ${resultado.avisoCompartilhamento}`
      : "Token de Modo Local salvo.",
    resultado.avisoCompartilhamento ? "erro" : "ok",
  )
  await atualizarQrModoLocal()
  await atualizarQrKanbanLocal()
  await atualizarStatusLojaLocal()
})

async function carregar() {
  const config = await window.agenteNosso.lerConfig()
  nomeRestauranteAtual = config.nomeRestaurante ?? ""
  enderecoRestauranteAtual = config.enderecoRestaurante ?? ""
  telefoneRestauranteAtual = config.telefoneRestaurante ?? ""
  conectadoViaLoginAtual = Boolean(config.conectadoViaLogin)
  atualizarTextoContaConectada()
  campoTokenModoLocal.value = config.tokenModoLocal ?? ""
  ultimoTokenModoLocalSalvo = campoTokenModoLocal.value.trim()
  atualizarPreviewTokenModoLocal()
  alternarTokenModoLocalArea(!campoTokenModoLocal.value.trim())

  const enderecos = await window.agenteNosso.enderecosModoLocal()
  if (enderecos.length > 0) {
    enderecosModoLocalEl.style.display = "flex"
    enderecosModoLocalEl.innerHTML = `<span>📶</span><span>Endereço pro garçom acessar: <strong>${enderecos.join(" ou ")}</strong></span>`
  }
  await atualizarQrModoLocal()
  await atualizarQrKanbanLocal()
  await atualizarStatusLojaLocal()

  containerImpressoras.innerHTML = ""
  for (const impressora of config.impressoras ?? []) {
    criarBlocoImpressora(impressora)
  }
  if ((config.impressoras ?? []).length === 0) {
    criarBlocoImpressora({ id: gerarId() })
  }

  mostrarStatusPorImpressora(await window.agenteNosso.statusPorImpressora())
  mostrarStatusConexao(await window.agenteNosso.obterStatusConexao())

  // Removido de propósito: um auto-save aqui rodava ANTES da lista de
  // impressoras USB (carregarImpressorasWindows) e da detecção de token
  // (detectarTipoEAtualizar) terminarem — os dois são assíncronos e não são
  // esperados pelo loop de criarBlocoImpressora acima. Resultado real
  // encontrado numa sessão de teste: salvava o campo da impressora USB
  // VAZIO por cima do nome certo, porque a config era gravada enquanto o
  // dropdown ainda mostrava o placeholder de carregamento. tipoImpressora
  // detectado automaticamente só fica de verdade salvo quando o dono clica
  // em "Salvar tudo" — mesma exigência que já vale pra qualquer outro
  // campo da tela, não é regressão nenhuma.
}

botaoAdicionarImpressora.addEventListener("click", () => {
  criarBlocoImpressora({ id: gerarId() })
})

botaoAbrirKanban.addEventListener("click", async () => {
  const resultado = await window.agenteNosso.abrirKanbanLocal()
  if (!resultado.ok) mostrarMensagem(resultado.erro || "Não deu pra abrir o Kanban.", "erro")
})

botaoAbrirMesas.addEventListener("click", async () => {
  const resultado = await window.agenteNosso.abrirModoLocal()
  if (!resultado.ok) mostrarMensagem(resultado.erro || "Não deu pra abrir as Mesas.", "erro")
})

// Traz nome/endereço/telefone atualizados, remove impressora apagada no
// site, e traz impressora nova criada lá que o agente ainda não conhecia.
// Reaproveitada pelo botão manual E pelo timer automático (mais abaixo) —
// silencioso=true evita reconstruir a lista de impressoras (que apagaria
// edição em andamento, tipo IP sendo digitado) quando NADA mudou de
// verdade, e evita mostrar mensagem de sucesso a cada 2 minutos à toa.
async function executarSincronizacaoComPainel({ silencioso = false } = {}) {
  const { config, removidas, adicionadas } = await window.agenteNosso.sincronizarComPainel()

  nomeRestauranteAtual = config.nomeRestaurante ?? ""
  enderecoRestauranteAtual = config.enderecoRestaurante ?? ""
  telefoneRestauranteAtual = config.telefoneRestaurante ?? ""
  atualizarTextoContaConectada()

  const houveMudanca = removidas.length > 0 || adicionadas.length > 0
  if (houveMudanca || !silencioso) {
    containerImpressoras.innerHTML = ""
    for (const impressora of config.impressoras ?? []) {
      criarBlocoImpressora(impressora)
    }
  }

  if (!silencioso || houveMudanca) {
    const partes = []
    if (removidas.length > 0) partes.push(`${removidas.length} removida(s)`)
    if (adicionadas.length > 0) partes.push(`${adicionadas.length} nova(s) trazida(s)`)
    mostrarMensagem(partes.length > 0 ? `Sincronizado — ${partes.join(", ")}.` : "Sincronizado com o painel.", "ok")
  }
}

botaoSincronizar.addEventListener("click", async () => {
  if (lerImpressorasDaTela().every((i) => !i.token)) {
    mostrarMensagem("Cole o token de pelo menos uma impressora antes de sincronizar.", "erro")
    return
  }

  botaoSincronizar.disabled = true
  try {
    await executarSincronizacaoComPainel()
  } catch {
    // Sem isso, um erro aqui deixava o botão travado desabilitado pra
    // sempre (achado revisando o código — nunca tinha try/catch nesse
    // handler, só o "sucesso" desabilitava de volta).
    mostrarMensagem("Não deu pra sincronizar — confere a internet e vê o histórico pra mais detalhes.", "erro")
  } finally {
    botaoSincronizar.disabled = false
  }
})

// Sincronização automática — antes só existia o botão manual, então uma
// impressora nova criada no painel só aparecia aqui se alguém lembrasse de
// clicar "Sincronizar". Roda sozinho de tempos em tempos, silencioso a
// menos que algo realmente tenha mudado.
const INTERVALO_SINCRONIZAR_PAINEL_MS = 2 * 60 * 1000
setInterval(() => {
  if (lerImpressorasDaTela().every((i) => !i.token)) return // nada configurado ainda, sem token pra identificar o restaurante
  executarSincronizacaoComPainel({ silencioso: true }).catch(() => {})
}, INTERVALO_SINCRONIZAR_PAINEL_MS)

botaoSalvar.addEventListener("click", async () => {
  const resultado = await window.agenteNosso.salvarConfig(montarConfig())
  if (resultado.avisoCompartilhamento) {
    mostrarMensagem(`Salvo, mas não deu pra compartilhar automaticamente: ${resultado.avisoCompartilhamento}`, "erro")
  } else {
    mostrarMensagem("Configuração salva.", "ok")
  }
  await atualizarQrModoLocal()
  await atualizarQrKanbanLocal()
  await atualizarStatusLojaLocal()
})

botaoLoginAgente.addEventListener("click", async () => {
  botaoLoginAgente.disabled = true
  botaoLoginAgente.textContent = "Faz o login na aba que abriu no navegador — volta aqui sozinho depois"
  try {
    const resultado = await window.agenteNosso.loginAgente()
    if (!resultado.ok) {
      mostrarMensagem(`Não deu pra entrar: ${resultado.erro}`, "erro")
      return
    }
    await carregar()
    mostrarMensagem(
      resultado.impressorasAdicionadas > 0
        ? `Entrou! ${resultado.impressorasAdicionadas} impressora(s) nova(s) adicionada(s) — confere a conexão delas abaixo.`
        : "Entrou! Restaurante, impressoras e Modo Local sincronizados.",
      "ok",
    )
  } finally {
    botaoLoginAgente.disabled = false
    botaoLoginAgente.textContent = "Entrar com sua conta Nosso (preenche tudo sozinho)"
  }
})

window.agenteNosso.aoAtualizarStatus(mostrarStatusPorImpressora)
carregar()
