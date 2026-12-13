const phrases = [
  'Pastelería Artesanal',
  'Hecho a mano, con pasión',
  '100% artesanal, hecho a mano',
];

export default function MarqueeBand() {
  return (
    <div aria-hidden="true" className="marquee-band h-14 overflow-hidden bg-espresso text-cream">
      <div className="marquee-track flex h-full w-max">
        {[0, 1].map(copy => (
          <div key={copy} className="marquee-copy flex h-full shrink-0 items-center">
            {[0, 1].map(repeat => phrases.map((phrase, index) => (
              <span key={`${repeat}-${phrase}`} className="inline-flex shrink-0 items-center gap-8 pr-8 whitespace-nowrap">
                <span className={index === 1 ? 'font-script text-2xl text-blush' : 'font-body text-sm font-semibold'}>{phrase}</span>
                <span className="text-xs text-gold-accent">✦</span>
              </span>
            )))}
          </div>
        ))}
      </div>
      <div className="marquee-static hidden h-full items-center justify-center font-script text-2xl text-blush">
        Hecho a mano, con pasión
      </div>
    </div>
  );
}