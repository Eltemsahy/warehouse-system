import { createContext, useContext } from 'react'
import type { Warehouse } from '../api/endpoints/locations'

export interface WarehouseContextValue {
  warehouses: Warehouse[]
  activeWarehouseId: string | null
  activeWarehouse: Warehouse | null
  setActiveWarehouseId: (id: string) => void
  isLoading: boolean
  canReadLocations: boolean
}

export const WarehouseContext = createContext<WarehouseContextValue | null>(null)

export function useWarehouse(): WarehouseContextValue {
  const ctx = useContext(WarehouseContext)
  if (!ctx) throw new Error('useWarehouse must be used inside WarehouseProvider')
  return ctx
}
