const CHAVE_TOKEN = "nosso_modo_local_token"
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

let token = localStorage.getItem(CHAVE_TOKEN) || ""
let estado = { cardapio: { categorias: [], itensCardapio: [], gruposOpcionais: [], mesas: [] }, comandasPorMesa: {}, totalPendente: 0, online: true }
let mesaAtual = null
let comandaAtual = null
let categoriaAtiva = null
let carrinho = []
let comandaFechamentoId = null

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
    headers: { "Content-Type": "application/json", "X-Modo-Local-Token": token, ...(opcoes.headers || {}) },
  }).finally(() => clearTimeout(timeoutId))
}

// Usado tanto pelo botão "Entrar" (token digitado/colado) quanto pelo
// QR code (token já vem embutido no link — mesma validação, sem o garçom
// digitar nada). Retorna true se validou e já entrou.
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
  atualizarEstado()
  setInterval(atualizarEstado, INTERVALO_POLL_MS)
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
    textoConexao.textContent = estado.totalPendente > 0 ? `🟢 Online — sincronizando ${estado.totalPendente} pendente(s)` : "🟢 Online"
  } else {
    bolinha.style.background = "#e2555c"
    textoConexao.textContent = `🔴 Sem internet — pedidos ficam guardados aqui e sincronizam sozinhos depois${estado.totalPendente > 0 ? ` (${estado.totalPendente} pendente)` : ""}`
  }
}

function mostrarView(view) {
  ;[viewMesas, viewMesa, viewComanda, viewFechamento].forEach((v) => v.classList.add("oculto"))
  view.classList.remove("oculto")
  barraCarrinho.classList.toggle("visivel", view === viewComanda && carrinho.length > 0)
}

function renderizarMesas() {
  gradeMesas.innerHTML = ""
  for (const mesa of estado.cardapio.mesas) {
    const comandas = estado.comandasPorMesa[mesa.id] || []
    const botao = document.createElement("button")
    botao.className = "mesa-botao" + (comandas.length > 0 ? " tem-comanda" : "")
    botao.innerHTML = `${mesa.nome}${comandas.length > 0 ? `<span class="contagem">${comandas.length} comanda${comandas.length > 1 ? "s" : ""}</span>` : ""}`
    botao.addEventListener("click", () => abrirMesa(mesa))
    gradeMesas.appendChild(botao)
  }
}

function abrirMesa(mesa) {
  mesaAtual = mesa
  tituloMesa.textContent = mesa.nome
  renderizarMesa()
  mostrarView(viewMesa)
}

