import { useState, useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Menu, X, ShoppingBag } from 'lucide-react';
import { useCart } from '@/contexts/CartContext';
import logoImg from '@/assets/logo_lesucree.png';

const links = [
  { to: '/', label: 'Inicio' },
  { to: '/catalogo', label: 'Catálogo' },
  { to: '/historia', label: 'Historia' },
  { to: '/contacto', label: 'Contacto' },
];

export default function Navbar() {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const { pathname } = useLocation();
  const { getCartCount, setIsOpen } = useCart();
  const count = getCartCount();
  const previousCount = useRef(count);
  const [cartBump, setCartBump] = useState(0);

  useEffect(() => {
    if (count > previousCount.current) setCartBump(value => value + 1);
    previousCount.current = count;
  }, [count]);

  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 10);
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  // Scroll to top on route change
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [pathname]);

  return (
    <>
      <nav className={`fixed top-0 left-0 right-0 z-50 h-[72px] md:h-[72px] flex items-center bg-cream/95 backdrop-blur-[10px] transition-shadow duration-300 ${scrolled ? 'shadow-sm' : ''}`}>
        <div className="container flex items-center justify-between">
          <Link to="/" className="flex items-center">
            <img src={logoImg} alt="Le Sucrée Pastelería" className="h-10 w-auto sm:h-12 rounded-full mix-blend-multiply" width={48} height={48} />
          </Link>

          {/* Desktop links */}
          <div className="hidden md:flex items-center gap-8">
            {links.map(l => (
              <Link
                key={l.to}
                to={l.to}
                className={`nav-link focus-visible:ring-2 focus-visible:ring-dusty-pink focus-visible:outline-none rounded ${pathname === l.to ? 'nav-link-active text-dusty-pink-deep' : ''}`}
              >
                {l.label}
              </Link>
            ))}
            <button
              onClick={() => setIsOpen(true)}
              className="relative p-2 text-espresso hover:text-dusty-pink transition-colors focus-visible:ring-2 focus-visible:ring-dusty-pink focus-visible:outline-none rounded"
              aria-label="Carrito de pedidos"
            >
              <ShoppingBag key={cartBump} size={20} className={cartBump > 0 ? 'motion-safe:animate-[cartCountBump_400ms_var(--motion-ease)]' : undefined} />
              {count > 0 && (
                <span className="absolute -top-0.5 -right-0.5 w-4.5 h-4.5 min-w-[18px] rounded-full bg-dusty-pink-deep text-white text-[10px] font-bold flex items-center justify-center leading-none">
                  {count}
                </span>
              )}
            </button>
          </div>

          {/* Mobile toggle + cart */}
          <div className="md:hidden flex items-center gap-2">
            <button
              onClick={() => setIsOpen(true)}
              className="relative p-2 text-espresso active:scale-95 transition-transform"
              aria-label="Carrito de pedidos"
            >
              <ShoppingBag key={cartBump} size={22} className={cartBump > 0 ? 'motion-safe:animate-[cartCountBump_400ms_var(--motion-ease)]' : undefined} />
              {count > 0 && (
                <span className="absolute -top-0.5 -right-0.5 w-4.5 h-4.5 min-w-[18px] rounded-full bg-dusty-pink-deep text-white text-[10px] font-bold flex items-center justify-center leading-none">
                  {count}
                </span>
              )}
            </button>
            <button
              onClick={() => setOpen(!open)}
              className="p-2 text-espresso active:scale-95 transition-transform focus-visible:ring-2 focus-visible:ring-dusty-pink focus-visible:outline-none rounded"
              aria-label="Menú"
            >
              {open ? <X size={24} /> : <Menu size={24} />}
            </button>
          </div>
        </div>
      </nav>

      {/* Mobile overlay */}
      {open && (
        <div className="fixed inset-x-0 top-[72px] bottom-0 z-[60] bg-cream md:hidden animate-fade-in">
          <div className="flex h-full flex-col items-center justify-center gap-8">
            {links.map(l => (
              <Link
                key={l.to}
                to={l.to}
                onClick={() => setOpen(false)}
                className={`nav-link text-xl ${pathname === l.to ? 'nav-link-active' : ''}`}
              >
                {l.label}
              </Link>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
