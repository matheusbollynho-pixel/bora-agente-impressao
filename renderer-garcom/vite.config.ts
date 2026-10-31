import { resolve } from "path"
import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

// A tela de mesas e os cartões do cardápio são os MESMOS arquivos do site
// (../bora): o build pega de lá, com as dependências de lá. O pacote gerado vai
// junto do instalador e roda sem internet.
const bora = resolve(__dirname, "../../bora")
const modulosBora = (nome: string) => resolve(bora, "node_modules", nome)

export default defineConfig({
  root: __dirname,
  base: "/",
  plugins: [react(), tailwindcss()],
  define: {
    "process.env.NEXT_PUBLIC_SITE_URL": JSON.stringify("https://nosso.food"),
  },
  resolve: {
    alias: [
      { find: "next/image", replacement: resolve(__dirname, "imagem-next.tsx") },
      { find: /^@\//, replacement: `${bora}/` },
      { find: /^react$/, replacement: modulosBora("react") },
      { find: /^react\/(.*)$/, replacement: `${modulosBora("react")}/$1` },
      { find: /^react-dom$/, replacement: modulosBora("react-dom") },
      { find: /^react-dom\/(.*)$/, replacement: `${modulosBora("react-dom")}/$1` },
    ],
  },
  build: {
    outDir: resolve(__dirname, "../renderer-garcom-dist"),
    emptyOutDir: true,
  },
})
