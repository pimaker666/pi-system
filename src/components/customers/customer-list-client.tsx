'use client'

import { useMemo, useState } from 'react'
import { CustomerFilters } from './customer-filters'
import {
  CustomerTable,
  type CustomerCollaboratorMap,
  type CustomerOrderStatsMap,
  type CustomerRow,
  type CustomerSortDirection,
  type CustomerSortField,
} from './customer-table'
import type { CustomerCommissionTag, CustomerGroup } from '@/types'
import type { OwnerOption } from '@/components/shared/owner-filter'

interface Props {
  customers: CustomerRow[]
  groups: CustomerGroup[]
  countries: string[]
  owners: OwnerOption[]
  transferOwners: OwnerOption[]
  isAdmin: boolean
  q: string
  group: string[]
  country: string[]
  owner: string[]
  amountMin: string
  amountMax: string
  lastOrderFrom: string
  lastOrderTo: string
  stats: CustomerOrderStatsMap
  customerTags: CustomerCommissionTag[]
  sortBy: CustomerSortField
  sortDirection: CustomerSortDirection
  currentUserId?: string
  collaboratorsByCustomer?: CustomerCollaboratorMap
}

export function CustomerListClient({
  customers,
  groups,
  countries,
  owners,
  transferOwners,
  isAdmin,
  q,
  group,
  country,
  owner,
  amountMin,
  amountMax,
  lastOrderFrom,
  lastOrderTo,
  stats,
  customerTags,
  sortBy,
  sortDirection,
  currentUserId,
  collaboratorsByCustomer = {},
}: Props) {
  const [exchangeRate, setExchangeRate] = useState('')
  const usdCnyRate = useMemo(() => {
    const value = Number(exchangeRate)
    return Number.isFinite(value) && value > 0 ? value : null
  }, [exchangeRate])

  return (
    <>
      <CustomerFilters
        groups={groups}
        countries={countries}
        owners={owners}
        isAdmin={isAdmin}
        q={q}
        group={group}
        country={country}
        owner={owner}
        amountMin={amountMin}
        amountMax={amountMax}
        lastOrderFrom={lastOrderFrom}
        lastOrderTo={lastOrderTo}
        exchangeRate={exchangeRate}
        onExchangeRateChange={setExchangeRate}
      />
      <CustomerTable
        customers={customers}
        groups={groups}
        owners={owners}
        transferOwners={transferOwners}
        isAdmin={isAdmin}
        stats={stats}
        customerTags={customerTags}
        sortBy={sortBy}
        sortDirection={sortDirection}
        usdCnyRate={usdCnyRate}
        currentUserId={currentUserId}
        collaboratorsByCustomer={collaboratorsByCustomer}
      />
    </>
  )
}
