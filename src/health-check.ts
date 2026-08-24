import { SUPABASE_URL } from "./supabase"

const INTERVALO_MS = 15000
const TIMEOUT_MS = 6000

class HealthCheck {
  private online = true
  private intervaloId: NodeJS.Timeout | null = null
  private aoMudar?: (online: boolean) => void

  iniciar(aoMudar: (online: boolean) => void): void {
    this.aoMudar = aoMudar
    this.verificar()
    this.intervaloId = setInterval(() => this.verificar(), INTERVALO_MS)
  }

  parar(): void {
    if (this.intervaloId) clearInterval(this.intervaloId)
    this.intervaloId = null
  }

  estaOnline(): boolean {
    return this.online
  }

  private async verificar(): Promise<void> {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS)
    let estaOnlineAgora: boolean
    try {
      // Qualquer resposta HTTP — mesmo um 404/401 — já prova que a rede
      // alcança o Supabase. Só uma falha do fetch em si (sem DNS, sem
      // rota, timeout) indica que a internet caiu de verdade. Checar
      // `response.ok` aqui seria errado: um 401 de auth não significa que
      // a internet caiu, só que faltou credencial.
      await fetch(SUPABASE_URL, { method: "HEAD", signal: controller.signal })
      estaOnlineAgora = true
    } catch {
      estaOnlineAgora = false
    } finally {
      clearTimeout(timeoutId)
    }

    if (estaOnlineAgora !== this.online) {
      this.online = estaOnlineAgora
      this.aoMudar?.(estaOnlineAgora)
    }
  }
}

// Singleton — só faz sentido existir 1 checagem de conectividade rodando
// no processo principal.
export const healthCheck = new HealthCheck()
