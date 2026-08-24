import { shell } from "electron"
import { randomBytes } from "crypto"
import { supabase } from "./supabase"

// Site de verdade, aberto no navegador PADRÃO do Windows — não numa janela
// Electron embutida. Isso mudou de propósito: o Cloudflare (verificação
// anti-robô do captcha da tela de login) é feito pra desconfiar de login
// carregado dentro de um app, e recusava a verificação toda vez ("Falha na
// verificação"), travando antes até de digitar a senha. Num navegador de
// verdade isso não acontece.
const URL_LOGIN = "https://nosso.food/login"

// Sem navegador embutido, o agente não tem mais acesso direto à página já
// logada pra rodar fetch() nela — então usa o mesmo padrão de "código de
// pareamento" que GitHub CLI/Docker usam: gera um código aleatório, manda
// pro navegador via URL, e fica perguntando ao servidor de poucos em
// poucos segundos se aquele código já foi confirmado (reivindicar_pareamento_agente,
// chamado pela tela de login já autenticada — ver pareamento-agente-login.sql).
const INTERVALO_POLL_MS = 2000
const TIMEOUT_MS = 5 * 60 * 1000 // 5 minutos — tempo generoso pro dono digitar senha/captcha/2FA sem pressa

export interface DadosTokensAgente {
  restaurante: { nome: string; endereco: string | null; telefone: string | null }
  impressoras: { id: string; nome: string; token: string }[]
  dispositivoLocal: { id: string; nome: string; token: string } | null
}

export type ResultadoLoginAgente = { ok: true; dados: DadosTokensAgente } | { ok: false; erro: string }

export function abrirLoginEBuscarTokens(): Promise<ResultadoLoginAgente> {
  return new Promise((resolve) => {
    const codigo = randomBytes(16).toString("hex")
    shell.openExternal(`${URL_LOGIN}?agente=${codigo}`)

    let resolvido = false
    const iniciadoEm = Date.now()

    function finalizar(resultado: ResultadoLoginAgente): void {
      if (resolvido) return
      resolvido = true
      clearInterval(intervalo)
      resolve(resultado)
    }

    const intervalo = setInterval(async () => {
      if (resolvido) return

      if (Date.now() - iniciadoEm > TIMEOUT_MS) {
        finalizar({ ok: false, erro: "Tempo esgotado esperando o login no navegador — tenta de novo." })
        return
      }

      try {
        const { data, error } = await supabase.rpc("buscar_pareamento_agente", { p_codigo: codigo })
        if (error || !data) return // ainda não logou, ou erro transitório de rede — só continua tentando
        finalizar({ ok: true, dados: data as DadosTokensAgente })
      } catch {
        // Falha de rede pontual não deve desistir sozinho — só o timeout acima cancela de vez.
      }
    }, INTERVALO_POLL_MS)
  })
}
