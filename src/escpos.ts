// Monta o buffer ESC/POS da comanda. Gerado na mão (sem lib externa) pra não
// depender de binding nativo — texto puro + os poucos comandos necessários
// (inicializar, cortar papel). Largura fixa em 32 colunas (papel 58mm, o
// tipo mais comum em impressora térmica barata) — ajustar quando confirmar
// o modelo real. Acentos são removidos porque a codepage padrão da maioria
// das impressoras baratas não é UTF-8; sem confirmar o modelo, é mais
// seguro perder o acento do que arriscar caractere quebrado.

export interface ItemPedidoImpressao {
  nome: string
  quantidade: number
  observacao: string | null
  opcionais: { grupoNome: string; opcoes: { nome: string; preco: number }[] }[] | null
}

export interface DadosRestauranteImpressao {
  nome: string
  endereco: string | null
  telefone: string | null
  setorNome?: string | null
}

export interface PedidoParaImprimir {
  pedido_id: string
  cliente_nome: string | null
  cliente_telefone: string | null
  bairro_nome: string | null
  endereco: string | null
  numero: string | null
  referencia: string | null
  tipo_entrega: string
  forma_pagamento: string
  troco_para: number | null
  valor_total: number
  criado_em: string
  itens: ItemPedidoImpressao[]
  mesa_nome: string | null
  comanda_cliente: string | null
  // Só vem preenchido quando o restaurante tem 2+ impressoras/setores.
  setor_nome: string | null
  // true = impressora principal, sempre recebe o pedido inteiro. false =
  // impressora secundária, recebe só os itens marcados pra ela (cópia
  // parcial ADICIONAL — nunca substitui o que a principal já imprimiu).
  ticket_completo: boolean
}

const LARGURA = 32
const ESC = 0x1b
const GS = 0x1d

const rotuloFormaPagamento: Record<string, string> = {
  pix: "Pix",
  cartao: "Cartao",
  dinheiro: "Dinheiro",
  maquininha: "Maquininha na entrega",
}

function removerAcentos(texto: string): string {
  const codigoInicio = 0x0300
  const codigoFim = 0x036f
  let resultado = ""
  for (const caractere of texto.normalize("NFD")) {
    const codigo = caractere.codePointAt(0) ?? 0
    if (codigo < codigoInicio || codigo > codigoFim) resultado += caractere
  }
  return resultado
}

function formatarPreco(valor: number): string {
  return `R$ ${valor.toFixed(2).replace(".", ",")}`
}

function centralizar(texto: string): string {
  const t = removerAcentos(texto).slice(0, LARGURA)
  const espacos = Math.max(0, Math.floor((LARGURA - t.length) / 2))
  return " ".repeat(espacos) + t
}

// `recuo` é aplicado depois da quebra (não embutido no texto de entrada) —
// se fosse embutido, o split(" ") usado pra quebrar palavra por palavra
// colapsaria os espaços extras e o recuo desapareceria.
function quebrarLinha(texto: string, recuo = 0, largura = LARGURA): string[] {
  const larguraUtil = largura - recuo
  const prefixo = " ".repeat(recuo)
  const palavras = removerAcentos(texto).split(" ")
  const linhas: string[] = []
  let atual = ""
  for (const palavra of palavras) {
    const tentativa = (atual + " " + palavra).trim()
    if (tentativa.length > larguraUtil) {
      if (atual) linhas.push(prefixo + atual)
      atual = palavra
    } else {
      atual = tentativa
    }
  }
  if (atual) linhas.push(prefixo + atual)
  return linhas.length > 0 ? linhas : [prefixo]
}

const SEPARADOR = "-".repeat(LARGURA)
const DUPLO = "=".repeat(LARGURA)

