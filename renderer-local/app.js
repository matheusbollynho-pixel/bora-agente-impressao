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

const viewMesas = document.getElementById("viewMesas")
const viewMesa = document.getElementById("viewMesa")
const viewComanda = document.getElementById("viewComanda")
const paraQuem = document.getElementById("paraQuem")
const viewFechamento = document.getElementById("viewFechamento")
const gradeMesas = document.getElementById("gradeMesas")
const tituloMesa = document.getElementById("tituloMesa")
const comandasDaMesa = document.getElementById("comandasDaMesa")
const botaoAbrirComanda = document.getElementById("botaoAbrirComanda")
const tituloComanda = document.getElementById("tituloComanda")
const tabsCategorias = document.getElementById("tabsCategorias")
const gradeItens = document.getElementById("gradeItens")
const barraCarrinho = document.getElementById("barraCarrinho")
const resumoCarrinho = document.getElementById("resumoCarrinho")
const botaoEnviarPedido = document.getElementById("botaoEnviarPedido")
const subFechamento = document.getElementById("subFechamento")
const resumoFechamento = document.getElementById("resumoFechamento")
const campoFormaPagamento = document.getElementById("campoFormaPagamento")
const linhaTaxaServico = document.getElementById("linhaTaxaServico")
const campoTaxaServico = document.getElementById("campoTaxaServico")
const botaoConfirmarFechamento = document.getElementById("botaoConfirmarFechamento")
const botaoImprimirConta = document.getElementById("botaoImprimirConta")
const campoDesconto = document.getElementById("campoDesconto")
const painelCarrinho = document.getElementById("painelCarrinho")
const campoBuscaMesa = document.getElementById("campoBuscaMesa")
const tituloRestaurante = document.getElementById("tituloRestaurante")
const subtituloGarcom = document.getElementById("subtituloGarcom")

let token = localStorage.getItem(CHAVE_TOKEN) || ""
let estado = { cardapio: { categorias: [], itensCardapio: [], gruposOpcionais: [], mesas: [] }, comandasPorMesa: {}, totalPendente: 0, online: true }
let mesaAtual = null
let comandaAtual = null
let categoriaAtiva = null
let carrinho = []
let comandaFechamentoId = null
let descricaoComandaFechamento = ""

// Sem timeout, um blip de 1s na rede local (comum bem na hora que a
// internet cai — o roteador às vezes reinicia o Wi-Fi por um instante)
// deixava o fetch pendurado pra sempre: botão trava, sem erro, sem
// sucesso, parecendo que "não faz nada". 12s é generoso o bastante pra uma
// rede local lenta, mas nunca trava pra sempre.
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
      // Manda em TODA chamada, não só nas de escrita — achado real: a
      // lista "aparelhos conectados" (tela de Configurações) só aprendia o
      // nome do garçom quando alguma ação de escrita acontecia (abrir
      // comanda, lançar pedido); o poll de /api/estado a cada 5s (a maior
      // parte do tráfego) nunca mandava nome nenhum, então o aparelho
      // aparecia "sem nome informado" até o garçom fazer alguma ação.
      // encodeURIComponent porque header HTTP não aceita acentuação crua.
      "X-Modo-Local-Garcom": encodeURIComponent(nomeGarcom || ""),
      ...(opcoes.headers || {}),
    },
  }).finally(() => clearTimeout(timeoutId))
}

// Usado tanto pelo botão "Entrar" (token digitado/colado) quanto pelo
// QR code (token já vem embutido no link — mesma validação, sem o garçom
// digitar nada). Retorna true se validou e já entrou.
let nomeRestaurante = ""
let nomeGarcom = localStorage.getItem(CHAVE_NOME_GARCOM) || ""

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

// Digitado uma vez por aparelho — não é login de verdade (não valida
// contra colaborador nenhum), só pra saber QUEM lançou/cancelou/fechou
// cada coisa offline (antes disso tudo ficava anônimo, só sabia QUAL
// aparelho). Clicar no nome de novo deixa trocar (celular passado pra
// outro garçom no meio do turno).
function garantirNomeGarcom() {
  if (!nomeGarcom) {
    const digitado = prompt("Seu nome (aparece nos pedidos que você lançar):", "")
    if (digitado && digitado.trim()) {
      nomeGarcom = digitado.trim()
      localStorage.setItem(CHAVE_NOME_GARCOM, nomeGarcom)
    }
  }
  atualizarCabecalho()
}

function atualizarCabecalho() {
  tituloRestaurante.textContent = nomeRestaurante || "Nosso — Modo Local"
  subtituloGarcom.textContent = nomeGarcom ? `Garçom: ${nomeGarcom} (trocar)` : "Toque pra informar seu nome"
}

subtituloGarcom.addEventListener("click", () => {
  const digitado = prompt("Seu nome (aparece nos pedidos que você lançar):", nomeGarcom)
  if (digitado === null) return
  nomeGarcom = digitado.trim()
  if (nomeGarcom) localStorage.setItem(CHAVE_NOME_GARCOM, nomeGarcom)
  else localStorage.removeItem(CHAVE_NOME_GARCOM)
  atualizarCabecalho()
})

async function tentarEntrar() {
  const valor = campoTokenLogin.value.trim()
  if (!valor) return
  botaoEntrar.disabled = true
  mensagemLogin.textContent = "Verificando..."
  mensagemLogin.className = "mensagem"
  const ok = await validarEEntrar(valor)
  if (!ok) {
    mensagemLogin.textContent = "Token inválido ou não deu pra conectar no agente — confere o token e se está na mesma rede Wi-Fi."
    mensagemLogin.className = "mensagem erro"
    botaoEntrar.disabled = false
  }
}

botaoEntrar.addEventListener("click", tentarEntrar)
campoTokenLogin.addEventListener("keydown", (e) => e.key === "Enter" && tentarEntrar())

