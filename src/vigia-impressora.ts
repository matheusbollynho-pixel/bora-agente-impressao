import { exec } from "child_process"
import { promisify } from "util"
import { lerConfig, type ConfigImpressora } from "./config"
import { nomeCompartilhamento } from "./impressoraUsb"
import { registrarLog } from "./logger"
import { supabase } from "./supabase"

const execAsync = promisify(exec)

// Impressora USB: o "copy /b" pro compartilhamento só prova que o Windows
// ACEITOU o trabalho na fila — não que o papel saiu. Impressora desligada,
// cabo solto ou USB travado ("Dispositivo USB desconhecido") deixam tudo
// empilhado na fila e o agente achava que tinha impresso (aconteceu de
// verdade: 24 pedidos presos por horas, todos registrados como impressos).
// Aqui o agente confere a fila depois de imprimir: trabalho parado há mais
// de LIMITE_PRESO_MS = impressora travada → alerta no PC, no app do garçom
// e no Kanban. Não reimprime nada: quando a impressora volta, o Windows
// solta o que estava na fila sozinho — reimprimir duplicaria.
const LIMITE_PRESO_MS = 25_000
const PRIMEIRA_CONFERENCIA_MS = 30_000
const INTERVALO_ENQUANTO_TRAVADA_MS = 15_000
const INTERVALO_VIGIA_MS = 30_000

interface EstadoTravada {
  nome: string
  presos: number
  desde: number
  desconectada: boolean
}

const travadas = new Map<string, EstadoTravada>()
const conferenciasAgendadas = new Map<string, NodeJS.Timeout>()
let aoMudar: ((alerta: string | null, novaTravada: boolean) => void) | null = null

export function vigiarImpressoras(callback: (alerta: string | null, novaTravada: boolean) => void): void {
  aoMudar = callback
  // Limpa alerta velho que tenha ficado gravado no painel (agente fechado
  // com a impressora parada) — a primeira conferência regrava se for o caso.
  for (const impressora of lerConfig().impressoras) avisarNuvem(impressora, null)
  // Já confere ao abrir o agente: pode ter coisa presa de antes (PC
  // reiniciou com a impressora desligada, por exemplo).
  for (const impressora of lerConfig().impressoras) {
    if (impressora.tipoConexao === "usb") agendarConferencia(impressora, 5_000)
  }
  // Também confere de tempos em tempos sem pedido nenhum: impressora
  // desligada/cabo solto aparece ANTES do próximo pedido travar na fila.
  setInterval(() => {
    for (const impressora of lerConfig().impressoras) {
      if (impressora.tipoConexao === "usb" && !conferenciasAgendadas.has(impressora.id)) conferir(impressora).catch(() => {})
    }
  }, INTERVALO_VIGIA_MS)
}

// Chamado depois de cada envio pra impressora USB.
export function conferirDepoisDeImprimir(impressora: ConfigImpressora): void {
  if (impressora.tipoConexao !== "usb") return
  agendarConferencia(impressora, PRIMEIRA_CONFERENCIA_MS)
}

function textoAlerta(t: EstadoTravada): string {
  {
    {
      const minutos = Math.max(1, Math.round((Date.now() - t.desde) / 60_000))
      const fila = t.presos > 0 ? ` ${t.presos} pedido(s) esperando na fila há ${minutos} min — saem sozinhos quando ela voltar.` : ""
      return t.desconectada
        ? `🖨 A impressora "${t.nome}" está DESLIGADA ou com o cabo USB solto.${fila}`
        : `🖨 A impressora "${t.nome}" não está imprimindo.${fila} Confira papel, tampa e cabo.`
    }
  }
}

export function alertaImpressoras(): string | null {
  if (travadas.size === 0) return null
  return [...travadas.values()].map(textoAlerta).join(" ")
}

// Painel online também mostra (faixa vermelha) — o dono nem sempre está
// olhando o PC. null = voltou ao normal. Best-effort: sem internet não
// chega, e a próxima mudança de estado corrige.
function avisarNuvem(impressora: ConfigImpressora, alerta: string | null): void {
  if (!impressora.token) return
  supabase.rpc("registrar_alerta_impressora", { p_token: impressora.token, p_alerta: alerta }).then(undefined, () => {})
}

function agendarConferencia(impressora: ConfigImpressora, atrasoMs: number): void {
  const anterior = conferenciasAgendadas.get(impressora.id)
  if (anterior) clearTimeout(anterior)
  conferenciasAgendadas.set(
    impressora.id,
    setTimeout(() => {
      conferenciasAgendadas.delete(impressora.id)
      conferir(impressora).catch(() => {})
    }, atrasoMs),
  )
}