function renderizarMesa() {
  const comandas = estado.comandasPorMesa[mesaAtual.id] || []
  comandasDaMesa.innerHTML = ""
  if (comandas.length === 0) {
    comandasDaMesa.innerHTML = '<p class="sub">Nenhuma comanda aberta nessa mesa.</p>'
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
      <button type="button" class="botao-secundario botao-lancar" ${c.fechamentoPendente ? "disabled" : ""}>Lançar pedido</button>
      <button type="button" class="botao-secundario botao-fechar" ${c.fechamentoPendente ? "disabled" : ""}>Fechar comanda</button>
    `
    cartao.querySelector(".botao-lancar").addEventListener("click", () => abrirComanda(c))
    cartao.querySelector(".botao-fechar").addEventListener("click", () => abrirFechamento(c.id))
    comandasDaMesa.appendChild(cartao)
  }
}

// Busca a prévia do total (soma o que já existia no servidor + o que foi
// lançado offline ainda não sincronizado) e mostra a tela de fechamento —
// o total de VERDADE é sempre recalculado do zero pelo servidor na hora de
// sincronizar, isso aqui é só pra não fechar "no escuro".
async function abrirFechamento(comandaId) {
  comandaFechamentoId = comandaId
  subFechamento.textContent = ""
  resumoFechamento.innerHTML = '<p class="sub" style="margin:0;">Calculando...</p>'
  campoFormaPagamento.value = "dinheiro"
  campoTaxaServico.checked = true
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
    linhas.push(`<div class="linha-total final"><span>Total</span><span id="valorTotalFechamento"></span></div>`)
    resumoFechamento.innerHTML = linhas.join("")
    atualizarTotalFechamentoNaTela(total)

    campoTaxaServico.onchange = () => atualizarTotalFechamentoNaTela(total)
  } catch {
    resumoFechamento.innerHTML = '<p class="sub" style="margin:0;">Sem resposta do agente — confere a rede e tenta de novo.</p>'
  }
}

function atualizarTotalFechamentoNaTela(total) {
  const valorEl = document.getElementById("valorTotalFechamento")
  if (!valorEl) return
  const usaTaxa = total.taxaServicoAtiva && campoTaxaServico.checked
  valorEl.textContent = formatarPreco(usaTaxa ? total.totalComTaxa : total.totalSemTaxa)
}

document.getElementById("voltarDeFechamento").addEventListener("click", () => {
  comandaFechamentoId = null
  mostrarView(viewMesa)
  renderizarMesa()
})

botaoConfirmarFechamento.addEventListener("click", async () => {
  if (!comandaFechamentoId) return
  botaoConfirmarFechamento.disabled = true
  try {
    const resposta = await chamarApi("/api/fechar-comanda", {
      method: "POST",
      body: JSON.stringify({
        comandaId: comandaFechamentoId,
        formaPagamento: campoFormaPagamento.value,
        taxaServicoAceita: campoTaxaServico.checked,
      }),
    })
    const dados = await resposta.json()
    if (!resposta.ok) {
      alert(dados.erro || "Não deu pra fechar a comanda")
      return
    }
    comandaFechamentoId = null
    await atualizarEstado()
    mostrarView(viewMesa)
    renderizarMesa()
    alert("Comanda fechada — vai confirmar com o servidor sozinha.")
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

botaoAbrirComanda.addEventListener("click", async () => {
  const nomeCliente = prompt("Nome do cliente (opcional):", "") || ""
  botaoAbrirComanda.disabled = true
  try {
    const resposta = await chamarApi("/api/abrir-comanda", {
      method: "POST",
      body: JSON.stringify({ mesaId: mesaAtual.id, nomeCliente, quantidadePessoas: 1, quantidadeCriancas: 0 }),
    })
    const dados = await resposta.json()
    if (!resposta.ok) {
      alert(dados.erro || "Não deu pra abrir a comanda")
      return
    }
    await atualizarEstado()
    abrirComanda({ id: dados.comandaId, nomeCliente })
  } catch (erro) {
    if (erro?.name === "AbortError") {
      alert("Sem resposta do agente — confere se a mesa já apareceu com comanda aberta antes de tentar de novo.")
    } else {
      alert("Não deu pra abrir a comanda — confere se o celular ainda está na rede Wi-Fi da loja.")
    }
  } finally {
    botaoAbrirComanda.disabled = false
  }
})

function abrirComanda(comanda) {
  comandaAtual = comanda
  carrinho = []
  categoriaAtiva = estado.cardapio.categorias[0]?.id ?? null
  tituloComanda.textContent = comanda.nomeCliente || "Comanda"
  renderizarCategorias()
  renderizarItens()
  atualizarBarraCarrinho()
  mostrarView(viewComanda)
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
      carrinho.push({
        itemCardapioId: item.id,
        nome: item.nome,
        quantidade: 1,
        observacao: "",
        opcionaisSelecionados,
        precoUnitario: item.preco,
      })
      atualizarBarraCarrinho()
      cartao.querySelectorAll("input").forEach((el) => (el.checked = false))
    })

    gradeItens.appendChild(cartao)
  }
}

function atualizarBarraCarrinho() {
  barraCarrinho.classList.toggle("visivel", carrinho.length > 0)
  const totalItens = carrinho.reduce((soma, i) => soma + i.quantidade, 0)
  resumoCarrinho.textContent = `${totalItens} item${totalItens !== 1 ? "s" : ""} no pedido`
}

botaoEnviarPedido.addEventListener("click", async () => {
  if (carrinho.length === 0) return
  botaoEnviarPedido.disabled = true
  try {
    const resposta = await chamarApi("/api/pedido", {
      method: "POST",
      body: JSON.stringify({
        comandaId: comandaAtual.id,
        itens: carrinho.map((i) => ({
          itemCardapioId: i.itemCardapioId,
          nome: i.nome,
          quantidade: i.quantidade,
          observacao: i.observacao,
          opcionaisSelecionados: i.opcionaisSelecionados,
        })),
      }),
    })
    const dados = await resposta.json()
    if (!resposta.ok) {
      alert(dados.erro || "Não deu pra enviar o pedido")
      return
    }
    carrinho = []
    atualizarBarraCarrinho()
    await atualizarEstado()
    mostrarView(viewMesa)
    renderizarMesa()
  } catch (erro) {
    // AbortError = timeout (rede local piscou). O pedido pode já ter sido
    // salvo no agente mesmo assim (ele grava antes de responder) — por
    // segurança, confere o estado antes de deixar o garçom mandar de novo
    // e arriscar duplicar.
    if (erro?.name === "AbortError") {
      alert("Sem resposta do agente — confere na tela de mesas se o pedido já apareceu antes de tentar de novo.")
    } else {
      alert("Não deu pra enviar o pedido — confere se o celular ainda está na rede Wi-Fi da loja.")
    }
  } finally {
    botaoEnviarPedido.disabled = false
  }
})

document.getElementById("voltarParaMesas").addEventListener("click", () => {
  mesaAtual = null
  mostrarView(viewMesas)
  renderizarMesas()
})
document.getElementById("voltarParaMesa").addEventListener("click", () => {
  comandaAtual = null
  carrinho = []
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
  if (token) iniciarTelaPrincipal()
}

iniciar()