function iniciarTelaPrincipal() {
  telaLogin.classList.add("oculto")
  telaPrincipal.classList.remove("oculto")
  garantirNomeGarcom()
  const atualizar = emSerie(atualizarEstado)
  atualizar()
  setInterval(atualizar, INTERVALO_POLL_MS)
  escutarAvisosDoPc(atualizar)
}

// PC avisa na hora quando algo muda (/api/eventos). O EventSource reconecta
// sozinho se a conexão cair; enquanto isso o poll de 5s acima cobre.
function escutarAvisosDoPc(atualizar) {
  const fonte = new EventSource("/api/eventos?token=" + encodeURIComponent(token))
  fonte.onmessage = () => atualizar()
}

// Aviso + poll podem disparar juntos: roda uma busca por vez (resposta fora
// de ordem podia mostrar dado velho por cima do novo) e repete uma vez se
// chegou outro pedido no meio.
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

// Agente atualizado = telas novas: recarrega sozinho em vez de seguir com o
// código antigo (o rascunho da mesa fica salvo no celular, não se perde).
let versaoUiCarregada = null
function recarregarSeAgenteAtualizou(versaoUi) {
  if (!versaoUi) return
  if (versaoUiCarregada === null) versaoUiCarregada = versaoUi
  else if (versaoUi !== versaoUiCarregada) location.reload()
}

async function atualizarEstado() {
  try {
    const resposta = await chamarApi("/api/estado")
    if (resposta.status === 401) {
      localStorage.removeItem(CHAVE_TOKEN)
      location.reload()
      return
    }
    estado = await resposta.json()
    recarregarSeAgenteAtualizou(estado.versaoUi)
    renderizarConexao()
    if (viewMesas.classList.contains("oculto") === false) renderizarMesas()
    if (mesaAtual && viewMesa.classList.contains("oculto") === false) renderizarMesa()
  } catch {
    // Sem internet OU sem alcançar o agente local — a faixa de conexão já
    // reflete "online" vindo do último estado bom conhecido; não derruba a
    // tela por causa de 1 poll perdido.
  }
}

function renderizarConexao() {
  const bolinha = faixaConexao.querySelector(".bolinha")
  if (estado.online) {
    bolinha.style.background = "#4caf7d"
    textoConexao.textContent = estado.totalPendente > 0 ? `Online — sincronizando ${estado.totalPendente} pendente${estado.totalPendente > 1 ? "s" : ""}` : "Online"
  } else {
    bolinha.style.background = "#e2555c"
    textoConexao.textContent = `Sem internet — pedidos ficam guardados aqui e sincronizam sozinhos depois${estado.totalPendente > 0 ? ` (${estado.totalPendente} pendente${estado.totalPendente > 1 ? "s" : ""})` : ""}`
  }
  renderizarAlertaImpressora(estado.alertaImpressora)
}

// Impressora USB travada (fila do Windows parada) — vem do agente.
function renderizarAlertaImpressora(alerta) {
  const caixa = document.getElementById("alertaImpressora")
  caixa.hidden = !alerta
  caixa.textContent = alerta || ""
}


function mostrarView(view) {
  ;[viewMesas, viewMesa, viewComanda, viewFechamento].forEach((v) => v.classList.add("oculto"))
  view.classList.remove("oculto")
  barraCarrinho.classList.toggle("visivel", view === viewComanda && carrinho.length > 0)
  painelCarrinho.classList.remove("visivel")
}

// Só o subtotal dos itens (sem couvert/brinquedoteca/taxa) — dá uma ideia
// rápida do valor da mesa sem precisar abrir cada uma pra conferir. O total
// de VERDADE continua só no fechamento (/api/comanda-total), que soma tudo
// certo.
function subtotalAproximadoComanda(comanda) {
  return (comanda.itens || []).reduce((soma, item) => {
    const precoOpcionais = (item.opcionaisSelecionados || []).reduce(
      (s, g) => s + g.opcoes.reduce((s2, o) => s2 + o.preco, 0),
      0,
    )
    const itemCache = estado.cardapio.itensCardapio.find((i) => i.id === item.itemCardapioId)
    const preco = itemCache?.preco ?? 0
    return soma + (preco + precoOpcionais) * item.quantidade
  }, 0)
}

function renderizarMesas() {
  gradeMesas.innerHTML = ""
  const busca = campoBuscaMesa.value.trim().toLowerCase()
  const mesas = busca ? estado.cardapio.mesas.filter((m) => m.nome.toLowerCase().includes(busca)) : estado.cardapio.mesas
  for (const mesa of mesas) {
    const comandas = estado.comandasPorMesa[mesa.id] || []
    const subtotal = comandas.reduce((soma, c) => soma + subtotalAproximadoComanda(c), 0)
    const botao = document.createElement("button")
    botao.className = "mesa-botao" + (comandas.length > 0 ? " tem-comanda" : "")
    botao.innerHTML = `${mesa.nome}${
      comandas.length > 0
        ? `<span class="contagem">${comandas.length} comanda${comandas.length > 1 ? "s" : ""}</span>${subtotal > 0 ? `<span class="subtotal">${formatarPreco(subtotal)}</span>` : ""}`
        : ""
    }`
    const anotados = totalItensRascunho(lerRascunho(mesa.id))
    if (anotados > 0) botao.innerHTML += `<span class="rascunho-tag">📝 ${anotados} não enviado${anotados > 1 ? "s" : ""}</span>`
    botao.addEventListener("click", () => abrirMesa(mesa))
    gradeMesas.appendChild(botao)
  }
  if (mesas.length === 0) {
    gradeMesas.innerHTML = '<p class="sub">Nenhuma mesa encontrada.</p>'
  }
}

campoBuscaMesa.addEventListener("input", renderizarMesas)

function abrirMesa(mesa) {
  mesaAtual = mesa
  tituloMesa.textContent = mesa.nome
  renderizarMesa()
  mostrarView(viewMesa)
}

