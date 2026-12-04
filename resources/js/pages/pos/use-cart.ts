import { useReducer, useMemo, useEffect } from 'react';
import {
  CartItem,
  PackCartItem,
  Product,
  Pack,
  Addon,
  AddonSelection,
  PackVariant,
} from '@/types';
import { toast } from 'sonner';

const CART_STORAGE_KEY = 'cireng-juara-cart';

function loadCartFromStorage(): CartState {
  try {
    const stored = localStorage.getItem(CART_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed?.items) && Array.isArray(parsed?.addons)) {
        // Keranjang lama belum punya lineId pada baris paket
        parsed.items = parsed.items.map((i: any) =>
          'pack' in i && !i.lineId ? { ...i, lineId: newLineId() } : i,
        );
        return parsed;
      }
    }
  } catch (e) {
    console.error('Failed to load cart from localStorage', e);
  }
  return { items: [], addons: [] };
}

function newLineId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function clearCartStorage() {
  try {
    localStorage.removeItem(CART_STORAGE_KEY);
  } catch (e) {
    console.error('Failed to clear cart from localStorage', e);
  }
}

function saveCartToStorage(state: CartState) {
  try {
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    console.error('Failed to save cart to localStorage', e);
  }
}

type CartItemUnion = CartItem | PackCartItem;

export type FreeItemSelection = { product_id: number; quantity: number };

interface CartItemWithFree extends CartItem {
  freeQuantity: number;
  totalQuantity: number;
  freeItems: FreeItemSelection[];
}

interface PackCartItemWithFree extends PackCartItem {
  lineId: string;
  variants: PackVariant[];
  freeQuantity: number;
  totalQuantity: number;
  freeItems: FreeItemSelection[];
}

interface CartState {
  items: (CartItemWithFree | PackCartItemWithFree)[];
  addons: AddonSelection[];
}

type CartAction =
  | { type: 'ADD_PRODUCT'; product: Product }
  | { type: 'ADD_PACK'; pack: Pack; variants: PackVariant[] }
  | { type: 'REMOVE_PRODUCT'; productId: number }
  | { type: 'REMOVE_PACK'; lineId: string }
  | { type: 'SET_QTY_PRODUCT'; productId: number; quantity: number }
  | { type: 'SET_QTY_PACK'; lineId: string; quantity: number }
  | { type: 'SET_PACK_VARIANTS'; lineId: string; variants: PackVariant[] }
  | { type: 'SET_FREE_ITEMS'; freeItems: FreeItemSelection[] }
  | { type: 'ADD_ADDON'; addon: Addon }
  | { type: 'REMOVE_ADDON'; addonId: number }
  | { type: 'SET_ADDON_QUANTITY'; addon: Addon; quantity: number }
  | { type: 'CLEAR' };

function isCartItem(item: CartItemUnion): item is CartItem {
  return 'product' in item;
}

function isPackCartItem(
  item: CartItemUnion,
): item is PackCartItem & { variants: PackVariant[] } {
  return 'pack' in item && 'variants' in item;
}

// Isi paket sama persis (produk & jumlah), urutan tidak berpengaruh
function sameVariants(a: PackVariant[], b: PackVariant[]): boolean {
  const key = (vs: PackVariant[]) =>
    vs
      .filter((v) => v.quantity > 0)
      .map((v) => `${v.product_id}:${v.quantity}`)
      .sort()
      .join('|');
  return key(a) === key(b);
}

// Cek stok untuk SEMUA baris paket sekaligus (beberapa baris bisa memakai
// produk yang sama). Mengembalikan pesan error, atau null kalau cukup.
function checkPackStock(
  items: (CartItemWithFree | PackCartItemWithFree)[],
): string | null {
  const required = new Map<number, { need: number; product: Product }>();
  for (const i of items) {
    if (!isPackCartItem(i)) continue;
    for (const v of i.variants) {
      const product =
        i.pack.pack_items?.find((pi) => pi.product_id === v.product_id)
          ?.product ?? v.product;
      if (!product) continue;
      const prev = required.get(v.product_id);
      required.set(v.product_id, {
        product,
        need: (prev?.need ?? 0) + v.quantity * i.quantity,
      });
    }
  }
  for (const { need, product } of required.values()) {
    if (product.stock < need) {
      return `Stok "${product.name}" tidak mencukupi (butuh ${need}, tersisa ${product.stock})`;
    }
  }
  return null;
}

function getGlobalFreeQuantity(
  items: (CartItemWithFree | PackCartItemWithFree)[],
): number {
  const totalPaidQty = items.reduce((sum, i) => sum + i.quantity, 0);
  return Math.floor(totalPaidQty / 10);
}

function distributeFreeQuantity(
  items: (CartItemWithFree | PackCartItemWithFree)[],
  globalFreeQty: number,
): (CartItemWithFree | PackCartItemWithFree)[] {
  return items.map((i, index) => {
    if (index === 0) {
      return {
        ...i,
        freeQuantity: globalFreeQty,
        totalQuantity: i.quantity + globalFreeQty,
      };
    }
    return { ...i, freeQuantity: 0, totalQuantity: i.quantity };
  });
}

