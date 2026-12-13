import { useEffect, useRef, useState } from 'react';

export function useScrollReveal(threshold = 0.2) {
  const ref = useRef<HTMLDivElement>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const showImmediately = () => {
      if (reducedMotion.matches) {
        setIsVisible(true);
        el.dataset.revealed = 'true';
      }
    };
    showImmediately();
    reducedMotion.addEventListener('change', showImmediately);
    // Decorative motion can start as soon as the section enters view,
    // without changing the legacy threshold-driven isVisible contract.
    const motionObserver = el.hasAttribute('data-motion-section')
      ? new IntersectionObserver(([entry]) => {
          if (entry.isIntersecting) {
            el.dataset.revealed = 'true';
            motionObserver?.disconnect();
          }
        }, { threshold: 0 })
      : null;
    motionObserver?.observe(el);
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setIsVisible(true);
          observer.unobserve(el);
        }
      },
      { threshold }
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      motionObserver?.disconnect();
      reducedMotion.removeEventListener('change', showImmediately);
    };
  }, [threshold]);

  return { ref, isVisible };
}