function renderizarMesa() {
  const comandas = estado.comandasPorMesa[mesaAtual.id] || []
  comandasDaMesa.innerHTML = ""
  const anotados = totalItensRascunho(lerRascunho(mesaAtual.id))
  if (anotados > 0) {
    const aviso = document.createElement("button")
    aviso.type = "button"
    aviso.className = "aviso-rascunho"
    aviso.textContent = `📝 ${anotados} ${anotados === 1 ? "item anotado e não enviado" : "itens anotados e não enviados"} — continuar`
    aviso.addEventListener("click", () => abrirComanda(comandas.find((c) => !c.fechamentoPendente) ?? null))
    comandasDaMesa.appendChild(aviso)
  }
  if (comandas.length === 0) {
    comandasDaMesa.insertAdjacentHTML("beforeend", '<p class="sub">Nenhuma comanda aberta nessa mesa.</p>')
    return
  }
  for (const c of comandas) {
    const cartao = document.createElement("div")
    cartao.className = "cartao"
    cartao.innerHTML = `
      <div class="cartao-topo">
        <span>${c.nomeCliente || "Sem nome"}</span>
        ${c.pendenteSincronizar ? '<span class="tag-pendente">pendente de sincronizar</span>' : ""}
        ${c.fechamentoPendente ? '<span class="tag-pendente">fechamento pendente</span>' : ""}
      </div>
      ${c.nomeGarcomAbertura ? `<p class="sub" style="margin: 2px 0 0;">Aberta por ${c.nomeGarcomAbertura}</p>` : ""}
      ${montarItensLancadosHtml(c.itens)}
      <div class="linha-quantidade">
        <label>Pessoas <input type="number" min="0" class="campo-pessoas" value="${c.quantidadePessoas}" ${c.fechamentoPendente ? "disabled" : ""} /></label>
        <label>Crianças <input type="number" min="0" class="campo-criancas" value="${c.quantidadeCriancas}" ${c.fechamentoPendente ? "disabled" : ""} /></label>
        <button type="button" class="botao-salvar-quantidade" ${c.fechamentoPendente ? "disabled" : ""}>Salvar</button>
      </div>
      <button type="button" class="botao-secundario botao-lancar" ${c.fechamentoPendente ? "disabled" : ""}>Lançar pedido</button>
      <button type="button" class="botao-secundario botao-imprimir-conta" ${c.fechamentoPendente ? "disabled" : ""}>${Date.now() - (contasImpressasEm.get(c.id) ?? contasImpressasEm.get(c.idLocal) ?? 0) < 4000 ? "✓ Conta enviada pra impressora" : "🖨 Imprimir conta"}</button>
      <button type="button" class="botao-secundario botao-fechar" ${c.fechamentoPendente ? "disabled" : ""}>Fechar comanda</button>
    `
    for (const botao of cartao.querySelectorAll(".remover-item")) {
      botao.addEventListener("click", () => removerItemEnviado(botao, c))
    }
    cartao.querySelector(".botao-lancar").addEventListener("click", () => abrirComanda(c))
    cartao.querySelector(".botao-imprimir-conta").addEventListener("click", (evento) => imprimirConta(c.id, evento.currentTarget))
    cartao.querySelector(".botao-fechar").addEventListener("click", () => abrirFechamento(c.id, c.nomeCliente))
    cartao.querySelector(".botao-salvar-quantidade").addEventListener("click", (evento) => {
      const campoPessoas = cartao.querySelector(".campo-pessoas")
      const campoCriancas = cartao.querySelector(".campo-criancas")
      salvarQuantidadeComanda(c.id, Number(campoPessoas.value) || 0, Number(campoCriancas.value) || 0, evento.target)
    })
    comandasDaMesa.appendChild(cartao)
  }
}

async function removerItemEnviado(botao, comanda) {
  const item = comanda.itens.find(
    (i) => i.ref && i.ref.origem === botao.dataset.origem && i.ref.pedidoId === botao.dataset.pedido && String(i.ref.indice) === botao.dataset.indice,
  )
  const nome = item ? `${item.quantidade}x ${item.nome}` : "esse item"
  if (!confirm(`Remover ${nome} da comanda de ${comanda.nomeCliente || "Sem nome"}? O valor sai da conta.`)) return
  botao.disabled = true
  try {
    const resposta = await chamarApi("/api/remover-item", {
      method: "POST",
      body: JSON.stringify({ origem: botao.dataset.origem, pedidoId: botao.dataset.pedido, indice: Number(botao.dataset.indice) }),
    })
    const dados = await resposta.json().catch(() => ({}))
    if (!resposta.ok) alert(dados.erro || "Não deu pra remover o item")
    await atualizarEstado()
  } catch (erro) {
    if (erro?.name !== "AbortError") alert("Sem resposta do agente — confere se o item já sumiu antes de tentar de novo.")
  } finally {
    botao.disabled = false
  }
}

// Grupo pode mudar de tamanho no meio do atendimento (mais gente sentou,
// criança foi embora) — afeta o cálculo de couvert/brinquedoteca no
// fechamento. Antes disso não tinha como editar isso offline, só na hora
// de abrir a comanda.
async function salvarQuantidadeComanda(comandaId, quantidadePessoas, quantidadeCriancas, botao) {
  botao.disabled = true
  try {
    const resposta = await chamarApi("/api/comanda-quantidade", {
      method: "POST",
      body: JSON.stringify({ comandaId, quantidadePessoas, quantidadeCriancas }),
    })
    const dados = await resposta.json().catch(() => ({}))
    if (!resposta.ok) alert(dados.erro || "Não deu pra salvar")
    else await atualizarEstado()
  } catch (erro) {
    if (erro?.name !== "AbortError") alert("Não deu pra salvar — confere a rede Wi-Fi.")
  } finally {
    botao.disabled = false
  }
}

