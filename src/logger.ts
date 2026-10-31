import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "fs"
import { join } from "path"
import { app } from "electron"

export type NivelLog = "info" | "aviso" | "erro"
// "modolocal" separado de "sincronizacao" de propósito: um é a AÇÃO em si
// (garçom abriu comanda, lançou pedido, cancelou) — trilha de auditoria de
// verdade, útil mesmo sem nenhum problema ter acontecido; o outro é só o
// processo técnico de levar aquilo pra nuvem (sucesso ou falha). Sem essa
// separação, filtrar "só quero ver o que deu errado sincronizando" ficaria
// misturado com "quero ver tudo que rolou hoje".
export type CategoriaLog = "conexao" | "impressao" | "sistema" | "sincronizacao" | "modolocal"

export interface EntradaLog {
  timestamp: string
  nivel: NivelLog
  categoria: CategoriaLog
  mensagem: string
}

const PREFIXO_ARQUIVO = "agente-"
const DIAS_RETENCAO = 14

function pastaLogs(): string {
  const pasta = join(app.getPath("userData"), "logs")
  try {
    mkdirSync(pasta, { recursive: true })
  } catch {
    // Já existe — segue o baile.
  }
  return pasta
}

function nomeArquivo(data: Date): string {
  return `${PREFIXO_ARQUIVO}${data.toISOString().slice(0, 10)}.log`
}

// Local é a fonte de verdade — funciona com ou sem internet, então é
// SEMPRE gravado antes de qualquer outra coisa. Não existe caminho de
// "enviar pra nuvem" aqui: o objetivo é só o dono conseguir abrir o app (ou
// o arquivo direto) e ver o que aconteceu, mesmo se a internet caiu há
// horas — não depender da nuvem pra registrar que a nuvem caiu.
export function registrarLog(nivel: NivelLog, categoria: CategoriaLog, mensagem: string): void {
  const entrada: EntradaLog = { timestamp: new Date().toISOString(), nivel, categoria, mensagem }
  try {
    appendFileSync(join(pastaLogs(), nomeArquivo(new Date())), JSON.stringify(entrada) + "\n", "utf-8")
  } catch (erro) {
    console.error("[Logger] Falha ao gravar log local:", erro)
  }
  const prefixo = `[${categoria}]`
  if (nivel === "erro") console.error(prefixo, mensagem)
  else console.log(prefixo, mensagem)
}

// Roda 1x na inicialização do app — apaga arquivos de log com mais de
// DIAS_RETENCAO dias pra não crescer pra sempre no disco do restaurante.
export function limparLogsAntigos(): void {
  const pasta = pastaLogs()
  const limite = Date.now() - DIAS_RETENCAO * 24 * 60 * 60 * 1000
  let arquivos: string[]
  try {
    arquivos = readdirSync(pasta)
  } catch {
    return
  }
  for (const arquivo of arquivos) {
    if (!arquivo.startsWith(PREFIXO_ARQUIVO)) continue
    const caminho = join(pasta, arquivo)
    try {
      if (statSync(caminho).mtimeMs < limite) unlinkSync(caminho)
    } catch {
      // Não trava a inicialização por causa de limpeza de log.
    }
  }
}

// Lê as entradas mais recentes (hoje + ontem, se precisar) pra mostrar na
// janela de configuração — o dono do restaurante não vai abrir o arquivo
// .log manualmente, então a própria UI precisa conseguir mostrar isso.
// Achado revisando: 50 já era pouco ANTES de existir trilha de atividade
// normal (abrir comanda, lançar pedido) — um dia comum de restaurante
// empurraria evento de conexão/erro pra fora da janela visível rapidinho.
// 200 ainda é leve pra ler/parsear (arquivo é texto simples, 1 linha por
// evento).
export function lerLogsRecentes(limite = 200): EntradaLog[] {
  const pasta = pastaLogs()
  const hoje = new Date()
  const ontem = new Date(hoje.getTime() - 24 * 60 * 60 * 1000)
  const entradas: EntradaLog[] = []

  for (const data of [ontem, hoje]) {
    try {
      const conteudo = readFileSync(join(pasta, nomeArquivo(data)), "utf-8")
      for (const linha of conteudo.split("\n")) {
        if (!linha.trim()) continue
        try {
          entradas.push(JSON.parse(linha) as EntradaLog)
        } catch {
          // Linha corrompida (ex: gravação cortada por queda de energia) — pula.
        }
      }
    } catch {
      // Arquivo daquele dia não existe — normal, nem todo dia tem log.
    }
  }

  return entradas.slice(-limite).reverse()
}
