// Impressora USB não tem IP — não dá pra falar TCP:9100 com ela. O caminho
// no Windows é: instalar como impressora normal (driver "Generic / Text
// Only" funciona pra ESC/POS, já que ele manda os bytes crus sem
// reformatar), compartilhar (mesmo que só pra ela mesma, "localhost") e
// mandar os bytes crus via "copy /b" pro caminho de rede \\localhost\nome —
// mandar direto pelo nome de exibição da impressora (sem compartilhar) não
// funciona no Windows moderno, testado e confirmado.

import { exec } from "child_process"
import { promisify } from "util"
import { writeFile, unlink } from "fs/promises"
import { join } from "path"
import { tmpdir } from "os"
import { randomUUID } from "crypto"

const execAsync = promisify(exec)

const PREFIXO_COMPARTILHAMENTO = "NossoAgenteImpressao"

// Cada impressora configurada precisa do seu próprio nome de compartilhamento
// Windows — usar sempre o mesmo nome fixo faria a 2ª impressora "roubar" o
// compartilhamento da 1ª (só pode existir 1 share com esse nome por vez).
// `idImpressora` é o id local gerado pelo config (não o token, por segurança
// — o token nunca deveria aparecer num nome de recurso do sistema).
export function nomeCompartilhamento(idImpressora: string): string {
  return `${PREFIXO_COMPARTILHAMENTO}-${idImpressora}`
}

export async function listarImpressorasWindows(): Promise<string[]> {
  try {
    const { stdout } = await execAsync(
      'powershell -NoProfile -Command "Get-Printer | Select-Object -ExpandProperty Name"',
    )
    return stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
  } catch {
    return []
  }
}

// Garante que a impressora escolhida está compartilhada sob um nome fixo
// (NossoAgenteImpressao-<id>), pra não depender do nome de exibição (que
// pode ter espaço/acento e complicar o caminho de rede). Chamado uma vez ao
// salvar a configuração, não a cada impressão.
//
// Antes de compartilhar, libera esse nome de qualquer OUTRA impressora que
// esteja com ele — sem isso, reconfigurar uma impressora existente pra
// apontar pra outro dispositivo Windows falha com "nome de compartilhamento
// inválido" (mensagem enganosa do Windows — o nome em si está certo, só já
// pertence à impressora antiga, já que o Windows não deixa duas impressoras
// compartilharem o mesmo nome ao mesmo tempo). Achado real em produção:
// impressora "Recepção" trocada de um dispositivo pra outro manteve o
// mesmo id (mesmo nome de compartilhamento), e a impressora antiga nunca
// foi liberada.
export async function garantirCompartilhada(
  nomeImpressora: string,
  idImpressora: string,
): Promise<{ ok: boolean; erro?: string }> {
  const nomeImpressoraEscapado = nomeImpressora.replace(/'/g, "''")
  const nomeShareEscapado = nomeCompartilhamento(idImpressora).replace(/'/g, "''")
  try {
    const comando =
      `powershell -NoProfile -Command ` +
      `"Get-Printer | Where-Object { $_.Shared -and $_.ShareName -eq '${nomeShareEscapado}' -and $_.Name -ne '${nomeImpressoraEscapado}' } ` +
      `| ForEach-Object { Set-Printer -Name $_.Name -Shared $false }; ` +
      `Set-Printer -Name '${nomeImpressoraEscapado}' -Shared $true -ShareName '${nomeShareEscapado}'"`
    await execAsync(comando)
    return { ok: true }
  } catch (erro) {
    return { ok: false, erro: erro instanceof Error ? erro.message : "Falha ao compartilhar a impressora" }
  }
}

// Achado simulando um dia cheio: sem timeout aqui, uma impressora travada
// (sem papel, spooler do Windows preso) deixava o "copy /b" pendurado pra
// sempre — o pedido já tinha sido criado, mas a resposta pro garçom nunca
// chegava, E o alerta vermelho de falha no Kanban (marcarFalhasImpressaoLocal)
// nunca disparava, porque depende do await aqui rejeitar. Timeout força
// falhar rápido em vez de travar mudo — mesmo espírito do timeout de 5s já
// usado na impressora de rede (impressora.ts).
const TIMEOUT_IMPRESSAO_USB_MS = 10_000

export async function enviarParaImpressoraUsb(dados: Buffer, idImpressora: string): Promise<void> {
  const arquivoTemp = join(tmpdir(), `nosso-comanda-${randomUUID()}.prn`)
  await writeFile(arquivoTemp, dados)
  try {
    const caminhoRede = `\\\\localhost\\${nomeCompartilhamento(idImpressora)}`
    const { stdout, stderr } = await execAsync(`cmd /c copy /b "${arquivoTemp}" "${caminhoRede}"`, {
      timeout: TIMEOUT_IMPRESSAO_USB_MS,
    })
    if (stderr && !stdout.includes("copiado")) {
      throw new Error(stderr.trim() || "Falha ao enviar pra impressora")
    }
  } finally {
    await unlink(arquivoTemp).catch(() => {})
  }
}
