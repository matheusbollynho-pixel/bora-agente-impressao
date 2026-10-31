import { createHash } from "crypto"
import type { RealtimeChannel } from "@supabase/supabase-js"
import { supabase } from "./supabase"
import { lerConfig } from "./config"
import { registrarLog } from "./logger"

// Tempo real: o banco manda um aviso vazio ("mudou") a cada mudança em
// pedidos/comandas/pagamentos (tempo-real-agente.sql), num canal por token
// ('ag-' + sha256 do token). Aqui só escutamos e chamamos `aoMudar` — quem
// busca os dados continua sendo o fluxo de sempre (polling de impressão e
// checarMudancasModoLocal), que segue rodando a cada 5s como rede de
// segurança caso o WebSocket morra calado.

const canais = new Map<string, RealtimeChannel>()

function topico(token: string): string {
  return "ag-" + createHash("sha256").update(token, "utf8").digest("hex")
}

function tokensAtuais(): string[] {
  const config = lerConfig()
  const tokens = config.impressoras.filter((i) => i.tipoImpressora !== "mototaxi" && i.token).map((i) => i.token)
  if (config.tokenModoLocal) tokens.push(config.tokenModoLocal)
  return [...new Set(tokens)]
}

// Chamada periodicamente (main.ts): acompanha impressora/token adicionado ou
// removido na config sem precisar reiniciar o agente.
export function sincronizarCanaisTempoReal(aoMudar: () => void): void {
  const desejados = new Set(tokensAtuais().map(topico))

  for (const [nome, canal] of canais) {
    if (desejados.has(nome)) continue
    supabase.removeChannel(canal).catch(() => {})
    canais.delete(nome)
  }

  for (const nome of desejados) {
    if (canais.has(nome)) continue
    const canal = supabase
      .channel(nome)
      .on("broadcast", { event: "mudou" }, aoMudar)
      .subscribe((status) => {
        if (status === "SUBSCRIBED") registrarLog("info", "conexao", "Tempo real conectado.")
        else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT")
          registrarLog("aviso", "conexao", `Tempo real caiu (${status}) — seguindo pela checagem de 5s.`)
      })
    canais.set(nome, canal)
  }
}
