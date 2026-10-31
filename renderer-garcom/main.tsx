import { useEffect, useMemo, useState } from "react"
import { createRoot } from "react-dom/client"
import { MesasTela } from "@/components/painel/mesas-tela"
import {
  CHAVE_NOME_GARCOM,
  CHAVE_TOKEN,
  criarFonteLocal,
  lerNomeGarcom,
  lerToken,
  mapearCategorias,
  mapearGrupos,
  mapearItens,
  mapearMesas,
  type EstadoLocal,
} from "./fonte-local"
import "./estilos.css"

async function checarToken(token: string): Promise<{ ok: boolean; nomeRestaurante: string | null }> {
  const resposta = await fetch("/api/checar-token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  })
  return resposta.json()
}

function TelaLogin({ aoEntrar }: { aoEntrar: (nomeRestaurante: string | null) => void }) {
  const [valor, setValor] = useState("")
  const [mensagem, setMensagem] = useState<string | null>(null)
  const [verificando, setVerificando] = useState(false)

  async function entrar() {
    const token = valor.trim()
    if (!token) return
    setVerificando(true)
    setMensagem(null)
    try {
      const dados = await checarToken(token)
      if (dados.ok) {
        localStorage.setItem(CHAVE_TOKEN, token)
        aoEntrar(dados.nomeRestaurante)
        return
      }
    } catch {
      // cai na mensagem abaixo
    }
    setMensagem("Token inválido ou não deu pra conectar no PC — confere o token e se está na mesma rede Wi-Fi.")
    setVerificando(false)
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-3 p-6">
      <h1 className="font-display text-xl font-bold text-foreground">Modo Local</h1>
      <p className="text-sm text-muted-foreground">Cole o token que aparece no agente, no PC da loja.</p>
      <input
        type="text"
        value={valor}
        onChange={(e) => setValor(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && entrar()}
        placeholder="Token"
        autoComplete="off"
        className="rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm text-foreground outline-none"
      />
      <button
        type="button"
        onClick={entrar}
        disabled={verificando}
        style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
        className="rounded-2xl py-3 text-sm font-semibold disabled:opacity-60"
      >
        {verificando ? "Verificando..." : "Entrar"}
      </button>
      {mensagem && <p className="text-xs text-destructive">{mensagem}</p>}
    </div>
  )
}

// Digitado uma vez por aparelho — não é login de verdade, só pra saber QUEM
// lançou/fechou cada coisa offline. Tocar no nome deixa trocar (celular passado
// pra outro garçom no meio do turno).
function perguntarNomeGarcom(): string {
  const digitado = prompt("Seu nome (aparece nos pedidos que você lançar):", lerNomeGarcom())
  if (digitado === null) return lerNomeGarcom()
  const nome = digitado.trim()
  if (nome) localStorage.setItem(CHAVE_NOME_GARCOM, nome)
  else localStorage.removeItem(CHAVE_NOME_GARCOM)
  return nome
}

function Cabecalho({
  nomeRestaurante,
  logoUrl,
  estado,
  semContatoComPc,
}: {
  nomeRestaurante: string
  logoUrl: string
  estado: EstadoLocal
  semContatoComPc: boolean
}) {
  const [nomeGarcom, setNomeGarcom] = useState(lerNomeGarcom)
  const pendentes = estado.totalPendente

  useEffect(() => {
    if (!lerNomeGarcom()) setNomeGarcom(perguntarNomeGarcom())
  }, [])

  const conexao = semContatoComPc
    ? { cor: "#dc2626", texto: "Sem contato com o PC — confere a rede Wi-Fi" }
    : estado.online
      ? { cor: "#16a34a", texto: pendentes > 0 ? `Online — sincronizando ${pendentes}` : "Online" }
      : { cor: "#dc2626", texto: `Sem internet — pedidos ficam guardados aqui e sincronizam sozinhos${pendentes > 0 ? ` (${pendentes})` : ""}` }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        {logoUrl && <img src={logoUrl} alt="" className="h-10 w-10 rounded-full object-cover" />}
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-base font-bold text-foreground">{nomeRestaurante || "Mesas"}</p>
          <button type="button" onClick={() => setNomeGarcom(perguntarNomeGarcom())} className="text-xs text-muted-foreground">
            {nomeGarcom ? `Garçom: ${nomeGarcom} (trocar)` : "Toque pra informar seu nome"}
          </button>
        </div>
        <a href="/kanban" className="shrink-0 text-xs font-medium text-muted-foreground">
          Cozinha ›
        </a>
      </div>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: conexao.cor }} />
        {conexao.texto}
      </p>
      {estado.alertaImpressora && (
        <p className="rounded-lg px-3 py-2 text-xs font-semibold text-white" style={{ backgroundColor: "#dc2626" }}>
          {estado.alertaImpressora}
        </p>
      )}
    </div>
  )
}

