import { app } from "electron"
import { createHash } from "crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs"
import { extname, join } from "path"
import { supabase } from "./supabase"
import { registrarLog } from "./logger"

// Fotos, cores e ordem do cardápio pra tela do garçom ficar igual à online.
// Fica em cache no PC: com a internet fora, as fotos continuam saindo daqui.

interface AparenciaNuvem {
  corPrimaria: string | null
  corSecundaria: string | null
  logoUrl: string | null
  categorias: { id: string; nome: string }[]
  itens: { id: string; imagemUrl: string | null; precoDe: number | null }[]
  grupos: { id: string; minSelecoes: number | null; diasPorOpcao: Record<string, number[]> }[]
}

const TAMANHO_MAXIMO_FOTO = 8 * 1024 * 1024
const DOWNLOADS_SIMULTANEOS = 3
const TIPOS_FOTO: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/gif": ".gif",
}

export const TIPO_POR_EXTENSAO_FOTO: Record<string, string> = Object.fromEntries(
  Object.entries(TIPOS_FOTO).map(([tipo, extensao]) => [extensao, tipo]),
)

function pastaFotos(): string {
  return join(app.getPath("userData"), "fotos-cardapio")
}

function caminhoAparencia(): string {
  return join(app.getPath("userData"), "aparencia-local.json")
}

let aparencia: AparenciaNuvem | null = null
// url da foto → nome do arquivo já baixado
const fotosBaixadas = new Map<string, string>()

function nomeBase(url: string): string {
  return createHash("sha1").update(url).digest("hex").slice(0, 24)
}

function carregarDoDisco(): void {
  if (aparencia) return
  try {
    aparencia = JSON.parse(readFileSync(caminhoAparencia(), "utf-8")) as AparenciaNuvem
  } catch {
    return
  }
  // Agente reiniciado sem internet: reconhece o que já tinha baixado.
  if (!existsSync(pastaFotos())) return
  const arquivos = new Set(readdirSync(pastaFotos()))
  const porBase = new Map([...arquivos].map((a) => [a.replace(/\.[^.]+$/, ""), a]))
  for (const url of urlsDaAparencia(aparencia)) {
    const arquivo = porBase.get(nomeBase(url))
    if (arquivo) fotosBaixadas.set(url, arquivo)
  }
}

function urlsDaAparencia(a: AparenciaNuvem): string[] {
  const urls = a.itens.map((i) => i.imagemUrl).filter((u): u is string => Boolean(u))
  if (a.logoUrl) urls.push(a.logoUrl)
  return [...new Set(urls)]
}

async function baixarFoto(url: string): Promise<void> {
  if (fotosBaixadas.has(url)) return
  // Logo/foto antiga pode estar gravada como caminho do site ("/logo-x.png").
  const endereco = new URL(url, "https://nosso.food")
  if (!/^https?:$/.test(endereco.protocol)) return
  const resposta = await fetch(endereco, { signal: AbortSignal.timeout(20_000) })
  if (!resposta.ok) return
  const tipo = (resposta.headers.get("content-type") ?? "").split(";")[0].trim()
  const extensao = TIPOS_FOTO[tipo] ?? (Object.values(TIPOS_FOTO).includes(extname(endereco.pathname)) ? extname(endereco.pathname) : "")
  if (!extensao) return
  const dados = Buffer.from(await resposta.arrayBuffer())
  if (dados.length > TAMANHO_MAXIMO_FOTO) return
  const arquivo = nomeBase(url) + extensao
  writeFileSync(join(pastaFotos(), arquivo), dados)
  fotosBaixadas.set(url, arquivo)
}

let baixando = false

async function sincronizarFotos(atual: AparenciaNuvem): Promise<void> {
  if (baixando) return
  baixando = true
  try {
    mkdirSync(pastaFotos(), { recursive: true })
    const urls = urlsDaAparencia(atual)
    const fila = urls.filter((u) => !fotosBaixadas.has(u))
    await Promise.all(
      Array.from({ length: DOWNLOADS_SIMULTANEOS }, async () => {
        for (let url = fila.shift(); url; url = fila.shift()) {
          // Falhou agora, tenta de novo no próximo refresh (5 min).
          await baixarFoto(url).catch(() => {})
        }
      }),
    )
    // Foto que saiu do cardápio não fica ocupando disco pra sempre.
    const emUso = new Set(urls.map((u) => fotosBaixadas.get(u)))
    for (const arquivo of readdirSync(pastaFotos())) {
      if (!emUso.has(arquivo)) rmSync(join(pastaFotos(), arquivo), { force: true })
    }
    for (const url of [...fotosBaixadas.keys()]) if (!urls.includes(url)) fotosBaixadas.delete(url)
  } finally {
    baixando = false
  }
}

// Chamado no refresh de 5 min do Modo Local. Falhar aqui (sem a função no banco,
// sem internet) só deixa a tela sem foto nova — nunca atrapalha o resto.
export async function atualizarAparenciaModoLocal(token: string): Promise<void> {
  const { data, error } = await supabase.rpc("aparencia_dados_locais", { p_token: token })
  if (error || !data) return
  carregarDoDisco()
  aparencia = data as AparenciaNuvem
  writeFileSync(caminhoAparencia(), JSON.stringify(aparencia))
  sincronizarFotos(aparencia).catch((erro) => {
    registrarLog("aviso", "modolocal", `Fotos do cardápio: ${erro instanceof Error ? erro.message : erro}`)
  })
}

function rotaFoto(url: string | null): string {
  const arquivo = url ? fotosBaixadas.get(url) : undefined
  return arquivo ? `/fotos/${arquivo}` : ""
}

export function aparenciaParaUi() {
  carregarDoDisco()
  if (!aparencia) return null
  return {
    corPrimaria: aparencia.corPrimaria,
    corSecundaria: aparencia.corSecundaria,
    logoUrl: rotaFoto(aparencia.logoUrl),
    categorias: aparencia.categorias,
    itens: Object.fromEntries(aparencia.itens.map((i) => [i.id, { foto: rotaFoto(i.imagemUrl), precoDe: i.precoDe }])),
    grupos: Object.fromEntries(aparencia.grupos.map((g) => [g.id, { minSelecoes: g.minSelecoes, diasPorOpcao: g.diasPorOpcao }])),
  }
}

// Nome vem da URL: só aceita o formato que nós mesmos gravamos (sem barra nem ..).
export function caminhoFotoLocal(arquivo: string): string | null {
  if (!/^[0-9a-f]{24}\.[a-z]+$/.test(arquivo)) return null
  return join(pastaFotos(), arquivo)
}