// Mostra o que já foi lançado nessa comanda — item pedido antes da queda
// (via painel online) ou pelo próprio Modo Local, tanto faz a origem, o
// garçom precisa ver os dois num lugar só. Sem isso, ao voltar pra tela de
// mesas não tinha como conferir o que já tinha sido pedido sem abrir de
// novo "Lançar pedido" (que só mostra o cardápio pra ADICIONAR, não o que
// já foi enviado).
function montarItensLancadosHtml(itens) {
  if (!itens || itens.length === 0) return ""
  const linhas = itens
    .map((item) => {
      const opcionaisTexto = (item.opcionaisSelecionados || [])
        .map((g) => `${g.grupoNome}: ${g.opcoes.map((o) => o.nome).join(", ")}`)
        .join(" · ")
      const detalhes = [opcionaisTexto, item.observacao ? `Obs: ${item.observacao}` : ""].filter(Boolean).join(" — ")
      // Mesmo cálculo do subtotalAproximadoComanda (preço sempre do cache do
      // cardápio, nunca inventado aqui) — sem isso o garçom via a lista de
      // itens sem valor nenhum, só o total lá embaixo, e não dava pra
      // conferir item por item como no painel online.
      const precoOpcionais = (item.opcionaisSelecionados || []).reduce(
        (s, g) => s + g.opcoes.reduce((s2, o) => s2 + o.preco, 0),
        0,
      )
      const itemCache = estado.cardapio.itensCardapio.find((i) => i.id === item.itemCardapioId)
      const precoItem = (itemCache?.preco ?? 0) + precoOpcionais
      // Remover item já enviado: só na central (PC do agente) — o servidor
      // também recusa vindo de qualquer outro aparelho.
      const botaoRemover =
        estado.central && item.ref
          ? ` <button type="button" class="remover-item" aria-label="Remover item" data-origem="${item.ref.origem}" data-pedido="${item.ref.pedidoId}" data-indice="${item.ref.indice}">×</button>`
          : ""
      return `<div class="linha-item"><span>${item.quantidade}x ${item.nome}${detalhes ? `<span class="detalhe-item">${detalhes}</span>` : ""}</span><span>${formatarPreco(precoItem * item.quantidade)}${botaoRemover}</span></div>`
    })
    .join("")
  return `<div class="itens-lancados">${linhas}</div>`
}

// Busca a prévia do total (soma o que já existia no servidor + o que foi
// lançado offline ainda não sincronizado) e mostra a tela de fechamento —
// o total de VERDADE é sempre recalculado do zero pelo servidor na hora de
// sincronizar, isso aqui é só pra não fechar "no escuro".
async function abrirFechamento(comandaId, nomeCliente) {
  comandaFechamentoId = comandaId
  // Mesa com várias comandas: sem o nome aqui o caixa não tinha como
  // conferir se estava fechando a conta certa (achado no teste de papéis).
  descricaoComandaFechamento = `${nomeCliente || "Sem nome"} · ${mesaAtual?.nome ?? "Mesa"}`
  subFechamento.textContent = descricaoComandaFechamento
  resumoFechamento.innerHTML = '<p class="sub" style="margin:0;">Calculando...</p>'
  campoFormaPagamento.value = "dinheiro"
  campoTaxaServico.checked = true
  campoDesconto.value = ""
  mostrarView(viewFechamento)

  try {
    const resposta = await chamarApi(`/api/comanda-total?comandaId=${encodeURIComponent(comandaId)}`)
    const total = await resposta.json()
    if (!resposta.ok) {
      resumoFechamento.innerHTML = `<p class="sub" style="margin:0;">${total.erro || "Não deu pra calcular o total"}</p>`
      return
    }

    linhaTaxaServico.style.display = total.taxaServicoAtiva ? "flex" : "none"

    const linhas = [`<div class="linha-total"><span>Itens</span><span>${formatarPreco(total.subtotal)}</span></div>`]
    if (total.couvert > 0) linhas.push(`<div class="linha-total"><span>Couvert</span><span>${formatarPreco(total.couvert)}</span></div>`)
    if (total.brinquedoteca > 0) linhas.push(`<div class="linha-total"><span>Brinquedoteca</span><span>${formatarPreco(total.brinquedoteca)}</span></div>`)
    if (total.taxaServicoAtiva) linhas.push(`<div class="linha-total"><span>Taxa de serviço (10%)</span><span>${formatarPreco(total.taxaServico)}</span></div>`)
    // Cliente já pagou parte da conta ONLINE antes da queda — sem essa
    // linha o garçom via o total bruto e arriscava cobrar de novo o que já
    // tinha sido pago (o servidor já cobra certo por trás, isso aqui é só
    // pra prévia não mentir).
    if (total.valorJaPago > 0) {
      linhas.push(`<div class="linha-total"><span>Já pago</span><span>-${formatarPreco(total.valorJaPago)}</span></div>`)
    }
    linhas.push(
      `<div class="linha-total final"><span>${total.valorJaPago > 0 ? "Falta pagar" : "Total"}</span><span id="valorTotalFechamento"></span></div>`,
    )
    resumoFechamento.innerHTML = linhas.join("")
    atualizarTotalFechamentoNaTela(total)

    campoTaxaServico.onchange = () => atualizarTotalFechamentoNaTela(total)
    campoDesconto.oninput = () => atualizarTotalFechamentoNaTela(total)
  } catch {
    resumoFechamento.innerHTML = '<p class="sub" style="margin:0;">Sem resposta do agente — confere a rede e tenta de novo.</p>'
  }
}

// Mesmo teto do servidor (fechar_comanda_local): desconto nunca deixa o
// total negativo, e pagamento já feito online antes da queda desconta do
// que falta cobrar agora — só pra prévia não mentir pro garçom antes de
// confirmar (o servidor recalcula tudo do zero de qualquer forma).
function atualizarTotalFechamentoNaTela(total) {
  const valorEl = document.getElementById("valorTotalFechamento")
  if (!valorEl) return
  const usaTaxa = total.taxaServicoAtiva && campoTaxaServico.checked
  const totalAntesDoDesconto = usaTaxa ? total.totalComTaxa : total.totalSemTaxa
  const desconto = Math.min(Math.max(0, Number(campoDesconto.value) || 0), totalAntesDoDesconto)
  const falta = Math.max(0, totalAntesDoDesconto - desconto - (total.valorJaPago || 0))
  valorEl.textContent = formatarPreco(falta)
}