function cartReducer(state: CartState, action: CartAction): CartState {
  let newItems: (CartItemWithFree | PackCartItemWithFree)[];

  switch (action.type) {
    case 'ADD_PRODUCT': {
      const existing = state.items.find(
        (i) => isCartItem(i) && i.product.id === action.product.id,
      );
      if (existing) {
        const newQty = existing.quantity + 1;
        if (newQty > action.product.stock) {
          toast.error(
            `Stok "${action.product.name}" hanya tersisa ${action.product.stock}`,
          );
          return state;
        }
        newItems = state.items.map((i) =>
          isCartItem(i) && i.product.id === action.product.id
            ? { ...i, quantity: newQty }
            : i,
        );
      } else {
        const initialQty = action.product.stock <= 0 ? 0 : 1;
        newItems = [
          ...state.items,
          {
            product: action.product,
            quantity: initialQty,
            freeQuantity: 0,
            totalQuantity: initialQty,
            freeItems: [],
          },
        ];
      }
      const globalFreeQty = getGlobalFreeQuantity(newItems);
      return {
        ...state,
        items: distributeFreeQuantity(newItems, globalFreeQty),
      };
    }

    case 'ADD_PACK': {
      const variants = action.variants || [];
      if (variants.length === 0) {
        toast.error('Silakan pilih varian produk untuk paket ini');
        return state;
      }
      if (
        variants.reduce((s, v) => s + v.quantity, 0) > action.pack.max_items
      ) {
        toast.error(`Maksimal ${action.pack.max_items} item untuk paket ini`);
        return state;
      }

      // Isi sama persis dengan baris yang sudah ada -> tambah jumlah.
      // Isi berbeda -> baris paket baru (varian sendiri).
      const existing = state.items.find(
        (i): i is PackCartItemWithFree =>
          isPackCartItem(i) &&
          i.pack.id === action.pack.id &&
          sameVariants(i.variants, variants),
      );
      if (existing) {
        newItems = state.items.map((i) =>
          i === existing ? { ...i, quantity: i.quantity + 1 } : i,
        );
      } else {
        newItems = [
          ...state.items,
          {
            lineId: newLineId(),
            pack: action.pack,
            quantity: 1,
            variants,
            freeQuantity: 0,
            totalQuantity: 1,
            freeItems: [],
          },
        ];
      }
      const stockError = checkPackStock(newItems);
      if (stockError) {
        toast.error(stockError);
        return state;
      }
      const globalFreeQty = getGlobalFreeQuantity(newItems);
      return {
        ...state,
        items: distributeFreeQuantity(newItems, globalFreeQty),
      };
    }

    case 'REMOVE_PRODUCT': {
      newItems = state.items.filter(
        (i) => !(isCartItem(i) && i.product.id === action.productId),
      );
      const globalFreeQty = getGlobalFreeQuantity(newItems);
      return {
        ...state,
        items: distributeFreeQuantity(newItems, globalFreeQty),
      };
    }

    case 'REMOVE_PACK': {
      newItems = state.items.filter(
        (i) => !(isPackCartItem(i) && i.lineId === action.lineId),
      );
      const globalFreeQty = getGlobalFreeQuantity(newItems);
      return {
        ...state,
        items: distributeFreeQuantity(newItems, globalFreeQty),
      };
    }

    case 'SET_QTY_PRODUCT': {
      if (action.quantity <= 0) {
        newItems = state.items.filter(
          (i) => !(isCartItem(i) && i.product.id === action.productId),
        );
      } else {
        newItems = state.items.map((i) => {
          if (!isCartItem(i) || i.product.id !== action.productId) return i;
          return { ...i, quantity: Math.min(action.quantity, i.product.stock) };
        });
      }
      const globalFreeQty = getGlobalFreeQuantity(newItems);
      return {
        ...state,
        items: distributeFreeQuantity(newItems, globalFreeQty),
      };
    }

    case 'SET_QTY_PACK': {
      if (action.quantity <= 0) {
        newItems = state.items.filter(
          (i) => !(isPackCartItem(i) && i.lineId === action.lineId),
        );
      } else {
        newItems = state.items.map((i) =>
          isPackCartItem(i) && i.lineId === action.lineId
            ? { ...i, quantity: action.quantity }
            : i,
        );
        const stockError = checkPackStock(newItems);
        if (stockError) {
          toast.error(stockError);
          return state;
        }
      }
      const globalFreeQty = getGlobalFreeQuantity(newItems);
      return {
        ...state,
        items: distributeFreeQuantity(newItems, globalFreeQty),
      };
    }

    case 'SET_PACK_VARIANTS': {
      const target = state.items.find(
        (i) => isPackCartItem(i) && i.lineId === action.lineId,
      ) as PackCartItemWithFree | undefined;
      if (!target) return state;
      if (
        action.variants.reduce((s, v) => s + v.quantity, 0) >
        target.pack.max_items
      ) {
        toast.error(`Maksimal ${target.pack.max_items} item untuk paket ini`);
        return state;
      }
      newItems = state.items.map((i) =>
        isPackCartItem(i) && i.lineId === action.lineId
          ? { ...i, variants: action.variants }
          : i,
      );
      const stockError = checkPackStock(newItems);
      if (stockError) {
        toast.error(stockError);
        return state;
      }
      return { ...state, items: newItems };
    }

    case 'SET_FREE_ITEMS': {
      return {
        ...state,
        items: state.items.map((i, index) =>
          index === 0 ? { ...i, freeItems: action.freeItems } : i,
        ),
      };
    }

    case 'ADD_ADDON': {
      const existingIndex = state.addons.findIndex(
        (a) => a.addon.id === action.addon.id,
      );
      if (existingIndex >= 0) {
        // if (state.addons[existingIndex].quantity >= 1) {
        //   toast.error(`Addon "${action.addon.name}" sudah ditambahkan`);
        //   return state;
        // }
        const updated = [...state.addons];
        updated[existingIndex] = {
          ...updated[existingIndex],
          quantity: updated[existingIndex].quantity + 1,
        };
        return { ...state, addons: updated };
      }
      return {
        ...state,
        addons: [...state.addons, { addon: action.addon, quantity: 1 }],
      };
    }

    case 'REMOVE_ADDON': {
      const index = state.addons.findIndex(
        (a) => a.addon.id === action.addonId,
      );
      if (index < 0) return state;

      if (state.addons[index].quantity > 1) {
        const updated = [...state.addons];
        updated[index] = {
          ...updated[index],
          quantity: updated[index].quantity - 1,
        };
        return { ...state, addons: updated };
      }
      return { ...state, addons: state.addons.filter((_, i) => i !== index) };
    }

    case 'SET_ADDON_QUANTITY': {
      if (action.quantity < 0) return state;
      const index = state.addons.findIndex(
        (a) => a.addon.id === action.addon.id,
      );

      if (action.quantity === 0) {
        if (index < 0) return state;
        return { ...state, addons: state.addons.filter((_, i) => i !== index) };
      }

      if (index < 0) {
        return {
          ...state,
          addons: [
            ...state.addons,
            { addon: action.addon, quantity: action.quantity },
          ],
        };
      }
      const updated = [...state.addons];
      updated[index] = { ...updated[index], quantity: action.quantity };
      return { ...state, addons: updated };
    }

    case 'CLEAR':
      return { items: [], addons: [] };

    default:
      return state;
  }
}

