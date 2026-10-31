// Bancada de teste: sobe o servidor local REAL do agente com um restaurante
// fictício, em pasta temporária, porta 4199 e impressoras falsas (9101/9102).
// Toda chamada à internet é recusada aqui dentro: não encosta na nuvem nem em
// dado de cliente, e dá pra rodar com o agente instalado aberto.
//
// Uso (pela pasta do agente, depois de tsc e build:garcom):
//   node teste/impressora-falsa.js <pasta> Principal:9101 Bar:9102
//   env -u ELECTRON_RUN_AS_NODE npx electron teste/bancada.js <pasta-de-dados>
const { app } = require("electron")
const { createHash } = require("crypto")
const fs = require("fs")
const path = require("path")

globalThis.fetch = () => Promise.reject(new TypeError("fetch failed (bancada sem internet)"))

const AGENTE = path.join(__dirname, "..")
const BORA = path.join(AGENTE, "..", "bora")
const dados = path.resolve(process.argv[process.argv.length - 1])
fs.rmSync(dados, { recursive: true, force: true })
fs.mkdirSync(path.join(dados, "fotos-cardapio"), { recursive: true })
app.setPath("userData", dados)
process.env.NOSSO_PORTA_MODO_LOCAL = "4199"

const impressora = (id, nome, porta) => ({
  id, nome, token: `token-${id}`, tipoImpressora: "restaurante", tipoConexao: "rede",
  impressoraHost: "127.0.0.1", impressoraPorta: porta, impressoraUsbNome: "",
})
fs.writeFileSync(path.join(dados, "config.json"), JSON.stringify({
  nomeRestaurante: "Cantina Teste", enderecoRestaurante: "Rua Fictícia, 1", telefoneRestaurante: "",
  // BANCADA_USB=<impressora do Windows>: a Principal vai pelo caminho USB real
  // (fila do Windows), ex.: uma impressora virtual com porta de arquivo.
  // BANCADA_USB_ID = o que vem depois de "NossoAgenteImpressao-" no compartilhamento dela.
  impressoras: [
    process.env.BANCADA_USB
      ? { ...impressora("p1", "Principal", 9101), id: process.env.BANCADA_USB_ID, tipoConexao: "usb", impressoraUsbNome: process.env.BANCADA_USB }
      : impressora("p1", "Principal", 9101),
    impressora("b1", "Bar", 9102),
  ],
  tokenModoLocal: "token-teste", conectadoViaLogin: false,
}))

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const fotos = { [uuid(201)]: "bacon-burger.png", [uuid(202)]: "cheeseburger.png", [uuid(203)]: "fries.png", [uuid(204)]: "soda.png" }
const categorias = [{ id: uuid(101), nome: "Lanches" }, { id: uuid(102), nome: "Bebidas" }]
const itensCardapio = [
  { id: uuid(201), nome: "Bacon Burger", descricao: "Pão, carne 180g, bacon e cheddar", preco: 32, categoriaId: uuid(101), gruposOpcionaisIds: [uuid(301)] },
  { id: uuid(202), nome: "Cheeseburger", descricao: "Pão, carne e queijo", preco: 25, categoriaId: uuid(101), gruposOpcionaisIds: [] },
  { id: uuid(203), nome: "Fritas", descricao: "Porção média", preco: 18, categoriaId: uuid(101), gruposOpcionaisIds: [] },
  { id: uuid(204), nome: "Refrigerante", descricao: "Lata 350ml", preco: 7, categoriaId: uuid(102), gruposOpcionaisIds: [] },
  { id: uuid(205), nome: "Água sem foto", descricao: "500ml", preco: 4, categoriaId: uuid(102), gruposOpcionaisIds: [] },
]
const grupos = [{ id: uuid(301), nome: "Ponto da carne", tipo: "unica", obrigatorio: true, cobrarMaior: false, maxSelecoes: null,
  opcoes: [{ id: uuid(401), nome: "Mal passada", preco: 0 }, { id: uuid(402), nome: "Ao ponto", preco: 0 }, { id: uuid(403), nome: "Dobro de bacon", preco: 6 }] }]
const mesas = Array.from({ length: 12 }, (_, i) => ({ id: uuid(i + 1), nome: `Mesa ${i + 1}`, mesaPrincipalId: null }))

fs.writeFileSync(path.join(dados, "fila-local.json"), JSON.stringify({
  comandas: [], pedidos: [], cancelamentosExternos: [], statusExternos: [],
  // Bar só recebe Bebidas; a principal recebe o pedido inteiro.
  setoresImpressao: {
    "token-p1": { nome: "Principal", padrao: true, multiplos: true, categoriaIds: [] },
    "token-b1": { nome: "Bar", padrao: false, multiplos: true, categoriaIds: [uuid(102)] },
  },
  cardapio: {
    atualizadoEm: new Date().toISOString(), categorias, itensCardapio, gruposOpcionais: grupos, mesas,
    comandasAbertas: [], mesaAberta: true,
    configuracaoFechamento: { couvertAtivo: true, couvertValor: 5, brinquedotecaAtiva: false, brinquedotecaValor: 0, taxaServicoAtiva: true },
  },
}))

for (const arq of Object.values(fotos)) {
  const nome = createHash("sha1").update(`https://exemplo.test/${arq}`).digest("hex").slice(0, 24) + path.extname(arq)
  fs.copyFileSync(path.join(BORA, "public", "food", arq), path.join(dados, "fotos-cardapio", nome))
}
fs.writeFileSync(path.join(dados, "aparencia-local.json"), JSON.stringify({
  corPrimaria: "#7c3aed", corSecundaria: "#f4a208", logoUrl: null, categorias,
  itens: itensCardapio.map((i) => ({ id: i.id, imagemUrl: fotos[i.id] ? `https://exemplo.test/${fotos[i.id]}` : null, precoDe: null })),
  grupos: [{ id: uuid(301), minSelecoes: null, diasPorOpcao: {} }],
}))

app.whenReady().then(() => {
  require(path.join(AGENTE, "dist", "servidor-local.js")).iniciarServidorLocal()
  console.log("BANCADA OK 4199")
})
app.on("window-all-closed", () => {})