// Olha a fila da impressora que está com o compartilhamento do agente —
// não a do nome configurado: já vimos o compartilhamento parar em outra
// impressora do Windows e os pedidos irem pra uma fila sem impressora.
// "conectada": porta USBxxx da fila tem um dispositivo USBPRINT presente
// (o id do dispositivo termina com o nome da porta). Desligada/cabo solto =
// dispositivo ausente. Porta que não é USB (arquivo, rede) → não dá pra
// saber, não acusa nada.
async function filaDoCompartilhamento(
  impressora: ConfigImpressora,
): Promise<{ presos: number; maisAntigo: number | null; conectada: boolean | null } | null> {
  const share = nomeCompartilhamento(impressora.id).replace(/'/g, "''")
  const script =
    `$p = Get-Printer | Where-Object { $_.Shared -and $_.ShareName -eq '${share}' } | Select-Object -First 1; ` +
    `if (-not $p) { 'SEM-IMPRESSORA' ; exit } ` +
    `$con = ''; if ($p.PortName -like 'USB*') { $con = [string][bool](Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -like ('USBPRINT*&' + $p.PortName) }) } ` +
    `$j = @(Get-PrintJob -PrinterName $p.Name -ErrorAction SilentlyContinue); ` +
    `if ($j.Count -eq 0) { '0||' + $con } else { '' + $j.Count + '|' + ($j | Sort-Object SubmittedTime | Select-Object -First 1).SubmittedTime.ToUniversalTime().ToString('o') + '|' + $con }`
  const codificado = Buffer.from(script, "utf16le").toString("base64")
  const { stdout } = await execAsync(`powershell -NoProfile -NonInteractive -EncodedCommand ${codificado}`, { timeout: 15_000 })
  // Só confia numa resposta bem formada ("N|data|True/False/"): saída vazia
  // ou estranha (PowerShell carregando módulo, spooler ocupado) já fez o
  // alerta piscar "voltou" com a impressora desligada.
  const linha = stdout.trim().split(/\r?\n/).pop() ?? ""
  if (!/^\d+\|[^|]*\|(True|False)?$/.test(linha)) return null
  const [contagem, data, conectada] = linha.split("|")
  return {
    presos: Number(contagem) || 0,
    maisAntigo: data ? Date.parse(data) : null,
    conectada: conectada === "True" ? true : conectada === "False" ? false : null,
  }
}

const conferindo = new Set<string>()

async function conferir(impressora: ConfigImpressora): Promise<void> {
  // Uma conferência por vez por impressora (a periódica e a de depois de
  // imprimir podiam rodar juntas).
  if (conferindo.has(impressora.id)) return
  conferindo.add(impressora.id)
  try {
    await conferirAgora(impressora)
  } finally {
    conferindo.delete(impressora.id)
  }
}

async function conferirAgora(impressora: ConfigImpressora): Promise<void> {
  const resposta = await filaDoCompartilhamento(impressora).catch(() => null)
  if (!resposta) return // não deu pra saber — não muda nada
  const { presos, maisAntigo, conectada } = resposta
  const desconectada = conectada === false
  const presa = desconectada || (presos > 0 && maisAntigo !== null && Date.now() - maisAntigo > LIMITE_PRESO_MS)
  const estavaTravada = travadas.has(impressora.id)

  if (presa) {
    const nome = impressora.nome || impressora.impressoraUsbNome || "Impressora"
    travadas.set(impressora.id, {
      nome,
      presos,
      desconectada,
      desde: travadas.get(impressora.id)?.desde ?? maisAntigo ?? Date.now(),
    })
    if (!estavaTravada) {
      registrarLog(
        "erro",
        "impressao",
        desconectada
          ? `Impressora "${nome}" desligada ou com o cabo USB solto (${presos} trabalho(s) na fila).`
          : `Impressora "${nome}" não está imprimindo: ${presos} trabalho(s) parado(s) na fila do Windows.`,
      )
    }
    aoMudar?.(alertaImpressoras(), !estavaTravada)
    if (!estavaTravada) avisarNuvem(impressora, textoAlerta(travadas.get(impressora.id) as EstadoTravada))
    agendarConferencia(impressora, INTERVALO_ENQUANTO_TRAVADA_MS)
    return
  }

  if (presos > 0) {
    // Ainda imprimindo (fila andando) — confere de novo daqui a pouco.
    agendarConferencia(impressora, INTERVALO_ENQUANTO_TRAVADA_MS)
    return
  }

  // Chegando aqui: resposta bem formada, fila vazia e impressora não
  // ausente (desconectada já caiu no "presa" acima).
  if (estavaTravada) {
    travadas.delete(impressora.id)
    registrarLog("info", "impressao", `Impressora "${impressora.nome || impressora.impressoraUsbNome}" voltou a imprimir — fila do Windows zerada.`)
    aoMudar?.(alertaImpressoras(), false)
    avisarNuvem(impressora, null)
  }
}
