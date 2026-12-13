import * as React from "react"

import useEmblaCarousel from "embla-carousel-react"

import { Instagram } from "lucide-react"

import { isManagedStorageUrl, transformSupabaseUrl } from "@/components/ProductImage"

interface InstagramPost {
  img: string
  alt: string
  url: string
}

interface InstagramCarouselProps {
  posts: InstagramPost[]
}

export default function InstagramCarousel({ posts }: InstagramCarouselProps) {
  const [emblaRef, emblaApi] = useEmblaCarousel({
    align: "start",
    loop: true,
    dragFree: false,
    containScroll: "trimSnaps",
  })

  const intervalRef = React.useRef<ReturnType<typeof setInterval> | null>(null)
  const pausedRef = React.useRef(false)

  const startAutoplay = React.useCallback(() => {
    if (intervalRef.current) clearInterval(intervalRef.current)
    intervalRef.current = setInterval(() => {
      if (!pausedRef.current) emblaApi?.scrollNext()
    }, 3500)
  }, [emblaApi])

  React.useEffect(() => {
    if (!emblaApi) return

    startAutoplay()

    const onPointerDown = () => { pausedRef.current = true }
    const onSettle = () => { pausedRef.current = false }

    emblaApi.on("pointerDown", onPointerDown)
    emblaApi.on("settle", onSettle)

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
      emblaApi.off("pointerDown", onPointerDown)
      emblaApi.off("settle", onSettle)
    }
  }, [emblaApi, startAutoplay])

  return (
    <div
      onMouseEnter={() => { pausedRef.current = true }}
      onMouseLeave={() => { pausedRef.current = false }}
    >
      <div ref={emblaRef} className="overflow-hidden">
        <div className="flex" style={{ marginLeft: "-16px" }}>
          {posts.map((post, i) => (
            <a
              key={i}
              href={post.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-[0_0_100%] sm:flex-[0_0_50%] lg:flex-[0_0_33.333%] min-w-0 aspect-square overflow-hidden relative group block flex-shrink-0" style={{ paddingLeft: "16px" }}
              aria-label={post.alt}
            >
              <img
                src={transformSupabaseUrl(post.img, 600, 75)}
                srcSet={
                  isManagedStorageUrl(post.img)
                    ? [400, 600, 800].map(w => `${transformSupabaseUrl(post.img, w, 75)} ${w}w`).join(", ")
                    : undefined
                }
                sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
                alt={post.alt}
                width={600}
                height={600}
                className="w-full h-full object-cover"
                loading="lazy"
                decoding="async"
              />
              <div className="absolute inset-0 bg-espresso/0 group-hover:bg-espresso/40 transition-colors duration-300 flex items-center justify-center">
                <Instagram
                  className="text-white opacity-0 group-hover:opacity-100 transition-opacity duration-300"
                  size={28}
                />
              </div>
            </a>
          ))}
        </div>
      </div>
    </div>
  )
}