function App() {
  const [logado, setLogado] = useState(Boolean(lerToken()))
  const [nomeRestaurante, setNomeRestaurante] = useState("")
  const [estado, setEstado] = useState<EstadoLocal | null>(null)
  const [semContatoComPc, setSemContatoComPc] = useState(false)

  // QR do agente embute o token (?token=...): entra sozinho e tira da barra de
  // endereço pra não ficar exposto no histórico do celular.
  useEffect(() => {
    const url = new URL(location.href)
    const tokenNaUrl = url.searchParams.get("token")
    if (tokenNaUrl) {
      url.searchParams.delete("token")
      history.replaceState(null, "", url.pathname + url.search)
    }
    const token = tokenNaUrl || lerToken()
    if (!token) return
    checarToken(token)
      .then((dados) => {
        if (!dados.ok) return
        localStorage.setItem(CHAVE_TOKEN, token)
        setNomeRestaurante(dados.nomeRestaurante ?? "")
        setLogado(true)
      })
      .catch(() => {})
  }, [])

  const fonte = useMemo(
    () =>
      criarFonteLocal((novo) => {
        setSemContatoComPc(!novo)
        if (novo) setEstado(novo)
      }),
    [],
  )

  // Primeira carga: a tela só monta com dados na mão.
  useEffect(() => {
    if (logado) fonte.buscarMesas()
  }, [logado, fonte])

  const dados = useMemo(
    () =>
      estado && {
        mesas: mapearMesas(estado),
        categorias: mapearCategorias(estado),
        itens: mapearItens(estado),
        grupos: mapearGrupos(estado),
      },
    [estado],
  )

  const tema = {
    "--brand": estado?.aparencia?.corPrimaria || undefined,
    "--brand-2": estado?.aparencia?.corSecundaria || undefined,
    "--brand-fg": "#ffffff",
    "--brand-soft": "color-mix(in oklab, var(--brand) 12%, var(--background))",
    "--shadow-brand": "0 10px 28px -10px color-mix(in oklab, var(--brand) 55%, transparent)",
  } as React.CSSProperties

  return (
    <div style={tema} className="min-h-dvh bg-background text-foreground">
      {!logado ? (
        <TelaLogin
          aoEntrar={(nome) => {
            setNomeRestaurante(nome ?? "")
            setLogado(true)
          }}
        />
      ) : !estado || !dados ? (
        <p className="p-6 text-center text-sm text-muted-foreground">
          {semContatoComPc ? "Sem contato com o PC — confere a rede Wi-Fi da loja." : "Carregando..."}
        </p>
      ) : (
        <div className="mx-auto max-w-6xl p-4">
          <MesasTela
            fonte={fonte}
            cabecalho={
              <Cabecalho
                nomeRestaurante={nomeRestaurante}
                logoUrl={estado.aparencia?.logoUrl ?? ""}
                estado={estado}
                semContatoComPc={semContatoComPc}
              />
            }
            nomeRestaurante={nomeRestaurante}
            logoUrl={estado.aparencia?.logoUrl ?? ""}
            corPrimaria={estado.aparencia?.corPrimaria ?? "#e54f36"}
            mesasIniciais={dados.mesas}
            taxaServicoAtiva={estado.cardapio.configuracaoFechamento.taxaServicoAtiva}
            couvertAtivo={estado.cardapio.configuracaoFechamento.couvertAtivo}
            couvertValor={estado.cardapio.configuracaoFechamento.couvertValor}
            brinquedotecaAtiva={estado.cardapio.configuracaoFechamento.brinquedotecaAtiva}
            brinquedotecaValor={estado.cardapio.configuracaoFechamento.brinquedotecaValor}
            categorias={dados.categorias}
            itensCardapio={dados.itens}
            gruposOpcionais={dados.grupos}
            podeRemoverItem={estado.central}
          />
        </div>
      )}
    </div>
  )
}

createRoot(document.getElementById("raiz")!).render(<App />)
