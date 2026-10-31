import { app, BrowserWindow, Menu, Notification, Tray, ipcMain, nativeImage, shell } from "electron"
import { autoUpdater } from "electron-updater"
import { join } from "path"
import { appendFileSync } from "fs"
import { lerConfig, salvarConfig, configCompleta, novaImpressoraVazia, type ConfigAgente } from "./config"
import { abrirLoginEBuscarTokens } from "./login-agente"
import {
  iniciarPolling,
  acordarPolling,
  imprimirTeste,
  buscarDadosRestaurante,
  buscarDadosPontoMototaxi,
  detectarTipoImpressora,
  listarImpressorasDoRestaurante,
  type StatusAgente,
  type StatusPorImpressora,
} from "./polling"
import { detectarImpressorasNaRede } from "./deteccao"
import { sincronizarCanaisTempoReal } from "./tempo-real"
import { listarImpressorasWindows, garantirCompartilhada } from "./impressoraUsb"
import { healthCheck } from "./health-check"
import { registrarLog, limparLogsAntigos, lerLogsRecentes } from "./logger"
import QRCode from "qrcode"
import { iniciarServidorLocal, enderecosLan, listarDispositivosConectados, PORTA_MODO_LOCAL } from "./servidor-local"
import { sincronizarModoLocal, atualizarCacheModoLocal, checarMudancasModoLocal, informarEnderecoLocal, temPendenciasModoLocal } from "./sync-modo-local"
import { mesaAbertaAtual, definirMesaAbertaLocal } from "./fila-local"
import { abrirPainel, painelAoMudarConexao } from "./painel"
import { vigiarImpressoras } from "./vigia-impressora"

// Diagnóstico temporário do auto-update: checkForUpdatesAndNotify() só
// mostra algo pro usuário quando a atualização já foi baixada com sucesso —
// qualquer erro no meio do caminho (rede, feed, verificação) fica invisível
// sem isso. Grava num arquivo de log e também loga no console (visível se
// o .exe for aberto a partir de um terminal).
function logAtualizacao(mensagem: string): void {
  const linha = `[${new Date().toISOString()}] ${mensagem}`
  console.log(linha)
  try {
    appendFileSync(join(app.getPath("userData"), "update.log"), linha + "\n")
  } catch {
    // Se nem isso funcionar, não há mais nada a fazer aqui.
  }
}

// A cada quantas horas verifica se saiu versão nova — o agente fica
// residente na bandeja o dia inteiro sem reiniciar, então checar só na
// abertura não seria suficiente.
const INTERVALO_CHECAGEM_ATUALIZACAO_MS = 4 * 60 * 60 * 1000

// Preço/cardápio em si toleraria um intervalo bem mais largo (o servidor
// sempre recalcula na sincronização de qualquer forma) — mas comandas
// abertas e pedidosExistentes (itens já em andamento) também vêm desse
// mesmo cache, e É esse pedaço que precisa estar fresco: achado real
// testando — com 5 minutos, um pedido lançado online pouco antes da queda
// nunca chegava a ser espelhado localmente, "sumindo" da visão offline.
// 5s é o mesmo ritmo que o resto do sistema já usa sem problema (Kanban
// local, tela do garçom, poll de segurança do painel online). A cada 5s
// só roda a checagem leve (ver checarMudancasModoLocal), não o download
// completo.
const INTERVALO_ATUALIZACAO_CACHE_MODO_LOCAL_MS = 5 * 1000

// Vigia global: sem isso, uma exceção não tratada em QUALQUER parte do app
// (não só o servidor local) derruba o processo Electron inteiro por padrão
// no Node — e esse processo é quem também faz a impressão normal, então uma
// falha em código periférico (ex: geração de QR, log de atualização) não
// pode tirar o restaurante inteiro do ar no meio do serviço. Só loga e
// mantém o processo de pé; não tenta "consertar" o estado automaticamente
// além disso — é rede de segurança, não recuperação de todo tipo de erro.
process.on("uncaughtException", (erro) => {
  registrarLog(
    "erro",
    "sistema",
    `Exceção não tratada no processo principal — agente segue rodando. ${erro instanceof Error ? erro.stack ?? erro.message : erro}`,
  )
})
process.on("unhandledRejection", (motivo) => {
  registrarLog(
    "erro",
    "sistema",
    `Promise rejeitada sem tratamento — agente segue rodando. ${motivo instanceof Error ? motivo.stack ?? motivo.message : motivo}`,
  )
})