document.getElementById("voltarDeFechamento").addEventListener("click", () => {
  comandaFechamentoId = null
  mostrarView(viewMesa)
  renderizarMesa()
})

// Quando cada conta foi mandada pra impressora — o card é redesenhado a
// cada atualização da tela, então a confirmação vive aqui, não no botão.
const contasImpressasEm = new Map()

// Usado no card da comanda (imprimir pro cliente conferir sem entrar no
// fechamento) e dentro da tela de fechamento.
async function imprimirConta(comandaId, botao) {
  if (!comandaId) return
  const textoOriginal = botao.textContent
  botao.disabled = true
  try {
    const resposta = await chamarApi("/api/imprimir-conta", {
      method: "POST",
      body: JSON.stringify({ comandaId }),
    })
    const dados = await resposta.json().catch(() => ({}))
    if (!resposta.ok) alert(dados.erro || "Não deu pra imprimir a conta")
    else {
      contasImpressasEm.set(comandaId, Date.now())
      botao.textContent = "✓ Conta enviada pra impressora"
      setTimeout(() => {
        botao.textContent = textoOriginal
        if (mesaAtual && !viewMesa.classList.contains("oculto")) renderizarMesa()
      }, 4000)
    }
  } catch (erro) {
    if (erro?.name === "AbortError") {
      alert("Sem resposta do agente — a impressão pode ter saído mesmo assim, confere o papel antes de tentar de novo.")
    } else {
      alert("Não deu pra imprimir a conta — confere se o celular ainda está na rede Wi-Fi da loja.")
    }
  } finally {
    botao.disabled = false
  }
}

botaoImprimirConta.addEventListener("click", () => imprimirConta(comandaFechamentoId, botaoImprimirConta))

botaoConfirmarFechamento.addEventListener("click", async () => {
  if (!comandaFechamentoId) return
  const forma = campoFormaPagamento.options[campoFormaPagamento.selectedIndex]?.text ?? campoFormaPagamento.value
  const total = document.getElementById("valorTotalFechamento")?.textContent ?? ""
  if (!confirm(`Fechar a conta de ${descricaoComandaFechamento}?

Total: ${total}
Pagamento: ${forma}`)) return
  const comandaId = comandaFechamentoId
  botaoConfirmarFechamento.disabled = true
  try {
    const resposta = await chamarApi("/api/fechar-comanda", {
      method: "POST",
      body: JSON.stringify({
        comandaId,
        formaPagamento: campoFormaPagamento.value,
        taxaServicoAceita: campoTaxaServico.checked,
        desconto: Number(campoDesconto.value) || 0,
        nomeGarcom,
      }),
    })
    const dados = await resposta.json()
    if (!resposta.ok) {
      alert(dados.erro || "Não deu pra fechar a comanda")
      return
    }
    comandaFechamentoId = null
    // Prestação de contas automática — best-effort, não trava o fechamento
    // se a impressora falhar (o garçom já teve a chance de imprimir antes
    // pelo botão "Imprimir conta" se quisesse conferir com o cliente).
    try {
      const respostaImpressao = await chamarApi("/api/imprimir-conta", {
        method: "POST",
        body: JSON.stringify({ comandaId }),
      })
      if (respostaImpressao.ok) {
        alert("Comanda fechada e conta impressa — vai confirmar com o servidor sozinha.")
      } else {
        const erroImpressao = await respostaImpressao.json().catch(() => ({}))
        alert(`Comanda fechada, mas não deu pra imprimir a conta: ${erroImpressao.erro || "erro desconhecido"}`)
      }
    } catch {
      alert("Comanda fechada, mas não deu pra imprimir a conta — confere a impressora.")
    }
    await atualizarEstado()
    mostrarView(viewMesa)
    renderizarMesa()
  } catch (erro) {
    if (erro?.name === "AbortError") {
      alert("Sem resposta do agente — confere se a comanda já sumiu da lista antes de tentar de novo.")
    } else {
      alert("Não deu pra fechar a comanda — confere se o celular ainda está na rede Wi-Fi da loja.")
    }
  } finally {
    botaoConfirmarFechamento.disabled = false
  }
})

// ---------------------------------------------------------------------
// Rascunho do pedido da MESA: o garçom anota o pedido de todo mundo da
// mesa (cada item marcado pra qual comanda/cliente), edita à vontade —
// troca item, quantidade, observação, passa de um cliente pro outro — e só
// então "Enviar tudo". Fica salvo no celular (localStorage, por mesa): tela
// bloqueada, página recarregada ou voltar de tela não perde nada. Antes
// era um carrinho por comanda que sumia ao voltar de tela.
// ---------------------------------------------------------------------
const PREFIXO_RASCUNHO = "nosso-rascunho:"

function lerRascunho(mesaId) {
  let lista
  try {
    lista = JSON.parse(localStorage.getItem(PREFIXO_RASCUNHO + mesaId) || "[]")
  } catch {
    return []
  }
  if (!Array.isArray(lista)) return []
  // Linha anotada com o id local da comanda passa a usar o id atual (real,
  // depois de sincronizar) — senão o mesmo cliente virava dois grupos.
  const comandas = estado.comandasPorMesa[mesaId] || []
  for (const linha of lista) {
    const atual = comandas.find((c) => c.idLocal && c.idLocal === linha.comandaId)
    if (atual) linha.comandaId = atual.id
  }
  return lista
}

