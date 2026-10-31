#!/usr/bin/env python3
"""Corta e devolve a internet do agente de verdade e confere o resultado.

Usa um restaurante FICTÍCIO (bora/scripts/agente-ficticio.mjs). O container fica
em duas redes: a "interna" continua ligada (o Wi-Fi da loja) e a "bridge" é a que
cai (a internet). Confere na nuvem que nada duplicou nem sumiu, e nos papéis da
impressora falsa que nada saiu duas vezes.

Uso: python corte-internet.py <pasta-de-trabalho> (pela pasta do agente, depois
de `npx tsc` e `npm run build:garcom`).
"""
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

AGENTE = Path(__file__).resolve().parent.parent
BORA = AGENTE.parent / "bora"
TRABALHO = Path(sys.argv[1]).resolve()
TRABALHO.mkdir(parents=True, exist_ok=True)
DADOS = TRABALHO / "ficticio.json"
C = "nosso-teste-queda"
IMAGEM = "nosso-teste-agente"
REDE_LOJA = "nosso-teste-loja"
VOLUME = "nosso-teste-dados"

falhas = []


def rodar(*args, ok=True, cwd=None, entrada=None):
    r = subprocess.run(args, cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace", input=entrada)
    if ok and r.returncode != 0:
        raise SystemExit(f"falhou: {' '.join(map(str, args))[:150]}\n{(r.stderr or r.stdout)[-800:]}")
    return r.stdout.strip()


def checar(nome, cond, detalhe=""):
    print(f"{'PASSOU' if cond else 'FALHOU'}  {nome}{'  -> ' + str(detalhe) if detalhe != '' else ''}", flush=True)
    if not cond:
        falhas.append(nome)


def api(metodo, caminho, corpo=None):
    # Sem porta publicada (a rede que sobra é interna): chama de dentro do container.
    tok = ficticio["tokenLocal"]
    js = (
        "const c=JSON.parse(require('fs').readFileSync(0,'utf8'));"
        "fetch('http://127.0.0.1:4173'+c.p,{method:c.m,headers:{'Content-Type':'application/json','X-Modo-Local-Token':c.t},"
        "body:c.b?JSON.stringify(c.b):undefined,signal:AbortSignal.timeout(25000)})"
        ".then(async r=>{console.log(JSON.stringify({s:r.status,d:await r.json().catch(()=>null)}))})"
        ".catch(e=>console.log(JSON.stringify({s:0,e:String(e)})))"
    )
    saida = rodar("docker", "exec", "-i", C, "node", "-e", js, entrada=json.dumps({"p": caminho, "m": metodo, "t": tok, "b": corpo}))
    return json.loads(saida)


def estado():
    r = api("GET", "/api/estado")
    return r.get("d") if r.get("s") == 200 else None


def esperar(condicao, segundos, nome):
    fim = time.time() + segundos
    inicio = time.time()
    while time.time() < fim:
        e = estado()
        if e and condicao(e):
            return round(time.time() - inicio, 1), e
        time.sleep(1)
    checar(f"{nome} (esperou {segundos}s)", False, estado() and {"online": estado().get("online"), "pendente": estado().get("totalPendente")})
    return None, None


def cortar():
    rodar("docker", "network", "disconnect", "bridge", C)


def devolver():
    rodar("docker", "network", "connect", "bridge", C)


def esperar_offline():
    return esperar(lambda e: not e["online"], 60, "agente percebeu a queda")[0]


def esperar_sincronizar():
    return esperar(lambda e: e["online"] and e["totalPendente"] == 0, 180, "fila zerou depois da volta")[0]


def abrir_e_pedir(mesa, nome):
    r = api("POST", "/api/abrir-comanda", {"mesaId": mesa["id"], "nomeCliente": nome, "quantidadePessoas": 1, "quantidadeCriancas": 0, "nomeGarcom": "Teste"})
    comanda = r["d"]["comandaId"]
    burger, fritas = ficticio["itens"][0], ficticio["itens"][1]
    itens = [
        {"itemCardapioId": burger["id"], "nome": burger["nome"], "quantidade": 1, "observacao": "", "opcionaisSelecionados": []},
        {"itemCardapioId": fritas["id"], "nome": fritas["nome"], "quantidade": 1, "observacao": "", "opcionaisSelecionados": []},
    ]
    r = api("POST", "/api/pedidos-mesa", {"nomeGarcom": "Teste", "grupos": [{"comandaId": comanda, "itens": itens}]})
    assert r["s"] == 200 and all(x["ok"] for x in r["d"]["resultados"]), r
    return comanda


def nuvem():
    return json.loads(rodar("node", "scripts/agente-ficticio.mjs", "conferir", str(DADOS), cwd=BORA))


def papeis():
    # Só conta quem saiu; o texto serve pra achar o mesmo pedido impresso duas vezes.
    return rodar("docker", "exec", C, "sh", "-c", "grep -l 'Pedido #' /dados/papel/*.txt 2>/dev/null | wc -l; grep -h 'Pedido #' /dados/papel/*.txt 2>/dev/null | sort | uniq -d | wc -l").split()


def limpar_docker():
    rodar("docker", "rm", "-f", C, ok=False)
    rodar("docker", "volume", "rm", "-f", VOLUME, ok=False)
    rodar("docker", "network", "rm", REDE_LOJA, ok=False)


try:
    print(rodar("node", "scripts/agente-ficticio.mjs", "criar", str(DADOS), cwd=BORA))
    ficticio = json.loads(DADOS.read_text(encoding="utf-8"))
    mesas = ficticio["mesas"]

    ctx = TRABALHO / "contexto"
    shutil.rmtree(ctx, ignore_errors=True)
    ctx.mkdir()
    for pasta in ["dist", "renderer", "renderer-local", "renderer-garcom-dist", "assets", "teste"]:
        shutil.copytree(AGENTE / pasta, ctx / pasta)
    shutil.copy(AGENTE / "package.json", ctx / "package.json")
    print("montando a imagem (a primeira vez demora)...", flush=True)
    rodar("docker", "build", "-t", IMAGEM, "-f", str(ctx / "teste" / "Dockerfile"), str(ctx))

    limpar_docker()
    rodar("docker", "network", "create", "--internal", REDE_LOJA)
    rodar("docker", "create", "--name", C, "--network", "bridge", "-v", f"{VOLUME}:/dados",
          "-v", f"{VOLUME}-config:/root/.config", IMAGEM)
    rodar("docker", "network", "connect", REDE_LOJA, C)
    config = {
        "nomeRestaurante": "TESTE Queda Internet", "enderecoRestaurante": "", "telefoneRestaurante": "",
        "impressoras": [{"id": "testep1", "nome": "Principal", "token": ficticio["tokenImpressora"], "tipoImpressora": "restaurante",
                         "tipoConexao": "rede", "impressoraHost": "127.0.0.1", "impressoraPorta": 9101, "impressoraUsbNome": ""}],
        "tokenModoLocal": ficticio["tokenLocal"], "conectadoViaLogin": False,
    }
    pasta_cfg = TRABALHO / "cfg" / "nosso-agente-impressao"
    pasta_cfg.mkdir(parents=True, exist_ok=True)
    (pasta_cfg / "config.json").write_text(json.dumps(config), encoding="utf-8")
    rodar("docker", "cp", str(TRABALHO / "cfg" / "nosso-agente-impressao"), f"{C}:/root/.config/")
    rodar("docker", "start", C)

    t, e = esperar(lambda e: e["online"] and len(e["cardapio"]["mesas"]) == 12, 150, "agente subiu e baixou o cardápio")
    if e is None:
        raise SystemExit(rodar("docker", "exec", C, "sh", "-c", "tail -30 /dados/agente.log", ok=False)[-1800:])
    checar("agente subiu com o cardápio da nuvem", True, f"{t}s")

    print("\n--- 1. Com internet", flush=True)
    abrir_e_pedir(mesas[0], "ONLINE")
    checar("pedido online sincronizou", esperar_sincronizar() is not None)

    print("\n--- 2. Três quedas seguidas, um pedido em cada", flush=True)
    for n in range(1, 4):
        cortar()
        t = esperar_offline()
        abrir_e_pedir(mesas[n], f"QUEDA {n}")
        e = estado()
        devolver()
        t2 = esperar_sincronizar()
        checar(f"queda {n}", t is not None and t2 is not None and e["totalPendente"] > 0, f"percebeu em {t}s, sincronizou em {t2}s, fila durante a queda: {e['totalPendente']}")

    print("\n--- 3. Internet piscando no meio da sincronização (8 pedidos)", flush=True)
    cortar()
    esperar_offline()
    for n in range(8):
        abrir_e_pedir(mesas[4 + n], f"PISCA {n + 1}")
    print("fila:", estado()["totalPendente"], flush=True)
    for pausa in (0.3, 0.6, 1.0, 1.5, 2.5):
        devolver()
        time.sleep(pausa)
        cortar()
        time.sleep(1.5)
    devolver()
    checar("sincronizou depois de piscar 5 vezes", esperar_sincronizar() is not None)

    print("\n--- 4. Fechar conta sem internet", flush=True)
    id_comanda = {}
    for lista in estado()["comandasPorMesa"].values():
        for c in lista:
            id_comanda[c["nomeCliente"]] = c["id"]
    cortar()
    esperar_offline()
    for nome, forma in (("QUEDA 1", "dinheiro"), ("QUEDA 2", "cartao"), ("QUEDA 3", "pix")):
        r = api("POST", "/api/fechar-comanda", {"comandaId": id_comanda[nome], "formaPagamento": forma, "taxaServicoAceita": True, "desconto": 0, "nomeGarcom": "Teste"})
        checar(f"fechou {nome} offline", r["s"] == 200, r["s"])

    print("\n--- 5. QR do cliente bloqueia com a loja sem internet", flush=True)
    time.sleep(40)
    checar("nuvem marcou a loja como sem conexão", nuvem()["semConexao"] is True)

    print("\n--- 6. Agente travando durante a queda", flush=True)
    id_trava = abrir_e_pedir(mesas[0], "TRAVOU")
    rodar("docker", "exec", C, "sh", "-c", "pkill -9 -f 'electron.*--no-sandbox' || true", ok=False)
    time.sleep(3)
    t, e = esperar(lambda e: e["totalPendente"] > 0, 90, "agente voltou com a fila")
    checar("fila sobreviveu ao travamento", e is not None, e and f"pendentes: {e['totalPendente']}")

    devolver()
    checar("tudo sincronizou no fim", esperar_sincronizar() is not None)
    time.sleep(45)

    print("\n--- Conferência final", flush=True)
    final = nuvem()
    por_nome = {}
    for c in final["comandas"]:
        por_nome.setdefault(c["nome"], []).append(c)
    esperadas = ["ONLINE", "QUEDA 1", "QUEDA 2", "QUEDA 3", "TRAVOU"] + [f"PISCA {n + 1}" for n in range(8)]
    checar("nenhuma comanda duplicada nem sumida", all(len(por_nome.get(n, [])) == 1 for n in esperadas) and len(final["comandas"]) == len(esperadas),
           {n: len(por_nome.get(n, [])) for n in esperadas if len(por_nome.get(n, [])) != 1} or f"{len(final['comandas'])} comandas")
    errados = [c for c in final["comandas"] if c["pedidos"] != 1 or c["valor"] != 30 or c["idsLocaisUnicos"] != 1]
    checar("cada comanda com 1 pedido de R$ 30,00", not errados, errados or "")
    fechadas = {c["nome"]: c for c in final["comandas"] if c["nome"].startswith("QUEDA")}
    checar("3 contas fechadas com a forma certa", [fechadas[f"QUEDA {n}"]["formas"] for n in (1, 2, 3)] == [["dinheiro"], ["cartao"], ["pix"]] and all(c["status"] != "aberta" for c in fechadas.values()),
           {k: (v["status"], v["formas"], v["pago"]) for k, v in fechadas.items()})
    checar("valor cobrado certo nas contas fechadas (itens + 10%)", all(abs(c["pago"] - 33) < 0.01 for c in fechadas.values()), {k: v["pago"] for k, v in fechadas.items()})
    abertas = [c["nome"] for c in final["comandas"] if c["status"] == "aberta"]
    checar("as outras continuam abertas", len(abertas) == 10, len(abertas))
    time.sleep(1)
    checar("QR liberou com a internet de volta", nuvem()["semConexao"] is False)
    total, repetidos = papeis()
    checar("cada pedido impresso uma vez só", total == str(len(esperadas)) and repetidos == "0", f"{total} papéis para {len(esperadas)} pedidos, repetidos: {repetidos}")
finally:
    if "--manter" not in sys.argv:
        print("\nerros no log do agente:", flush=True)
        print(rodar("docker", "exec", C, "sh", "-c", "grep -iE 'erro|error|exception' /dados/agente.log | grep -v 'fetch failed' | sort | uniq -c | sort -rn | head -12", ok=False)[:1800])
        limpar_docker()
        rodar("docker", "volume", "rm", "-f", f"{VOLUME}-config", ok=False)
        print(rodar("node", "scripts/agente-ficticio.mjs", "apagar", cwd=BORA, ok=False))

print(f"\nRESULTADO: {'TUDO PASSOU' if not falhas else str(len(falhas)) + ' FALHA(S): ' + '; '.join(falhas)}")
sys.exit(1 if falhas else 0)
