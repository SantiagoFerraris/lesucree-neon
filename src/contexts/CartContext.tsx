import { createContext, useContext, useState, useEffect, ReactNode, useCallback, useRef } from 'react';
import { z } from 'zod';

export interface CartItem {
  productId: string;
  productName: string;
  variantId?: string;
  variantLabel?: string;
  price: number;
  quantity: number;
  imageUrl?: string;
  isCustomizable?: boolean;
}

interface CartContextType {
  items: CartItem[];
  addToCart: (item: Omit<CartItem, 'quantity'>, quantity?: number) => void;
  removeFromCart: (productId: string, variantId?: string) => void;
  updateQuantity: (productId: string, variantId: string | undefined, quantity: number) => void;
  clearCart: () => void;
  getCartTotal: () => number;
  getCartCount: () => number;
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
}

const CartContext = createContext<CartContextType | null>(null);

const STORAGE_KEY = 'lesucree-cart';
const MAX_CART_LINES = 50;

const cartItemSchema = z.object({
  productId: z.string().uuid(),
  productName: z.string().max(200),
  price: z.number().finite().min(0),
  quantity: z.number().int().min(1).max(100),
  variantId: z.string().uuid().optional(),
  variantLabel: z.string().optional(),
  imageUrl: z.string().optional(),
  isCustomizable: z.boolean().optional(),
});

function parseCart(stored: string | null): CartItem[] {
  try {
    const data: unknown = stored ? JSON.parse(stored) : [];
    if (!Array.isArray(data)) return [];
    const validItems: CartItem[] = [];
    for (const item of data) {
      const parsed = cartItemSchema.safeParse(item);
      if (parsed.success) validItems.push(parsed.data as CartItem);
      if (validItems.length === MAX_CART_LINES) break;
    }
    return validItems;
  } catch { return []; }
}

function loadCart(): CartItem[] {
  try {
    return parseCart(localStorage.getItem(STORAGE_KEY));
  } catch { return []; }
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>(loadCart);
  const [isOpen, setIsOpen] = useState(false);
  const lastStoredCart = useRef<string | null>(null);

  useEffect(() => {
    const serialized = JSON.stringify(items);
    if (lastStoredCart.current === serialized) return;
    try {
      localStorage.setItem(STORAGE_KEY, serialized);
      lastStoredCart.current = serialized;
    } catch { /* Keep the in-memory cart usable when storage is unavailable. */ }
  }, [items]);

  useEffect(() => {
    const syncCart = (event: StorageEvent) => {
      try {
        if (event.storageArea !== localStorage || (event.key !== STORAGE_KEY && event.key !== null)) return;
        const nextItems = parseCart(event.key === null ? null : event.newValue);
        // Do not echo received changes back to other tabs.
        lastStoredCart.current = JSON.stringify(nextItems);
        setItems(nextItems);
      } catch { /* Storage can be inaccessible in private browsing. */ }
    };
    window.addEventListener('storage', syncCart);
    return () => window.removeEventListener('storage', syncCart);
  }, []);

  const addToCart = useCallback((item: Omit<CartItem, 'quantity'>, quantity = 1) => {
    setItems(prev => {
      const idx = prev.findIndex(i => i.productId === item.productId && i.variantId === item.variantId);
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = { ...updated[idx], quantity: updated[idx].quantity + quantity };
        return updated;
      }
      if (prev.length >= MAX_CART_LINES) return prev;
      return [...prev, { ...item, quantity }];
    });
  }, []);

  const removeFromCart = useCallback((productId: string, variantId?: string) => {
    setItems(prev => prev.filter(i => !(i.productId === productId && i.variantId === variantId)));
  }, []);

  const updateQuantity = useCallback((productId: string, variantId: string | undefined, quantity: number) => {
    if (quantity <= 0) {
      removeFromCart(productId, variantId);
      return;
    }
    setItems(prev => prev.map(i =>
      i.productId === productId && i.variantId === variantId ? { ...i, quantity } : i
    ));
  }, [removeFromCart]);

  const clearCart = useCallback(() => setItems([]), []);

  const getCartTotal = useCallback(() => items.reduce((sum, i) => sum + i.price * i.quantity, 0), [items]);
  const getCartCount = useCallback(() => items.reduce((sum, i) => sum + i.quantity, 0), [items]);

  return (
    <CartContext.Provider value={{ items, addToCart, removeFromCart, updateQuantity, clearCart, getCartTotal, getCartCount, isOpen, setIsOpen }}>
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used within CartProvider');
  return ctx;
}