export function useCart() {
  const [state, dispatch] = useReducer(
    cartReducer,
    undefined,
    loadCartFromStorage,
  );
  const { items, addons } = state;

  useEffect(() => {
    saveCartToStorage(state);
  }, [state]);

  const subtotal = useMemo(() => {
    let sum = 0;
    for (const item of items) {
      if (isCartItem(item)) {
        sum += parseFloat(item.product.price) * item.quantity;
      } else {
        sum += parseFloat(item.pack.price) * item.quantity;
      }
    }
    for (const addonSel of addons) {
      sum += parseFloat(addonSel.addon.price) * addonSel.quantity;
    }
    return sum;
  }, [items, addons]);

  const totalItems = useMemo(
    () => items.reduce((sum, i) => sum + i.quantity + i.freeQuantity, 0),
    [items],
  );

  const totalFreeItems = useMemo(
    () => items.reduce((sum, i) => sum + i.freeQuantity, 0),
    [items],
  );

  function addProduct(product: Product) {
    dispatch({ type: 'ADD_PRODUCT', product });
  }

  function addPack(pack: Pack, variants: PackVariant[] = []) {
    dispatch({ type: 'ADD_PACK', pack, variants });
  }

  function setPackVariants(lineId: string, variants: PackVariant[]) {
    dispatch({ type: 'SET_PACK_VARIANTS', lineId, variants });
  }

  function setProductQuantity(productId: number, quantity: number) {
    dispatch({ type: 'SET_QTY_PRODUCT', productId, quantity });
  }

  function setPackQuantity(lineId: string, quantity: number) {
    dispatch({ type: 'SET_QTY_PACK', lineId, quantity });
  }

  function setFreeItems(freeItems: FreeItemSelection[]) {
    dispatch({ type: 'SET_FREE_ITEMS', freeItems });
  }

  function addAddon(addon: Addon) {
    dispatch({ type: 'ADD_ADDON', addon });
  }

  function removeAddon(addonId: number) {
    dispatch({ type: 'REMOVE_ADDON', addonId });
  }

  function setAddonQuantity(addon: Addon, quantity: number) {
    dispatch({ type: 'SET_ADDON_QUANTITY', addon, quantity });
  }

  return {
    items,
    addons,
    subtotal,
    totalItems,
    totalFreeItems,
    addProduct,
    addPack,
    removeProduct: (productId: number) =>
      dispatch({ type: 'REMOVE_PRODUCT', productId }),
    removePack: (lineId: string) => dispatch({ type: 'REMOVE_PACK', lineId }),
    setProductQuantity,
    setPackQuantity,
    setPackVariants,
    setFreeItems,
    addAddon,
    removeAddon,
    setAddonQuantity,
    clear: () => {
      dispatch({ type: 'CLEAR' });
      clearCartStorage();
    },
  };
}