let janela: BrowserWindow | null = null
let tray: Tray | null = null
let statusPorImpressora: StatusPorImpressora = {}
let atualizacaoBaixada = false
let alertaImpressoraAtual: string | null = null
let online = true

const rotuloStatus: Record<StatusAgente, string> = {
  ocioso: "Conectado — aguardando pedidos",
  imprimindo: "Imprimindo...",
  erro: "Erro",
  "sem-config": "Sem configuração — clique em Configurações",
}

// Agrega o status de todas as impressoras configuradas num só, pro
// tooltip da bandeja — prioridade: erro > imprimindo > sem-config > ocioso
// (o pior estado sempre "vence" pra chamar atenção do dono).
function agregarStatus(status: StatusPorImpressora): { status: StatusAgente; detalhe: string } {
  const valores = Object.values(status)
  if (valores.length === 0) return { status: "sem-config", detalhe: "" }
  const porPrioridade: StatusAgente[] = ["erro", "imprimindo", "sem-config", "ocioso"]
  for (const prioridade of porPrioridade) {
    const achado = valores.find((v) => v.status === prioridade)
    if (achado) return { status: prioridade, detalhe: achado.detalhe ?? "" }
  }
  return { status: "ocioso", detalhe: "" }
}

function caminhoIcone(): string {
  return join(__dirname, "..", "assets", "icon.ico")
}

