// O cartão do cardápio é o mesmo do site e usa next/image. Aqui não tem servidor
// Next nem internet: vira um <img> comum apontando pro cache de fotos do PC.
interface ImagemProps {
  src: string
  alt: string
  fill?: boolean
  sizes?: string
  className?: string
  style?: React.CSSProperties
  "aria-hidden"?: boolean
  onLoad?: React.ReactEventHandler<HTMLImageElement>
}

export default function Image({ src, alt, fill, sizes: _sizes, className, style, ...resto }: ImagemProps) {
  // Item sem foto (ou foto ainda não baixada): fundo liso do próprio cartão.
  if (!src || src === "/placeholder.svg") return null
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      className={className}
      style={fill ? { position: "absolute", inset: 0, width: "100%", height: "100%", ...style } : style}
      {...resto}
    />
  )
}