// Comando ESC/POS padrão (GS ( k) pra QR code, suportado pela grande
// maioria das térmicas baratas compatíveis com Epson. 4 passos: escolhe
// modelo, define tamanho do módulo, define correção de erro, guarda o
// dado, manda imprimir o que guardou — nessa ordem exata.
function bufferQrCode(dados: string): Buffer {
  const bytesDado = Buffer.from(dados, "ascii")
  const tamanhoArmazenar = bytesDado.length + 3 // +3 = cn, fn, m
  const pL = tamanhoArmazenar & 0xff
  const pH = (tamanhoArmazenar >> 8) & 0xff

  return Buffer.concat([
    Buffer.from([GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]), // modelo 2
    Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x06]), // tamanho do módulo (6 = legível de perto sem exagerar no papel)
    Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31]), // correção de erro nível M
    Buffer.from([GS, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30]), // guarda o dado
    bytesDado,
    Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]), // imprime o que guardou
  ])
}

// Tíquete do ponto de mototáxi — só o essencial pra entrega (endereço,
// contato, valor a cobrar se for dinheiro) + QR code que leva direto pra
// tela de confirmação daquele pedido específico (sem precisar digitar
// número de pedido nenhum, só o código de 4 dígitos na hora da entrega).
export function montarTiqueteMototaxi(
  restaurante: { nome: string; endereco: string | null; telefone: string | null },
  pedido: {
    pedido_id: string
    cliente_nome: string | null
    bairro_nome: string | null
    endereco: string | null
    numero: string | null
    referencia: string | null
    forma_pagamento: string
    valor_total: number
    criado_em: string
  },
  urlConfirmacao: string,
): Buffer {
  const linhas: string[] = []

  linhas.push(centralizar("ENTREGA - MOTOTAXI"))
  linhas.push(DUPLO)
  linhas.push(`Pedido #${pedido.pedido_id.slice(0, 8)}`)
  linhas.push(new Date(pedido.criado_em).toLocaleString("pt-BR"))
  linhas.push(SEPARADOR)

  // Retirada primeiro — o motoboy sai do ponto sem saber nada do pedido
  // ainda, precisa saber ONDE BUSCAR antes de saber pra onde levar.
  linhas.push("RETIRAR EM:")
  linhas.push(removerAcentos(restaurante.nome || "Restaurante"))
  if (restaurante.endereco) quebrarLinha(restaurante.endereco).forEach((l) => linhas.push(l))
  if (restaurante.telefone) linhas.push(removerAcentos(restaurante.telefone))

  linhas.push(SEPARADOR)
  linhas.push("ENTREGAR EM:")
  linhas.push(removerAcentos(`Cliente: ${pedido.cliente_nome ?? "-"}`))
  const endereco = [pedido.endereco, pedido.numero].filter(Boolean).join(", ")
  if (endereco) quebrarLinha(endereco).forEach((l) => linhas.push(l))
  if (pedido.bairro_nome) linhas.push(removerAcentos(pedido.bairro_nome))
  if (pedido.referencia) quebrarLinha(`Ref: ${pedido.referencia}`).forEach((l) => linhas.push(l))

  linhas.push(SEPARADOR)
  if (pedido.forma_pagamento === "dinheiro") {
    linhas.push(`COBRAR: ${formatarPreco(pedido.valor_total)}`)
  } else {
    linhas.push("Ja pago (Pix/cartao)")
  }
  linhas.push(DUPLO)
  linhas.push(centralizar("Aponte a camera aqui"))
  linhas.push(centralizar("pra confirmar a entrega"))
  linhas.push("")

  const texto = linhas.join("\n") + "\n"

  return Buffer.concat([
    Buffer.from([ESC, 0x40]),
    Buffer.from(texto, "ascii"),
    bufferQrCode(urlConfirmacao),
    Buffer.from("\n\n\n\n", "ascii"),
    Buffer.from([GS, 0x56, 0x00]),
  ])
}

