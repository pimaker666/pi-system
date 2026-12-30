'use client'

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type {
  PiLineItem,
  PiCharges,
  CurrencyCode,
  Product,
  Customer,
  ProformaInvoiceWithItems,
} from '@/types'

/** Generate a unique id for a cart line. */
function newLineId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `line-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface PiCartState {
  items: PiLineItem[]
  charges: PiCharges
  currency: CurrencyCode
  /** 账户公司设置的开具 PI 币种；空车时用它锁定 PI 币种。 */
  preferredCurrency: CurrencyCode
  notes: string
  customer: Customer | null
  terms: string
  /** Transport method + lead time, e.g. "Sea Transportation, 22~40 Days". */
  shippingMethod: string
  /** Whether this PI includes the SPECIFICATION column. */
  showSpecification: boolean
  /** Whether this PI includes the 克重 (weight) column. Default off. */
  showWeight: boolean
  addProduct: (product: Product, quantity?: number | null) => void
  removeLine: (lineId: string) => void
  reorderItem: (from: number, to: number) => void
  setQuantity: (lineId: string, quantity: number | null) => void
  setUnitPrice: (lineId: string, unitPrice: number | null) => void
  setAllQuantity: (quantity: number | null) => void
  setAllUnitPrice: (unitPrice: number | null) => void
  setName: (lineId: string, name: string) => void
  setDescription: (lineId: string, description: string) => void
  setImage: (lineId: string, imageUrl: string | null) => void
  setRemarkImage: (lineId: string, remarkImageUrl: string | null) => void
  setSpecification: (lineId: string, specification: string | null) => void
  /** After the replaced image was auto-saved as a new product, bind this line to it. */
  linkLineToProduct: (lineId: string, productId: string, sku: string) => void
  setCharges: (charges: Partial<PiCharges>) => void
  setPreferredCurrency: (currency: CurrencyCode) => void
  setNotes: (notes: string) => void
  setCustomer: (customer: Customer | null) => void
  setTerms: (terms: string) => void
  setShippingMethod: (shippingMethod: string) => void
  setShowSpecification: (show: boolean) => void
  setShowWeight: (show: boolean) => void
  hydrateFromPi: (pi: ProformaInvoiceWithItems) => void
  has: (productId: string) => boolean
  countOf: (productId: string) => number
  reset: () => void
}

const defaultCharges: PiCharges = {
  tax_rate: 0,
  shipping_fee: 0,
  discount: 0,
}

export const usePiCartStore = create<PiCartState>()(
  persist(
    (set, get) => ({
      items: [],
      charges: defaultCharges,
      currency: 'USD',
      preferredCurrency: 'USD',
      notes: '',
      customer: null,
      terms: '',
      shippingMethod: '',
      showSpecification: true,
      showWeight: false,

      addProduct: (product) =>
        set((state) => {
          // 一张 PI 只有一种币种：空车时按账户配置的 PI 币种锁定，
          // 非空车沿用当前 PI 币种。产品自身的币种只用于展示产品库价格，
          // 不限制能否加入，也不作为该行单价的币种。
          const currency = state.items.length === 0 ? state.preferredCurrency : state.currency
          const nextItem: PiLineItem = {
            line_id: newLineId(),
            product_id: product.id,
            sku: product.sku,
            name: product.name,
            description: null,
            image_url: product.image_url,
            remark_image_url: null,
            specification: product.specification ?? null,
            weight_g: product.weight_g ?? null,
            unit: product.unit,
            unit_price: null,
            currency,
            quantity: null,
          }
          return { items: [...state.items, nextItem], currency }
        }),

      removeLine: (lineId) =>
        set((state) => {
          const items = state.items.filter((i) => i.line_id !== lineId)
          const currency = items.length === 0 ? state.preferredCurrency : state.currency
          return { items, currency }
        }),

      reorderItem: (from, to) =>
        set((state) => {
          const n = state.items.length
          if (
            from === to ||
            from < 0 ||
            to < 0 ||
            from >= n ||
            to >= n
          ) {
            return state
          }
          const items = [...state.items]
          const [moved] = items.splice(from, 1)
          items.splice(to, 0, moved)
          return { items }
        }),

      setQuantity: (lineId, quantity) =>
        set((state) => ({
          items: state.items.map((i) =>
            i.line_id === lineId
              ? {
                  ...i,
                  quantity:
                    quantity === null || Number.isNaN(quantity)
                      ? null
                      : Math.max(1, Math.floor(quantity)),
                }
              : i,
          ),
        })),

      setUnitPrice: (lineId, unitPrice) =>
        set((state) => ({
          items: state.items.map((i) =>
            i.line_id === lineId
              ? {
                  ...i,
                  unit_price:
                    unitPrice === null || Number.isNaN(unitPrice)
                      ? null
                      : Math.max(0, unitPrice),
                }
              : i,
          ),
        })),

      setAllQuantity: (quantity) =>
        set((state) => {
          const normalized =
            quantity === null || Number.isNaN(quantity)
              ? null
              : Math.max(1, Math.floor(quantity))
          return { items: state.items.map((i) => ({ ...i, quantity: normalized })) }
        }),

      setAllUnitPrice: (unitPrice) =>
        set((state) => {
          const normalized =
            unitPrice === null || Number.isNaN(unitPrice)
              ? null
              : Math.max(0, unitPrice)
          return { items: state.items.map((i) => ({ ...i, unit_price: normalized })) }
        }),

      setName: (lineId, name) =>
        set((state) => ({
          items: state.items.map((i) =>
            i.line_id === lineId ? { ...i, name } : i,
          ),
        })),

      setDescription: (lineId, description) =>
        set((state) => ({
          items: state.items.map((i) =>
            i.line_id === lineId ? { ...i, description } : i,
          ),
        })),

      setImage: (lineId, imageUrl) =>
        set((state) => ({
          items: state.items.map((i) =>
            i.line_id === lineId ? { ...i, image_url: imageUrl } : i,
          ),
        })),

      setRemarkImage: (lineId, remarkImageUrl) =>
        set((state) => ({
          items: state.items.map((i) =>
            i.line_id === lineId
              ? { ...i, remark_image_url: remarkImageUrl }
              : i,
          ),
        })),

      setSpecification: (lineId, specification) =>
        set((state) => ({
          items: state.items.map((i) =>
            i.line_id === lineId ? { ...i, specification } : i,
          ),
        })),

      linkLineToProduct: (lineId, productId, sku) =>
        set((state) => ({
          items: state.items.map((i) =>
            i.line_id === lineId
              ? { ...i, product_id: productId, sku, auto_saved_product: true }
              : i,
          ),
        })),

      setCharges: (charges) =>
        set((state) => ({ charges: { ...state.charges, ...charges } })),

      setPreferredCurrency: (currency) => set({ preferredCurrency: currency }),

      setNotes: (notes) => set({ notes }),

      setCustomer: (customer) => set({ customer }),

      setTerms: (terms) => set({ terms }),

      setShippingMethod: (shippingMethod) => set({ shippingMethod }),

      setShowSpecification: (show) => set({ showSpecification: show }),

      setShowWeight: (show) => set({ showWeight: show }),

      hydrateFromPi: (pi) =>
        set(() => {
          const items: PiLineItem[] = [...pi.pi_items]
            .sort((a, b) => a.sort_order - b.sort_order)
            .map((it) => ({
              line_id: newLineId(),
              // Deleted products keep null product_id.
              product_id: it.product_id ?? null,
              sku: it.sku,
              name: it.name,
              description: it.description,
              image_url: it.image_url,
              remark_image_url: it.remark_image_url ?? null,
              specification: it.specification ?? null,
              weight_g: it.weight_g ?? null,
              unit: it.unit,
              unit_price: it.unit_price,
              currency: pi.currency,
              quantity: it.quantity,
            }))

          const customer: Customer | null = pi.customer_snapshot
            ? {
                id: pi.customer_id ?? '',
                name: pi.customer_snapshot.name,
                company: pi.customer_snapshot.company,
                email: pi.customer_snapshot.email,
                phone: pi.customer_snapshot.phone,
                address: pi.customer_snapshot.address,
                city: pi.customer_snapshot.city ?? null,
                state: pi.customer_snapshot.state ?? null,
                postal_code: pi.customer_snapshot.postal_code ?? null,
                country: pi.customer_snapshot.country,
                contact_person: pi.customer_snapshot.contact_person,
                brand_name: null,
                logo_url: null,
                logo_urls: [],
                remarks: null,
                group_id: null,
                acquisition_shop_id: null,
                tag_color: pi.customer_snapshot.tag_color ?? null,
                created_by: null,
                pool_status: 'private',
                public_released_at: null,
                public_released_by: null,
                public_release_source: null,
                public_released_from_user_id: null,
                public_released_from_name: null,
                public_release_reason: null,
                created_at: '',
                updated_at: '',
                deleted_at: null,
                deleted_by: null,
                merged_into_id: null,
                merged_at: null,
                merged_by: null,
              }
            : null

          return {
            items,
            charges: {
              tax_rate: pi.tax_rate,
              shipping_fee: pi.shipping_fee,
              discount: pi.discount,
            },
            currency: pi.currency,
            notes: pi.notes ?? '',
            terms: pi.terms ?? '',
            shippingMethod: pi.shipping_method ?? '',
            showSpecification: pi.show_specification ?? true,
            showWeight: pi.show_weight ?? false,
            customer,
          }
        }),

      has: (productId) => get().items.some((i) => i.product_id === productId),

      countOf: (productId) =>
        get().items.filter((i) => i.product_id === productId).length,

      reset: () =>
        set((state) => ({
          items: [],
          charges: defaultCharges,
          currency: state.preferredCurrency,
          notes: '',
          customer: null,
          terms: '',
          shippingMethod: '',
          showSpecification: true,
          showWeight: false,
        })),
    }),
    {
      name: 'pi-cart',
      version: 3,
      // v1 carts (before duplicate-line support) lack line_id and may hold
      // synthetic "clone-*" product ids; patch them so the UI keys stay stable.
      // v2 carts could mix line currencies (one PI has a single currency),
      // so normalize every persisted line to the cart currency.
      migrate: (persisted) => {
        const state = persisted as Partial<PiCartState> | undefined
        if (state?.items) {
          state.items = state.items.map((i) => ({
            ...i,
            line_id: i.line_id ?? newLineId(),
            product_id:
              i.product_id && UUID_RE.test(i.product_id) ? i.product_id : null,
            currency: state.currency ?? i.currency ?? 'USD',
          }))
        }
        return state as PiCartState
      },
    },
  ),
)
