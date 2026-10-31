import { contextBridge, ipcRenderer } from "electron"
import type { ConfigAgente } from "./config"
import type { DadosRestauranteImpressao } from "./escpos"
import type { EntradaLog } from "./logger"
import type { DispositivoConectado } from "./servidor-local"

export interface StatusInfo {
  status: string
  detalhe?: string
}

export type StatusPorImpressora = Record<string, StatusInfo>

contextBridge.exposeInMainWorld("agenteNosso", {
  lerConfig: (): Promise<ConfigAgente> => ipcRenderer.invoke("ler-config"),
  salvarConfig: (config: ConfigAgente): Promise<{ ok: boolean; avisoCompartilhamento?: string }> =>
    ipcRenderer.invoke("salvar-config", config),
  imprimirTeste: (config: ConfigAgente, impressoraId: string): Promise<{ ok: boolean; erro?: string }> =>
    ipcRenderer.invoke("imprimir-teste", config, impressoraId),
  statusAtual: (): Promise<StatusInfo> => ipcRenderer.invoke("status-atual"),
  statusPorImpressora: (): Promise<StatusPorImpressora> => ipcRenderer.invoke("status-por-impressora"),
  detectarImpressoras: (): Promise<string[]> => ipcRenderer.invoke("detectar-impressoras"),
  listarImpressorasWindows: (): Promise<string[]> => ipcRenderer.invoke("listar-impressoras-windows"),
  buscarDadosRestaurante: (token: string): Promise<DadosRestauranteImpressao | null> =>
    ipcRenderer.invoke("buscar-dados-restaurante", token),
  buscarDadosPontoMototaxi: (token: string): Promise<{ nome: string; cidade: string } | null> =>
    ipcRenderer.invoke("buscar-dados-ponto-mototaxi", token),
  detectarTipoImpressora: (token: string): Promise<"restaurante" | "mototaxi" | "nao-encontrado" | "erro"> =>
    ipcRenderer.invoke("detectar-tipo-impressora", token),
  sincronizarComPainel: (): Promise<{ config: ConfigAgente; removidas: string[]; adicionadas: string[] }> =>
    ipcRenderer.invoke("sincronizar-com-painel"),
  aoAtualizarStatus: (callback: (status: StatusPorImpressora) => void) => {
    ipcRenderer.on("status", (_evento, status: StatusPorImpressora) => callback(status))
  },
  obterStatusConexao: (): Promise<{ online: boolean }> => ipcRenderer.invoke("obter-status-conexao"),
  logsRecentes: (): Promise<EntradaLog[]> => ipcRenderer.invoke("logs-recentes"),
  aoMudarConexao: (callback: (info: { online: boolean }) => void) => {
    ipcRenderer.on("status-conexao", (_evento, info: { online: boolean }) => callback(info))
  },
  enderecosModoLocal: (): Promise<string[]> => ipcRenderer.invoke("enderecos-modo-local"),
  qrModoLocal: (): Promise<{ dataUrl: string; url: string; urlDireto: string } | null> => ipcRenderer.invoke("qr-modo-local"),
  qrKanbanLocal: (): Promise<{ dataUrl: string; url: string } | null> => ipcRenderer.invoke("qr-kanban-local"),
  abrirKanbanLocal: (): Promise<{ ok: boolean; erro?: string }> => ipcRenderer.invoke("abrir-kanban-local"),
  abrirModoLocal: (): Promise<{ ok: boolean; erro?: string }> => ipcRenderer.invoke("abrir-modo-local"),
  statusLojaLocal: (): Promise<{ mesaAberta: boolean; pendente: boolean; erro: string | null }> =>
    ipcRenderer.invoke("status-loja-local"),
  alternarMesasLocal: (mesaAberta: boolean): Promise<{ mesaAberta: boolean; pendente: boolean; erro: string | null }> =>
    ipcRenderer.invoke("alternar-mesas-local", mesaAberta),
  loginAgente: (): Promise<
    { ok: true; impressorasAdicionadas: number } | { ok: false; erro: string }
  > => ipcRenderer.invoke("login-agente"),
  dispositivosLocaisConectados: (): Promise<DispositivoConectado[]> =>
    ipcRenderer.invoke("dispositivos-locais-conectados"),
})