function criarJanela(): void {
  if (janela) {
    janela.show()
    janela.focus()
    return
  }
  janela = new BrowserWindow({
    width: 460,
    height: 720,
    resizable: false,
    title: "Nosso — Agente de Impressão",
    icon: caminhoIcone(),
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  janela.setMenuBarVisibility(false)
  janela.loadFile(join(__dirname, "..", "renderer", "index.html"))
  janela.on("close", (evento) => {
    evento.preventDefault()
    janela?.hide()
  })
  janela.on("closed", () => {
    janela = null
  })
}

// O roteador pode dar outro IP pro PC depois de reiniciar (DHCP) — e os
// celulares dos garçons continuam abrindo o endereço antigo, que não
// responde mais. Não dá pra consertar do lado do celular; o que dá é avisar
// o dono na hora, com o endereço novo, em vez de ele descobrir quando o
// garçom reclamar. A solução definitiva é reservar o IP no roteador.
let enderecoInformadoEm = 0
let enderecoInformado: string | null = null

function vigiarEnderecoModoLocal(): void {
  const ip = enderecosLan()[0]
  if (!ip) return
  // Nuvem sempre sabendo o IP atual (link inteligente do garçom): manda
  // quando muda e reforça a cada 10 min (se falhou por falta de internet,
  // vai na próxima).
  if ((enderecoInformado !== ip || Date.now() - enderecoInformadoEm > 10 * 60_000) && healthCheck.estaOnline()) {
    informarEnderecoLocal(ip)
      .then((ok) => {
        if (ok) {
          enderecoInformado = ip
          enderecoInformadoEm = Date.now()
        }
      })
      .catch(() => {})
  }
  const config = lerConfig()
  if (config.ultimoIpModoLocal === ip) return
  const anterior = config.ultimoIpModoLocal
  config.ultimoIpModoLocal = ip
  salvarConfig(config)
  if (!anterior || !config.tokenModoLocal) return

  const url = `http://${ip}:${PORTA_MODO_LOCAL}`
  registrarLog(
    "aviso",
    "sistema",
    `Endereço do Modo Local mudou: era http://${anterior}:${PORTA_MODO_LOCAL}, agora ${url}. Os garçons precisam escanear o QR novo.`,
  )
  const aviso = new Notification({
    title: "Nosso — o endereço do Modo Local mudou",
    body: `Agora é ${url}. Os celulares dos garçons precisam escanear o QR novo (aba Modo Local).`,
    icon: caminhoIcone(),
  })
  aviso.on("click", () => criarJanela())
  aviso.show()
  criarJanela()
}

let janelaAlertaImpressora: BrowserWindow | null = null

function mostrarJanelaAlertaImpressora(alerta: string): void {
  shell.beep()
  janelaAlertaImpressora?.close()
  const escapar = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string)
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;font-family:Segoe UI,sans-serif;background:#4a1418;color:#ffd7d9;display:flex;flex-direction:column;justify-content:center;height:100vh;padding:18px;box-sizing:border-box;border:2px solid #e2555c">
<div style="font-size:17px;font-weight:700;color:#fff;margin-bottom:8px">🖨 Impressora parada</div>
<div style="font-size:14px;line-height:1.4">${escapar(alerta.replace(/^🖨\s*/, ""))}</div>
<button onclick="window.close()" style="margin-top:14px;align-self:flex-end;background:#e2555c;color:#fff;border:0;border-radius:8px;padding:8px 18px;font-size:14px;cursor:pointer">Entendi</button></body>`
  janelaAlertaImpressora = new BrowserWindow({
    width: 460,
    height: 210,
    alwaysOnTop: true,
    frame: false,
    resizable: false,
    skipTaskbar: false,
    title: "Nosso — impressora parada",
    icon: caminhoIcone(),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  janelaAlertaImpressora.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  janelaAlertaImpressora.on("closed", () => {
    janelaAlertaImpressora = null
  })
}

function atualizarTray(): void {
  if (!tray) return
  const { status, detalhe } = agregarStatus(statusPorImpressora)
  const base = `Nosso — ${rotuloStatus[status]}${detalhe ? `: ${detalhe}` : ""}`
  // Pedidos só chegam via internet (o polling depende do Supabase) — o
  // aviso aqui não promete "continua imprimindo offline", só deixa claro
  // pro dono que o agente sabe que caiu e vai voltar sozinho quando a
  // internet voltar, em vez de ficar em silêncio e ele achar que travou.
  const comAlerta = alertaImpressoraAtual ? `${base} — 🖨 IMPRESSORA PARADA` : base
  tray.setToolTip(online ? comAlerta : `${comAlerta} — 🔴 Sem internet (não recebe pedidos novos)`)
}

function criarTray(): void {
  const icone = nativeImage.createFromPath(caminhoIcone())
  tray = new Tray(icone)
  const menu = Menu.buildFromTemplate([
    { label: "Abrir painel", click: () => abrirPainel() },
    { label: "Configurações", click: () => criarJanela() },
    { type: "separator" },
    {
      label: "Sair",
      click: () => {
        if (atualizacaoBaixada) return instalarAtualizacaoAgora()
        app.exit(0)
      },
    },
  ])
  tray.setContextMenu(menu)
  tray.setToolTip("Nosso — Agente de Impressão")
  tray.on("click", () => criarJanela())
}

// Uma cópia só do agente: duas rodando (atalho clicado de novo, por
// exemplo) brigariam pela porta do Modo Local e imprimiriam em dobro. A
// segunda só avisa a primeira, que abre o painel.
// Sem isso o Windows não mostra as notificações (aviso de impressora
// parada / IP mudou) — mesmo id do instalador (package.json build.appId).
app.setAppUserModelId("com.nosso.agenteimpressao")

const ehInstanciaPrincipal = app.requestSingleInstanceLock()
if (!ehInstanciaPrincipal) app.exit(0)
app.on("second-instance", () => {
  if (configCompleta(lerConfig())) abrirPainel()
  else criarJanela()
})

app.whenReady().then(async () => {
  if (!ehInstanciaPrincipal) return
  app.setLoginItemSettings({ openAtLogin: true })

  limparLogsAntigos()
  criarTray()

  const config = lerConfig()

  // Modo Local sobe ANTES de qualquer chamada de internet: é justamente
  // quando a internet caiu que o garçom precisa dele.
  iniciarServidorLocal()
  vigiarEnderecoModoLocal()
  setInterval(vigiarEnderecoModoLocal, 60_000)

  // Impressora USB parada (fila do Windows não anda) — avisa no PC na hora
  // que trava; o app do garçom e o Kanban mostram pelo /api/estado.
  vigiarImpressoras((alerta, novaTravada) => {
    alertaImpressoraAtual = alerta
    atualizarTray()
    if (!alerta) {
      janelaAlertaImpressora?.close()
      return
    }
    if (!novaTravada) return
    // Notificação do Windows sozinha não basta: muita gente tem as
    // notificações desligadas no sistema (o PC de teste tinha). A janelinha
    // por cima de tudo aparece sempre.
    mostrarJanelaAlertaImpressora(alerta)
    if (Notification.isSupported()) {
      const aviso = new Notification({ title: "Nosso — impressora não está imprimindo", body: alerta, icon: caminhoIcone() })
      aviso.on("click", () => criarJanela())
      aviso.show()
    }
  })

  // Roda ANTES da checagem de "config completa" logo abaixo — se remover a
  // última impressora válida, a janela deve abrir sozinha avisando que
  // precisa reconfigurar, em vez de ficar minimizado "funcionando" sem
  // impressora nenhuma de verdade.
  try {
    const removidas = await removerImpressorasApagadas(config)
    const adicionadas = await adicionarImpressorasFaltantes(config)
    if (removidas.length > 0 || adicionadas.length > 0) {
      salvarConfig(config)
      if (removidas.length > 0) {
        registrarLog(
          "info",
          "sistema",
          `Removida(s) automaticamente ao iniciar (não existem mais no painel): ${removidas.join(", ")}.`,
        )
      }
      if (adicionadas.length > 0) {
        registrarLog("info", "sistema", `Impressora(s) nova(s) trazida(s) do painel ao iniciar: ${adicionadas.join(", ")}.`)
      }
    }
  } catch (erro) {
    // Sem internet na inicialização, por exemplo — não trava o app por
    // causa disso, só não sincroniza dessa vez (tenta de novo no próximo
    // "Sincronizar" manual ou na próxima abertura do app). Registra o
    // motivo — engolir o erro em silêncio (como era antes) deixava
    // impossível saber se travou de verdade ou só não achou nada pra fazer.
    registrarLog(
      "aviso",
      "sistema",
      `Não deu pra sincronizar impressoras com o painel ao iniciar — ${erro instanceof Error ? erro.message : erro}`,
    )
  }

  if (!configCompleta(config)) criarJanela()

  // Reaplica o compartilhamento USB já na inicialização (não só quando
  // alguém abre a janela e clica "Salvar tudo") — ver comentário na
  // declaração da função pra entender por que isso importa.
  garantirImpressorasUsbCompartilhadas(config)
    .then((avisos) => {
      for (const aviso of avisos) {
        registrarLog("aviso", "impressao", `Não deu pra reconfirmar o compartilhamento ao iniciar — ${aviso}`)
      }
    })
    .catch(() => {})

  healthCheck.iniciar((estaOnline) => {
    online = estaOnline
    registrarLog(
      estaOnline ? "info" : "aviso",
      "conexao",
      estaOnline ? "Internet voltou." : "Internet caiu — agente sem conseguir buscar pedidos novos até reconectar.",
    )
    atualizarTray()
    janela?.webContents.send("status-conexao", { online: estaOnline })
    painelAoMudarConexao(estaOnline)
    if (estaOnline) {
      atualizarCacheModoLocal().catch(() => {})
      sincronizarModoLocal().catch(() => {})
    }
  })

  atualizarCacheModoLocal().catch(() => {})
  setInterval(() => {
    if (online) checarMudancasModoLocal().catch(() => {})
  }, INTERVALO_ATUALIZACAO_CACHE_MODO_LOCAL_MS)

  // Aviso do banco = algo mudou: imprime e atualiza o Modo Local na hora, sem
  // esperar o ciclo de 5s (que continua rodando como rede de segurança).
  const aoMudarNoServidor = () => {
    acordarPolling()
    checarMudancasModoLocal().catch(() => {})
  }
  sincronizarCanaisTempoReal(aoMudarNoServidor)
  setInterval(() => sincronizarCanaisTempoReal(aoMudarNoServidor), 30_000)

  iniciarPolling({
    onStatus: (status) => {
      statusPorImpressora = status
      atualizarTray()
      janela?.webContents.send("status", status)
    },
  })

  // Checa atualização assim que abre, e de novo periodicamente — o
  // download acontece em segundo plano, a instalação só acontece quando o
  // usuário aceitar reiniciar (checkForUpdatesAndNotify já cuida do
  // diálogo nativo).
  logAtualizacao(`App pronto. Versão atual: ${app.getVersion()}`)
  autoUpdater.checkForUpdatesAndNotify().catch((erro) => {
    logAtualizacao(`checkForUpdatesAndNotify rejeitou: ${erro instanceof Error ? erro.stack ?? erro.message : erro}`)
  })
  setInterval(() => {
    autoUpdater.checkForUpdatesAndNotify().catch((erro) => {
      logAtualizacao(`checkForUpdatesAndNotify rejeitou: ${erro instanceof Error ? erro.stack ?? erro.message : erro}`)
    })
  }, INTERVALO_CHECAGEM_ATUALIZACAO_MS)
  setInterval(tentarInstalarAtualizacaoDeMadrugada, 15 * 60 * 1000)
})

autoUpdater.on("checking-for-update", () => {
  logAtualizacao("Checando atualização...")
})

autoUpdater.on("update-available", (info) => {
  logAtualizacao(`Atualização disponível: v${info.version}`)
})

autoUpdater.on("update-not-available", (info) => {
  logAtualizacao(`Nenhuma atualização disponível (versão do feed: v${info.version})`)
})

autoUpdater.on("download-progress", (progresso) => {
  logAtualizacao(`Baixando atualização... ${Math.round(progresso.percent)}%`)
})

function instalarAtualizacaoAgora(): void {
  // app.exit() pula os eventos de quit que o electron-updater usa pra
  // instalar — aqui a janela é destruída na força (ignora o preventDefault
  // de "esconder ao fechar") pra não travar o quitAndInstall, que precisa
  // fechar o app de verdade. Silencioso (sem tela de instalador) e força
  // reabrir depois — o dono não precisa clicar em nada.
  janela?.destroy()
  janela = null
  autoUpdater.quitAndInstall(true, true)
}

// Antes a atualização só instalava se alguém clicasse "Sair" na bandeja —
// num agente que fica ligado direto isso nunca acontecia (PC de teste ficou
// meses na 1.2.3 com a 1.2.5 baixada). Instala sozinho de madrugada
// (restaurante fechado), e só se o Modo Local não tem nada esperando subir.
function tentarInstalarAtualizacaoDeMadrugada(): void {
  if (!atualizacaoBaixada) return
  const hora = Number(new Intl.DateTimeFormat("pt-BR", { hour: "numeric", hourCycle: "h23", timeZone: "America/Sao_Paulo" }).format(new Date()))
  if (hora < 3 || hora >= 5) return
  if (temPendenciasModoLocal()) {
    logAtualizacao("Atualização adiada: Modo Local ainda tem pendências pra sincronizar.")
    return
  }
  logAtualizacao("Instalando atualização automaticamente (madrugada).")
  instalarAtualizacaoAgora()
}

autoUpdater.on("update-downloaded", (info) => {
  atualizacaoBaixada = true
  logAtualizacao(`Atualização v${info.version} baixada, pronta pra instalar.`)
})

autoUpdater.on("error", (erro) => {
  // Só log — antes abria uma janela de erro na tela do dono toda vez que a
  // internet caía (ERR_NAME_NOT_RESOLVED), justo na hora da queda.
  logAtualizacao(`ERRO no auto-update: ${erro.stack ?? erro.message}`)
})

app.on("window-all-closed", () => {
  // Não sai — o agente continua rodando em segundo plano via a bandeja.
})

// Antes, isso só rodava quando o dono clicava "Salvar tudo" na tela — o
// compartilhamento da impressora USB no Windows pode cair sozinho (reinício
// do Windows, spooler reiniciado, impressora desconectada/reconectada) sem
// nenhuma ação do dono, e como o app abre minimizado direto na bandeja, o
// compartilhamento ficava quebrado até alguém abrir a janela por acaso e
// salvar de novo — o app deveria já abrir pronto pra imprimir, não exigir
// esse passo manual toda vez.
// Remove da config, sozinha, qualquer impressora cujo token não existe mais
// no site (setor de impressão apagado no painel) — só quando o servidor
// CONFIRMA que não existe ("nao-encontrado"); falha de rede/RPC nunca
// remove nada (retorna "erro", tratado como "deixa como está"). Muda o
// array `config.impressoras` no lugar (mutação de propósito, pra quem
// chamar já ver o resultado sem precisar reatribuir).
async function removerImpressorasApagadas(config: ConfigAgente): Promise<string[]> {
  const restantes: ConfigAgente["impressoras"] = []
  const removidas: string[] = []
  for (const impressora of config.impressoras) {
    if (!impressora.token) {
      restantes.push(impressora)
      continue
    }
    const tipo = await detectarTipoImpressora(impressora.token)
    if (tipo === "nao-encontrado") {
      removidas.push(impressora.nome || "Impressora")
    } else {
      restantes.push(impressora)
    }
  }
  config.impressoras = restantes
  return removidas
}

// Metade que faltava do "sincronizar": traz impressora NOVA criada no site
// que o agente ainda não conhece — achado numa sessão de teste real (dono
// criou impressora no painel, clicou "Sincronizar" no agente, não apareceu).
// Usa o token de QUALQUER impressora de restaurante já configurada aqui
// pra descobrir as outras do mesmo restaurante — se não tiver NENHUMA
// configurada ainda, não tem como saber qual restaurante é, então não faz
// nada (precisa configurar/logar pelo menos uma vez primeiro).
async function adicionarImpressorasFaltantes(config: ConfigAgente): Promise<string[]> {
  const tokenConhecido = config.impressoras.find((i) => i.tipoImpressora !== "mototaxi" && i.token)?.token
  if (!tokenConhecido) return []

  const setores = await listarImpressorasDoRestaurante(tokenConhecido)
  const adicionadas: string[] = []
  for (const setor of setores) {
    if (config.impressoras.some((i) => i.token === setor.token)) continue
    config.impressoras.push({ ...novaImpressoraVazia(), nome: setor.nome, token: setor.token })
    adicionadas.push(setor.nome)
  }
  return adicionadas
}

async function garantirImpressorasUsbCompartilhadas(config: ConfigAgente): Promise<string[]> {
  const avisos: string[] = []
  for (const impressora of config.impressoras) {
    if (impressora.tipoConexao === "usb" && impressora.impressoraUsbNome) {
      const resultado = await garantirCompartilhada(impressora.impressoraUsbNome, impressora.id)
      if (!resultado.ok && resultado.erro) avisos.push(`${impressora.nome}: ${resultado.erro}`)
    }
  }
  return avisos
}

ipcMain.handle("ler-config", () => lerConfig())

ipcMain.handle("salvar-config", async (_evento, config: ConfigAgente) => {
  const avisosCompartilhamento = await garantirImpressorasUsbCompartilhadas(config)
  salvarConfig(config)
  return { ok: true, avisoCompartilhamento: avisosCompartilhamento.length > 0 ? avisosCompartilhamento.join("; ") : undefined }
})

// Usado pelo botão "Sincronizar dados com o painel" — remove impressora
// apagada no site E traz impressora nova criada lá, na mesma chamada (as
// duas metades do que "sincronizar" deveria sempre ter feito). Também
// atualiza nome/endereço/telefone do restaurante, igual antes.
ipcMain.handle("sincronizar-com-painel", async () => {
  const config = lerConfig()
  const removidas = await removerImpressorasApagadas(config)
  const adicionadas = await adicionarImpressorasFaltantes(config)

  const tokenRestaurante = config.impressoras.find((i) => i.tipoImpressora !== "mototaxi" && i.token)?.token
  if (tokenRestaurante) {
    const dados = await buscarDadosRestaurante(tokenRestaurante)
    if (dados) {
      config.nomeRestaurante = dados.nome
      config.enderecoRestaurante = dados.endereco ?? ""
      config.telefoneRestaurante = dados.telefone ?? ""
    }
  }

  salvarConfig(config)
  return { config, removidas, adicionadas }
})

ipcMain.handle("imprimir-teste", async (_evento, config: ConfigAgente, impressoraId: string) => {
  const impressora = config.impressoras.find((i) => i.id === impressoraId)
  if (!impressora) return { ok: false, erro: "Impressora não encontrada" }
  try {
    await imprimirTeste(config, impressora)
    return { ok: true }
  } catch (erro) {
    return { ok: false, erro: erro instanceof Error ? erro.message : "Falha ao imprimir" }
  }
})

ipcMain.handle("status-atual", () => agregarStatus(statusPorImpressora))

ipcMain.handle("status-por-impressora", () => statusPorImpressora)

ipcMain.handle("detectar-impressoras", async () => {
  return detectarImpressorasNaRede()
})

ipcMain.handle("listar-impressoras-windows", async () => {
  return listarImpressorasWindows()
})

ipcMain.handle("buscar-dados-restaurante", async (_evento, token: string) => {
  return buscarDadosRestaurante(token)
})

ipcMain.handle("buscar-dados-ponto-mototaxi", async (_evento, token: string) => {
  return buscarDadosPontoMototaxi(token)
})

ipcMain.handle("detectar-tipo-impressora", async (_evento, token: string) => {
  return detectarTipoImpressora(token)
})

ipcMain.handle("obter-status-conexao", () => ({ online }))

ipcMain.handle("logs-recentes", () => lerLogsRecentes(100))

ipcMain.handle("enderecos-modo-local", () => enderecosLan().map((ip) => `http://${ip}:${PORTA_MODO_LOCAL}`))

ipcMain.handle("status-loja-local", () => mesaAbertaAtual())

ipcMain.handle("alternar-mesas-local", (_evento, mesaAberta: boolean) => {
  definirMesaAbertaLocal(mesaAberta)
  registrarLog("info", "sistema", `Modo Local: mesas ${mesaAberta ? "reabertas" : "pausadas"} localmente — confirmando com o servidor.`)
  if (online) sincronizarModoLocal().catch(() => {})
  return mesaAbertaAtual()
})

// QR com o token já embutido na URL — o garçom escaneia 1x e pronto, sem
// digitar nada. Usa o 1º IP de rede local encontrado (na prática, o PC do
// restaurante quase sempre tem só 1 interface ativa relevante).
ipcMain.handle("login-agente", async () => {
  const resultado = await abrirLoginEBuscarTokens()
  if (!resultado.ok) return resultado

  const { dados } = resultado
  const config = lerConfig()

  config.nomeRestaurante = dados.restaurante.nome || config.nomeRestaurante
  config.enderecoRestaurante = dados.restaurante.endereco ?? config.enderecoRestaurante
  config.telefoneRestaurante = dados.restaurante.telefone ?? config.telefoneRestaurante
  config.conectadoViaLogin = true
  if (dados.dispositivoLocal) config.tokenModoLocal = dados.dispositivoLocal.token

  // Casa por TOKEN (não por id) — token é o único identificador que
  // existe dos dois lados. Impressora já configurada só ganha nome/token
  // atualizados; tipoConexao/host/porta/usb (config só local, nunca veio
  // do site) fica intocada. Setor sem impressora local correspondente
  // ganha uma nova entrada com conexão padrão, pra configurar depois.
  let adicionadas = 0
  for (const setor of dados.impressoras) {
    const existente = config.impressoras.find((i) => i.token === setor.token)
    if (existente) {
      existente.nome = setor.nome
    } else {
      config.impressoras.push({ ...novaImpressoraVazia(), nome: setor.nome, token: setor.token })
      adicionadas++
    }
  }

  salvarConfig(config)
  registrarLog(
    "info",
    "sistema",
    `Login: ${dados.impressoras.length} impressora(s) sincronizada(s) (${adicionadas} nova(s)), Modo Local configurado.`,
  )

  return { ok: true as const, dados, impressorasAdicionadas: adicionadas }
})

// Devolve a imagem do QR E o link em texto — o link também aparece na tela
// (abaixo do QR) pra quem não tem como escanear digitar/copiar na mão.
ipcMain.handle("qr-modo-local", async () => {
  const token = lerConfig().tokenModoLocal
  const enderecos = enderecosLan()
  if (!token || enderecos.length === 0) return null
  // QR = link inteligente (nosso.food/g/<token>): sempre acha o IP atual do
  // PC, mesmo se o roteador trocar. O endereço direto fica embaixo pra
  // configurar um celular sem internet nenhuma.
  const url = `https://nosso.food/g/${encodeURIComponent(token)}`
  const urlDireto = `http://${enderecos[0]}:${PORTA_MODO_LOCAL}/?token=${encodeURIComponent(token)}`
  try {
    return { dataUrl: await QRCode.toDataURL(url, { width: 220, margin: 1 }), url, urlDireto }
  } catch {
    return null
  }
})

// Mesma ideia do QR do garçom, apontando pra /kanban em vez de /  — pra
// montar um tablet/monitor na cozinha só escaneando, sem digitar token.
ipcMain.handle("qr-kanban-local", async () => {
  const token = lerConfig().tokenModoLocal
  const enderecos = enderecosLan()
  if (!token || enderecos.length === 0) return null
  const url = `http://${enderecos[0]}:${PORTA_MODO_LOCAL}/kanban?token=${encodeURIComponent(token)}`
  try {
    return { dataUrl: await QRCode.toDataURL(url, { width: 220, margin: 1 }), url }
  } catch {
    return null
  }
})

// Pra quem já está sentado no próprio PC (não precisa de celular pra
// escanear QR) — abre o Kanban direto no navegador padrão do Windows, já
// logado. Usa localhost em vez do IP da LAN: o agente escuta em 0.0.0.0,
// então localhost sempre funciona nessa mesma máquina, mesmo sem rede.
ipcMain.handle("abrir-kanban-local", async () => {
  const token = lerConfig().tokenModoLocal
  if (!token) return { ok: false as const, erro: "Configura o token de Modo Local primeiro." }
  const url = `http://localhost:${PORTA_MODO_LOCAL}/kanban?token=${encodeURIComponent(token)}`
  await shell.openExternal(url)
  return { ok: true as const }
})

// Mesma ideia, pra tela de lançar pedido/mesas (a mesma que o garçom usa no
// celular) — útil pro dono controlar mesas direto do próprio PC também, sem
// precisar de um segundo aparelho.
ipcMain.handle("abrir-modo-local", async () => {
  const token = lerConfig().tokenModoLocal
  if (!token) return { ok: false as const, erro: "Configura o token de Modo Local primeiro." }
  const url = `http://localhost:${PORTA_MODO_LOCAL}/?token=${encodeURIComponent(token)}`
  await shell.openExternal(url)
  return { ok: true as const }
})

// Lista de quem está usando o Modo Local agora — a tela de Configurações
// chama isso de tempos em tempos pra mostrar "3 aparelhos ativos".
ipcMain.handle("dispositivos-locais-conectados", () => listarDispositivosConectados())
