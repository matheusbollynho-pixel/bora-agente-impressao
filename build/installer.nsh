; Modo Local: o celular do garçom conecta no agente pela rede (porta 4173).
; Se o Windows perguntar sobre o firewall e alguém clicar errado (ou nem
; aparecer a pergunta), fica gravada uma regra "Bloquear" pro .exe — e regra
; de bloqueio vence qualquer liberação. Foi isso que derrubou o Modo Local
; depois de um reboot sem internet. Aqui o instalador apaga as regras do .exe
; e cria a liberação certa (só TCP 4173, só este programa, todos os perfis —
; sem internet o Windows costuma tratar a rede como "Pública").
; Pede UAC uma vez; em atualização automática não roda (regra já existe).
!macro customInstall
  ${ifNot} ${isUpdated}
    ExecShell "runas" "cmd.exe" '/c netsh advfirewall firewall delete rule name=all program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" & netsh advfirewall firewall delete rule name="Nosso - Modo Local" & netsh advfirewall firewall add rule name="Nosso - Modo Local" dir=in action=allow protocol=TCP localport=4173 profile=any program="$INSTDIR\${APP_EXECUTABLE_FILENAME}"' SW_HIDE
  ${endIf}
!macroend

; Na atualização o desinstalador antigo também roda — só tira a regra numa
; desinstalação de verdade.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ExecShell "runas" "cmd.exe" '/c netsh advfirewall firewall delete rule name="Nosso - Modo Local"' SW_HIDE
  ${endIf}
!macroend
