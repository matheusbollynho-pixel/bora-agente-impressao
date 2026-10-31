import { shell } from "electron"
import { lerConfig } from "./config"
import { healthCheck } from "./health-check"
import { registrarLog } from "./logger"
import { PORTA_MODO_LOCAL } from "./servidor-local"

// Painel no navegador normal do PC (não numa janela do Electron: o captcha
// da Cloudflare no login recusa o Electron mesmo com user agent de Chrome).
// Com internet abre o nosso.food/painel; sem internet abre o Modo Local. E
// quando a internet cai (ou o PC liga sem internet) o agente abre sozinho
// a aba do Modo Local — uma aba https não consegue trocar sozinha pro
// endereço local (o navegador bloqueia), então quem troca é o agente.
const URL_PAINEL = "https://nosso.food/painel"

function urlLocal(): string | null {
  const token = lerConfig().tokenModoLocal
  if (!token) return null
  return `http://localhost:${PORTA_MODO_LOCAL}/?token=${encodeURIComponent(token)}`
}

function abrirModoLocal(): void {
  const url = urlLocal()
  if (url) shell.openExternal(url).catch(() => {})
}

export function abrirPainel(): void {
  if (healthCheck.estaOnline()) shell.openExternal(URL_PAINEL).catch(() => {})
  else abrirModoLocal()
}

// Chamado pelo healthCheck no main. Abre 1 aba por queda (não a cada
// checagem) e só se o Modo Local estiver configurado.
export function painelAoMudarConexao(online: boolean): void {
  if (online || !urlLocal()) return
  registrarLog("aviso", "sistema", "Internet caiu — abrindo o Modo Local no navegador.")
  abrirModoLocal()
}