export function montarComanda(restaurante: DadosRestauranteImpressao, pedido: PedidoParaImprimir): Buffer {
  const linhas: string[] = []

  linhas.push(centralizar(restaurante.nome || "Nosso"))
  if (restaurante.endereco) quebrarLinha(restaurante.endereco).forEach((l) => linhas.push(centralizar(l.trim())))
  if (restaurante.telefone) linhas.push(centralizar(restaurante.telefone))
  linhas.push(DUPLO)
  // Só aparece quando o restaurante tem 2+ impressoras — restaurante de 1
  // impressora só continua com saída idêntica a antes dessa feature.
  if (pedido.setor_nome) linhas.push(centralizar(`>> ${removerAcentos(pedido.setor_nome).toUpperCase()} <<`))
  linhas.push(`Pedido #${pedido.pedido_id.slice(0, 8)}`)
  linhas.push(new Date(pedido.criado_em).toLocaleString("pt-BR"))
  linhas.push(SEPARADOR)

  if (pedido.tipo_entrega === "mesa") {
    linhas.push(centralizar(removerAcentos(pedido.mesa_nome ?? "Mesa")))
    linhas.push(removerAcentos(`Comanda: ${pedido.comanda_cliente ?? "-"}`))
  } else {
    linhas.push(removerAcentos(`Cliente: ${pedido.cliente_nome ?? "-"}`))
    if (pedido.cliente_telefone) linhas.push(removerAcentos(`Tel: ${pedido.cliente_telefone}`))

    if (pedido.tipo_entrega === "retirada") {
      linhas.push("RETIRADA NO LOCAL")
    } else {
      const endereco = [pedido.endereco, pedido.numero].filter(Boolean).join(", ")
      if (endereco) quebrarLinha(endereco).forEach((l) => linhas.push(l))
      if (pedido.bairro_nome) linhas.push(removerAcentos(pedido.bairro_nome))
      if (pedido.referencia) quebrarLinha(`Ref: ${pedido.referencia}`).forEach((l) => linhas.push(l))
    }
  }

  linhas.push(SEPARADOR)
  for (const item of pedido.itens) {
    quebrarLinha(`${item.quantidade}x ${item.nome}`).forEach((l) => linhas.push(l))
    for (const grupo of item.opcionais ?? []) {
      const nomesOpcoes = grupo.opcoes.map((o) => o.nome).join(", ")
      if (nomesOpcoes) quebrarLinha(`${grupo.grupoNome}: ${nomesOpcoes}`, 2).forEach((l) => linhas.push(l))
    }
    if (item.observacao) quebrarLinha(`Obs: ${item.observacao}`, 2).forEach((l) => linhas.push(l))
  }

  linhas.push(SEPARADOR)
  if (pedido.tipo_entrega !== "mesa") {
    linhas.push(removerAcentos(`Pagamento: ${rotuloFormaPagamento[pedido.forma_pagamento] ?? pedido.forma_pagamento}`))
    if (pedido.forma_pagamento === "dinheiro" && pedido.troco_para) {
      linhas.push(`Troco para: ${formatarPreco(pedido.troco_para)}`)
    }
  }
  linhas.push(DUPLO)
  // Ticket parcial (impressora secundária, só um recorte dos itens) mostra
  // o total do PEDIDO INTEIRO mesmo assim — rótulo deixa isso explícito
  // pra não confundir quem está lendo a comanda. A principal mostra normal,
  // já que ali o total bate com os itens listados ali mesmo.
  const rotuloTotal = pedido.ticket_completo ? "TOTAL" : "TOTAL DO PEDIDO (inclui outros setores)"
  linhas.push(`${rotuloTotal}: ${formatarPreco(pedido.valor_total)}`)
  linhas.push(DUPLO)
  // O cortador fica alguns milímetros abaixo da cabeça de impressão — sem
  // esse espaço o corte acontece em cima do TOTAL antes do papel avançar o
  // suficiente pra ele ficar visível por completo (mesmo bug já corrigido
  // no agente do Estoque & Caixa).
  linhas.push("", "", "", "", "", "")

  const texto = linhas.join("\n") + "\n"

  return Buffer.concat([
    Buffer.from([ESC, 0x40]), // inicializa a impressora
    Buffer.from(texto, "ascii"),
    Buffer.from([GS, 0x56, 0x00]), // corte total do papel
  ])
}
