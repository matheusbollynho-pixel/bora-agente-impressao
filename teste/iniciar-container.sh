#!/bin/sh
# Só a impressora falsa fica fora do laço: o agente pode ser morto pra simular
# travamento e volta sozinho, com a mesma pasta de dados.
node /app/teste/impressora-falsa.js /dados/papel Principal:9101 > /dados/impressora.log 2>&1 &
rm -f /tmp/.X99-lock
Xvfb :99 -screen 0 1024x768x16 > /dev/null 2>&1 &
export DISPLAY=:99
unset ELECTRON_RUN_AS_NODE
while true; do
  /app/node_modules/.bin/electron --no-sandbox --disable-gpu /app >> /dados/agente.log 2>&1
  sleep 2
done
