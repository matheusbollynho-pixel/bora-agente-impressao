# Agente real em Linux, só pra testar queda de internet de verdade: desligar a
# rede do container corta a internet dele sem tocar na do PC. Impressora é a falsa.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    xvfb procps libgtk-3-0 libnss3 libasound2 libgbm1 libxss1 libxtst6 libatk-bridge2.0-0 libdrm2 libxkbcommon0 ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm install --no-save --no-audit --no-fund electron@36
COPY dist ./dist
COPY renderer ./renderer
COPY renderer-local ./renderer-local
COPY renderer-garcom-dist ./renderer-garcom-dist
COPY assets ./assets
COPY teste ./teste
ENTRYPOINT ["sh", "/app/teste/iniciar-container.sh"]