function salvarRascunho(mesaId, lista) {
  try {
    if (lista.length === 0) localStorage.removeItem(PREFIXO_RASCUNHO + mesaId)
    else localStorage.setItem(PREFIXO_RASCUNHO + mesaId, JSON.stringify(lista))
  } catch {
    // Sem localStorage (modo privado lotado) — segue só em memória.
  }
  carrinho = lista
}

function totalItensRascunho(lista) {
  return lista.reduce((soma, i) => soma + i.quantidade, 0)
}

function mesmaLinha(a, b) {
  return (
    a.comandaId === b.comandaId &&
    a.itemCardapioId === b.itemCardapioId &&
    (a.observacao || "") === (b.observacao || "") &&
    JSON.stringify(a.opcionaisSelecionados || []) === JSON.stringify(b.opcionaisSelecionados || [])
  )
}

// Mesmo item, mesmo cliente, mesmos opcionais e mesma observação = soma na
// quantidade ("2x Água") em vez de virar duas linhas iguais.
function adicionarAoRascunho(novo) {
  const lista = lerRascunho(mesaAtual.id)
  const igual = lista.find((l) => mesmaLinha(l, novo))
  if (igual) igual.quantidade += novo.quantidade
  else lista.push({ ...novo, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}` })
  salvarRascunho(mesaAtual.id, lista)
  atualizarBarraCarrinho()
}

function escaparHtml(texto) {
  return String(texto ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
}

function comandasDaMesaAtual() {
  return mesaAtual ? estado.comandasPorMesa[mesaAtual.id] || [] : []
}

// Rascunho pode ter guardado o id local da comanda (antes de sincronizar) e
// a tela já mostrar o id real — os dois apontam pra mesma comanda.
function ehComanda(comanda, id) {
  return Boolean(comanda && id) && (comanda.id === id || comanda.idLocal === id)
}

function nomeComanda(comandaId) {
  const c = comandasDaMesaAtual().find((x) => ehComanda(x, comandaId))
  return c ? c.nomeCliente || "Sem nome" : "Comanda fechada"
}

// Abre comanda nova na mesa atual — usado pelo "+ Abrir comanda" da mesa e
// pelo "+ Cliente" do topo do pedido. Devolve a comanda ou null.
async function abrirNovaComanda() {
  // Cancelar desiste de abrir (antes criava uma comanda "Sem nome" mesmo
  // assim); OK com o campo vazio continua abrindo sem nome, de propósito.
  const respostaNome = prompt("Nome do cliente (opcional):", "")
  if (respostaNome === null) return null
  const nomeCliente = respostaNome.trim()
  // Pessoas/crianças só mudam a conta quando couvert/brinquedoteca estão
  // ligados — aí já pergunta na abertura (antes abria sempre com 1 pessoa e
  // o garçom tinha que lembrar de corrigir depois, senão o couvert saía
  // errado). Desligados, não pergunta nada pra não atrasar o garçom.
  const cobranca = estado.cardapio.configuracaoFechamento || {}
  let quantidadePessoas = 1
  let quantidadeCriancas = 0
  if (cobranca.couvertAtivo) {
    const r = prompt("Quantas pessoas na mesa? (entra no couvert)", "1")
    if (r === null) return null
    quantidadePessoas = Math.max(1, parseInt(r, 10) || 1)
  }
  if (cobranca.brinquedotecaAtiva) {
    const r = prompt("Quantas crianças na brinquedoteca?", "0")
    if (r === null) return null
    quantidadeCriancas = Math.max(0, parseInt(r, 10) || 0)
  }
  try {
    const resposta = await chamarApi("/api/abrir-comanda", {
      method: "POST",
      body: JSON.stringify({ mesaId: mesaAtual.id, nomeCliente, quantidadePessoas, quantidadeCriancas, nomeGarcom }),
    })
    const dados = await resposta.json()
    if (!resposta.ok) {
      alert(dados.erro || "Não deu pra abrir a comanda")
      return null
    }
    await atualizarEstado()
    return { id: dados.comandaId, nomeCliente }
  } catch (erro) {
    if (erro?.name === "AbortError") {
      alert("Sem resposta do agente — confere se a mesa já apareceu com comanda aberta antes de tentar de novo.")
    } else {
      alert("Não deu pra abrir a comanda — confere se o celular ainda está na rede Wi-Fi da loja.")
    }
    return null
  }
}

botaoAbrirComanda.addEventListener("click", async () => {
  botaoAbrirComanda.disabled = true
  try {
    const comanda = await abrirNovaComanda()
    if (comanda) abrirComanda(comanda)
  } finally {
    botaoAbrirComanda.disabled = false
  }
})

function abrirComanda(comanda) {
  comandaAtual = comanda
  carrinho = lerRascunho(mesaAtual.id)
  categoriaAtiva = categoriaAtiva ?? estado.cardapio.categorias[0]?.id ?? null
  tituloComanda.textContent = `${mesaAtual.nome} — anotar pedido`
  renderizarParaQuem()
  renderizarCategorias()
  renderizarItens()
  atualizarBarraCarrinho()
  mostrarView(viewComanda)
}

// "Pra quem:" — chips com as comandas da mesa; o item adicionado vai pra
// comanda selecionada.
function renderizarParaQuem() {
  paraQuem.innerHTML = '<span class="rotulo">Pra quem:</span>'
  for (const c of comandasDaMesaAtual()) {
    if (c.fechamentoPendente) continue
    const chip = document.createElement("button")
    chip.type = "button"
    chip.className = "chip" + (comandaAtual && (ehComanda(c, comandaAtual.id) || ehComanda(comandaAtual, c.id)) ? " ativo" : "")
    chip.textContent = c.nomeCliente || "Sem nome"
    chip.addEventListener("click", () => {
      comandaAtual = c
      renderizarParaQuem()
    })
    paraQuem.appendChild(chip)
  }
  const novo = document.createElement("button")
  novo.type = "button"
  novo.className = "chip chip-novo"
  novo.textContent = "+ Cliente"
  novo.addEventListener("click", async () => {
    novo.disabled = true
    const comanda = await abrirNovaComanda()
    novo.disabled = false
    if (comanda) {
      comandaAtual = comanda
      renderizarParaQuem()
    }
  })
  paraQuem.appendChild(novo)
}

function renderizarCategorias() {
  tabsCategorias.innerHTML = ""
  for (const categoria of estado.cardapio.categorias) {
    const botao = document.createElement("button")
    botao.textContent = categoria.nome
    botao.className = categoria.id === categoriaAtiva ? "ativo" : ""
    botao.addEventListener("click", () => {
      categoriaAtiva = categoria.id
      renderizarCategorias()
      renderizarItens()
    })
    tabsCategorias.appendChild(botao)
  }
}

function formatarPreco(valor) {
  return valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })
}

function grupoOpcionaisPorId(id) {
  return estado.cardapio.gruposOpcionais.find((g) => g.id === id)
}

function renderizarItens() {
  gradeItens.innerHTML = ""
  const itens = estado.cardapio.itensCardapio.filter((i) => i.categoriaId === categoriaAtiva)
  for (const item of itens) {
    const cartao = document.createElement("div")
    cartao.className = "item-card"

    const grupos = (item.gruposOpcionaisIds || []).map(grupoOpcionaisPorId).filter(Boolean)
    const idsInputs = []

    let htmlGrupos = ""
    for (const grupo of grupos) {
      htmlGrupos += `<div class="grupo-opcional" data-grupo-id="${grupo.id}" data-grupo-nome="${grupo.nome}" data-grupo-tipo="${grupo.tipo}">
        <div class="titulo">${grupo.nome}${grupo.obrigatorio ? " (obrigatório)" : ""}</div>
        ${grupo.opcoes
          .map(
            (opcao) => `<label class="opcao-linha">
              <input type="${grupo.tipo === "unica" ? "radio" : "checkbox"}" name="grupo-${grupo.id}-${item.id}" value="${opcao.id}" data-nome="${opcao.nome}" data-preco="${opcao.preco}" />
              ${opcao.nome}${opcao.preco > 0 ? ` (+${formatarPreco(opcao.preco)})` : ""}
            </label>`,
          )
          .join("")}
      </div>`
    }

    cartao.innerHTML = `
      <div class="nome">${item.nome}</div>
      <div class="preco">${formatarPreco(item.preco)}</div>
      ${htmlGrupos}
      <button type="button" class="adicionar">Adicionar</button>
    `

    cartao.querySelector(".adicionar").addEventListener("click", () => {
      const opcionaisSelecionados = []
      for (const grupoEl of cartao.querySelectorAll(".grupo-opcional")) {
        const marcados = Array.from(grupoEl.querySelectorAll("input:checked"))
        if (marcados.length === 0) continue
        opcionaisSelecionados.push({
          grupoNome: grupoEl.dataset.grupoNome,
          opcoes: marcados.map((el) => ({ id: el.value, nome: el.dataset.nome, preco: Number(el.dataset.preco) })),
        })
      }
      if (!comandaAtual) {
        alert("Escolha pra quem é o item (topo da tela) antes de adicionar.")
        return
      }
      adicionarAoRascunho({
        comandaId: comandaAtual.id,
        itemCardapioId: item.id,
        nome: item.nome,
        quantidade: 1,
        observacao: "",
        opcionaisSelecionados,
        precoUnitario: item.preco,
      })
      cartao.querySelectorAll("input").forEach((el) => (el.checked = false))
      const botaoAdicionar = cartao.querySelector(".adicionar")
      botaoAdicionar.textContent = "✓ Adicionado"
      setTimeout(() => (botaoAdicionar.textContent = "Adicionar"), 900)
    })

    gradeItens.appendChild(cartao)
  }
}


function precoLinha(linha) {
  const opcionais = (linha.opcionaisSelecionados || []).reduce((s, g) => s + g.opcoes.reduce((s2, o) => s2 + o.preco, 0), 0)
  return ((linha.precoUnitario || 0) + opcionais) * linha.quantidade
}

function atualizarBarraCarrinho() {
  barraCarrinho.classList.toggle("visivel", carrinho.length > 0)
  const totalItens = totalItensRascunho(carrinho)
  const valor = carrinho.reduce((soma, i) => soma + precoLinha(i), 0)
  resumoCarrinho.textContent = `📝 ${totalItens} ${totalItens === 1 ? "item anotado" : "itens anotados"} · ${formatarPreco(valor)} — ver/editar`
  if (carrinho.length === 0) painelCarrinho.classList.remove("visivel")
  if (painelCarrinho.classList.contains("visivel")) renderizarPainelCarrinho()
}

function alterarLinha(id, mudar) {
  const lista = lerRascunho(mesaAtual.id)
  const indice = lista.findIndex((l) => l.id === id)
  if (indice === -1) return
  const linha = lista[indice]
  if (mudar(linha) === "remover" || linha.quantidade <= 0) lista.splice(indice, 1)
  salvarRascunho(mesaAtual.id, lista)
  atualizarBarraCarrinho()
}

// Lista do rascunho agrupada por cliente: − / + na quantidade, observação,
// trocar de cliente (select) e remover.
function renderizarPainelCarrinho() {
  painelCarrinho.innerHTML = ""
  const comandas = comandasDaMesaAtual().filter((c) => !c.fechamentoPendente)
  const grupos = new Map()
  for (const linha of carrinho) {
    if (!grupos.has(linha.comandaId)) grupos.set(linha.comandaId, [])
    grupos.get(linha.comandaId).push(linha)
  }
  for (const [comandaId, linhas] of grupos) {
    const titulo = document.createElement("div")
    titulo.className = "titulo-grupo-rascunho"
    titulo.textContent = nomeComanda(comandaId)
    painelCarrinho.appendChild(titulo)
    for (const item of linhas) {
      const opcionaisTexto = (item.opcionaisSelecionados || [])
        .map((g) => `${g.grupoNome}: ${g.opcoes.map((o) => o.nome).join(", ")}`)
        .join(" · ")
      const opcoesDono = comandas
        .map((c) => `<option value="${c.id}" ${ehComanda(c, item.comandaId) ? "selected" : ""}>${escaparHtml(c.nomeCliente || "Sem nome")}</option>`)
        .join("")
      const linha = document.createElement("div")
      linha.className = "linha-carrinho"
      linha.innerHTML = `
        <div class="info">
          <div>${escaparHtml(item.nome)} <span class="preco-linha">${formatarPreco(precoLinha(item))}</span></div>
          ${opcionaisTexto ? `<span class="detalhe">${escaparHtml(opcionaisTexto)}</span>` : ""}
          ${item.observacao ? `<span class="detalhe obs">Obs: ${escaparHtml(item.observacao)}</span>` : ""}
          <div class="acoes-linha">
            <button type="button" class="qtd menos" aria-label="Diminuir">−</button>
            <span class="qtd-valor">${item.quantidade}</span>
            <button type="button" class="qtd mais" aria-label="Aumentar">+</button>
            <button type="button" class="obs-botao">✏️ Obs</button>
            ${comandas.length > 1 ? `<select class="dono" aria-label="Pra quem">${opcoesDono}</select>` : ""}
          </div>
        </div>
        <button type="button" class="remover" aria-label="Remover item">×</button>
      `
      linha.querySelector(".menos").addEventListener("click", () => alterarLinha(item.id, (l) => (l.quantidade -= 1)))
      linha.querySelector(".mais").addEventListener("click", () => alterarLinha(item.id, (l) => (l.quantidade += 1)))
      linha.querySelector(".remover").addEventListener("click", () => alterarLinha(item.id, () => "remover"))
      linha.querySelector(".obs-botao").addEventListener("click", () => {
        const texto = prompt(`Observação pra ${item.nome} (ex: sem cebola, sem gelo):`, item.observacao || "")
        if (texto === null) return
        alterarLinha(item.id, (l) => (l.observacao = texto.trim().slice(0, 140)))
      })
      linha.querySelector(".dono")?.addEventListener("change", (evento) => {
        alterarLinha(item.id, (l) => (l.comandaId = evento.target.value))
      })
      painelCarrinho.appendChild(linha)
    }
  }
}

resumoCarrinho.addEventListener("click", () => {
  painelCarrinho.classList.toggle("visivel")
  if (painelCarrinho.classList.contains("visivel")) renderizarPainelCarrinho()
})

// Um pedido por comanda (é assim que a conta de cada cliente fica certa),
// mandados numa chamada só — o agente imprime UM papel por impressora,
// separado por cliente. O que der certo sai do rascunho; o que falhar
// continua lá pra tentar de novo — nunca some item sem ter ido.
botaoEnviarPedido.addEventListener("click", async () => {
  const lista = lerRascunho(mesaAtual.id)
  if (lista.length === 0) return
  botaoEnviarPedido.disabled = true
  const grupos = new Map()
  for (const linha of lista) {
    if (!grupos.has(linha.comandaId)) grupos.set(linha.comandaId, [])
    grupos.get(linha.comandaId).push(linha)
  }
  const erros = []
  try {
    const resposta = await chamarApi("/api/pedidos-mesa", {
      method: "POST",
      body: JSON.stringify({
        nomeGarcom,
        grupos: [...grupos].map(([comandaId, linhas]) => ({
          comandaId,
          itens: linhas.map((i) => ({
            itemCardapioId: i.itemCardapioId,
            nome: i.nome,
            quantidade: i.quantidade,
            observacao: i.observacao || "",
            opcionaisSelecionados: i.opcionaisSelecionados,
          })),
        })),
      }),
    })
    const dados = await resposta.json().catch(() => ({}))
    if (!resposta.ok) {
      erros.push(dados.erro || "não deu pra enviar")
    } else {
      const enviadas = new Set((dados.resultados || []).filter((r) => r.ok).map((r) => r.comandaId))
      for (const r of dados.resultados || []) if (!r.ok) erros.push(`${nomeComanda(r.comandaId)}: ${r.erro || "não deu pra enviar"}`)
      salvarRascunho(mesaAtual.id, lerRascunho(mesaAtual.id).filter((l) => !enviadas.has(l.comandaId)))
    }
  } catch (erro) {
    // AbortError = timeout (rede local piscou). Os pedidos podem já ter
    // sido salvos no agente — o rascunho fica, e o garçom confere antes de
    // mandar de novo pra não duplicar.
    erros.push(
      erro?.name === "AbortError"
        ? "Sem resposta do agente — confere na mesa se os pedidos já apareceram antes de enviar de novo"
        : "Celular fora da rede Wi-Fi da loja?",
    )
  } finally {
    botaoEnviarPedido.disabled = false
  }
  await atualizarEstado()
  atualizarBarraCarrinho()
  if (erros.length > 0) {
    alert(`Alguns itens não foram enviados e continuam anotados:\n\n${erros.join("\n")}`)
    return
  }
  mostrarView(viewMesa)
  renderizarMesa()
})

document.getElementById("voltarParaMesa").addEventListener("click", () => {
  // O rascunho fica salvo — voltar de tela não perde nada.
  comandaAtual = null
  painelCarrinho.classList.remove("visivel")
  mostrarView(viewMesa)
  renderizarMesa()
})

// QR code do agente já embute o token no link (?token=...) — se veio por
// aí, entra sozinho sem passar pela tela de digitar nada. Tira o token da
// URL depois (history.replaceState) pra não ficar exposto na barra de
// endereço/histórico do navegador do celular.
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
    // Busca o nome do restaurante em paralelo (não bloqueia a entrada) —
    // token já validado antes, isso aqui é só pro cabeçalho não ficar
    // genérico numa volta normal à tela. Se falhar, o poll de /api/estado
    // já cuida de detectar token inválido (401) e deslogar sozinho.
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
