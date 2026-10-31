// Impressora térmica de rede falsa: escuta como uma de verdade (raw/JetDirect) e
// grava cada papel recebido, em bytes e em texto legível.
// Uso: node impressora-falsa.js <pasta> <nome:porta> [nome:porta...]
const net = require("net")
const fs = require("fs")
const path = require("path")

const pasta = process.argv[2]
if (pasta !== "--ler") fs.mkdirSync(pasta, { recursive: true })

// Tira os comandos ESC/POS e deixa o que sairia no papel. CP860 cobre os acentos.
function paraTexto(b) {
  const cp860 = { 0x80: "Ç", 0x81: "ü", 0x82: "é", 0x83: "â", 0x84: "ã", 0x85: "à", 0x86: "Á", 0x87: "ç", 0x88: "ê", 0x89: "Ê", 0x8a: "è", 0x8c: "Ô", 0x8d: "ì", 0x8e: "Ã", 0x8f: "Â", 0x90: "É", 0x91: "À", 0x92: "È", 0x93: "ô", 0x94: "õ", 0x95: "ò", 0x96: "Ú", 0x97: "ù", 0x98: "Ì", 0x99: "Õ", 0x9a: "Ü", 0x9f: "Ó", 0xa0: "á", 0xa1: "í", 0xa2: "ó", 0xa3: "ú", 0xa4: "ñ", 0xa5: "Ñ", 0xa6: "ª", 0xa7: "º" }
  let saida = ""
  for (let i = 0; i < b.length; i++) {
    const c = b[i]
    if (c === 0x1b) {
      const op = b[i + 1]
      if (op === 0x40) i += 1
      else if (op === 0x64 || op === 0x61 || op === 0x45 || op === 0x21 || op === 0x74 || op === 0x2d || op === 0x47 || op === 0x4d) i += 2
      else i += 1
    } else if (c === 0x1d) {
      const op = b[i + 1]
      if (op === 0x56) i += b[i + 2] === 0x41 || b[i + 2] === 0x42 || b[i + 2] === 65 || b[i + 2] === 66 ? 3 : 2
      else if (op === 0x21) i += 2
      else i += 1
    } else if (c === 0x0a) saida += "\n"
    else if (c >= 0x20 && c < 0x7f) saida += String.fromCharCode(c)
    else if (cp860[c]) saida += cp860[c]
  }
  return saida
}

// node impressora-falsa.js --ler <arquivo>: traduz um papel já gravado em bytes.
if (process.argv[2] === "--ler") {
  console.log(paraTexto(fs.readFileSync(process.argv[3])))
  process.exit(0)
}

for (const arg of process.argv.slice(3)) {
  const [nome, porta] = arg.split(":")
  let contagem = 0
  net
    .createServer((socket) => {
      const pedacos = []
      socket.on("data", (d) => pedacos.push(d))
      socket.on("error", () => {})
      socket.on("close", () => {
        const dados = Buffer.concat(pedacos)
        if (dados.length === 0) return
        contagem++
        const base = path.join(pasta, `${nome}-${String(contagem).padStart(2, "0")}`)
        fs.writeFileSync(base + ".bin", dados)
        fs.writeFileSync(base + ".txt", paraTexto(dados), "utf-8")
        console.log(`${nome}: papel ${contagem} (${dados.length} bytes)`)
      })
    })
    .listen(Number(porta), "127.0.0.1", () => console.log(`${nome} ouvindo em ${porta}`))
}
