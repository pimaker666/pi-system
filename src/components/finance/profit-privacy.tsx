'use client'

import { createContext, useContext, type ReactNode } from 'react'

/** 利润核算页默认隐藏敏感数据，由页面右上角小眼睛切换。 */
const ProfitPrivacyContext = createContext(true)

export function ProfitPrivacyProvider({
  hidden,
  children,
}: {
  hidden: boolean
  children: ReactNode
}) {
  return (
    <ProfitPrivacyContext.Provider value={hidden}>{children}</ProfitPrivacyContext.Provider>
  )
}

export function useProfitHidden() {
  return useContext(ProfitPrivacyContext)
}

export const PROFIT_MASK_MONEY = '¥ ••••••'
export const PROFIT_MASK_PERCENT = '•••%'
export const PROFIT_MASK_COUNT = '••'

export function maskMoneyText(hidden: boolean, text: string) {
  return hidden ? PROFIT_MASK_MONEY : text
}

export function maskPercentText(hidden: boolean, text: string) {
  return hidden ? PROFIT_MASK_PERCENT : text
}

export function maskCountText(hidden: boolean, text: string | number) {
  return hidden ? PROFIT_MASK_COUNT : String(text)
}
