import { app } from "electron"
import { existsSync, readFileSync, writeFileSync } from "fs"
import { join } from "path"

export type TipoConexaoImpressora = "rede" | "usb"

// "restaurante" (padrão) = token de setores_impressao, imprime comanda de
// pedido normal. "mototaxi" = token de pontos_mototaxi — mesma impressora
// física, mas consulta a fila do ponto (pedidos_prontos_mototaxi) e
// imprime o tíquete de entrega com QR code em vez da comanda normal.
export type TipoImpressora = "restaurante" | "mototaxi"

export interface ConfigImpressora {
  id: string
  nome: string
  token: string
  tipoImpressora: TipoImpressora
  tipoConexao: TipoConexaoImpressora
  impressoraHost: string
  impressoraPorta: number
  impressoraUsbNome: string
}

export interface ConfigAgente {
  nomeRestaurante: string
  enderecoRestaurante: string
  telefoneRestaurante: string
  impressoras: ConfigImpressora[]
  // Token do Modo Local (Configurações → Modo Local no painel web) — vazio
  // quando o dono não configurou. Diferente do token de impressora: esse dá
  // pro garçom abrir comanda/lançar pedido offline, não só imprimir.
  tokenModoLocal: string
  // true só depois de um login bem-sucedido (login-agente.ts) — usado pra
  // tela mostrar "conectado via login" em vez de "configurado manualmente"
  // quando quem tá vendo a tela não lembra como configurou da última vez.
  conectadoViaLogin: boolean
  // Último IP da rede local em que o Modo Local ficou no ar — pra avisar o
  // dono quando mudar (os celulares dos garçons guardam o endereço antigo).
  ultimoIpModoLocal?: string
}

const IMPRESSORA_PADRAO: Omit<ConfigImpressora, "id" | "nome" | "token"> = {
  tipoImpressora: "restaurante",
  tipoConexao: "rede",
  impressoraHost: "127.0.0.1",
  impressoraPorta: 9100,
  impressoraUsbNome: "",
}

const CONFIG_PADRAO: ConfigAgente = {
  nomeRestaurante: "",
  enderecoRestaurante: "",
  telefoneRestaurante: "",
  impressoras: [],
  tokenModoLocal: "",
  conectadoViaLogin: false,
}

function caminhoConfig(): string {
  return join(app.getPath("userData"), "config.json")
}

function gerarId(): string {
  return Math.random().toString(36).slice(2, 10)
}

// Formato antigo (versão de 1 impressora só) tinha token/tipoConexao/etc no
// nível raiz do objeto, sem "impressoras". O merge-de-default normal só
// cobre CAMPO novo — uma mudança de FORMATO como essa precisa de migração
// explícita, senão o token/config de quem já tinha o app instalado se perde.
function migrarFormatoAntigoSeNecessario(dados: Record<string, unknown>): ConfigAgente {
  if (Array.isArray(dados.impressoras)) {
    return { ...CONFIG_PADRAO, ...dados } as ConfigAgente
  }
  if (typeof dados.token === "string" && dados.token) {
    return {
      nomeRestaurante: typeof dados.nomeRestaurante === "string" ? dados.nomeRestaurante : "",
      enderecoRestaurante: typeof dados.enderecoRestaurante === "string" ? dados.enderecoRestaurante : "",
      telefoneRestaurante: typeof dados.telefoneRestaurante === "string" ? dados.telefoneRestaurante : "",
      tokenModoLocal: "",
      conectadoViaLogin: false,
      impressoras: [
        {
          id: gerarId(),
          nome: "Impressora",
          token: dados.token,
          tipoImpressora: "restaurante",
          tipoConexao: dados.tipoConexao === "usb" ? "usb" : "rede",
          impressoraHost: typeof dados.impressoraHost === "string" ? dados.impressoraHost : IMPRESSORA_PADRAO.impressoraHost,
          impressoraPorta: typeof dados.impressoraPorta === "number" ? dados.impressoraPorta : IMPRESSORA_PADRAO.impressoraPorta,
          impressoraUsbNome: typeof dados.impressoraUsbNome === "string" ? dados.impressoraUsbNome : "",
        },
      ],
    }
  }
  return { ...CONFIG_PADRAO }
}

export function lerConfig(): ConfigAgente {
  const caminho = caminhoConfig()
  if (!existsSync(caminho)) return { ...CONFIG_PADRAO }
  try {
    const dados = JSON.parse(readFileSync(caminho, "utf-8"))
    const config = migrarFormatoAntigoSeNecessario(dados)
    // Persiste a migração na hora — só precisa rodar uma vez.
    if (!Array.isArray(dados.impressoras) && config.impressoras.length > 0) {
      salvarConfig(config)
    }
    return config
  } catch {
    return { ...CONFIG_PADRAO }
  }
}

export function salvarConfig(config: ConfigAgente): void {
  writeFileSync(caminhoConfig(), JSON.stringify(config, null, 2), "utf-8")
}

export function novaImpressoraVazia(): ConfigImpressora {
  return { id: gerarId(), nome: "", token: "", ...IMPRESSORA_PADRAO }
}

export function impressoraCompleta(impressora: ConfigImpressora): boolean {
  if (!impressora.token) return false
  if (impressora.tipoConexao === "usb") return Boolean(impressora.impressoraUsbNome)
  return Boolean(impressora.impressoraHost && impressora.impressoraPorta)
}

export function configCompleta(config: ConfigAgente): boolean {
  return config.impressoras.length > 0 && config.impressoras.some(impressoraCompleta)
}
