import { useQuery } from '@tanstack/react-query'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { listWarehouses, type Warehouse } from '../api/endpoints/locations'
import { useAuth } from '../auth/auth-context'
import { can, PERMISSIONS } from '../auth/permissions'
import { readStoredWarehouseId, writeStoredWarehouseId } from '../auth/storage'
import { WarehouseContext } from './warehouse-context'

const EMPTY_WAREHOUSES: Warehouse[] = []

export function WarehouseProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth()
  const canReadLocations = can(me?.access, PERMISSIONS.LOCATIONS_READ)
  const [selectedId, setSelectedId] = useState<string | null>(() => readStoredWarehouseId())

  const { data, isLoading } = useQuery({
    queryKey: ['locations', 'warehouses'],
    queryFn: ({ signal }) => listWarehouses(signal),
    enabled: canReadLocations,
    staleTime: 60_000,
  })

  const warehouses = useMemo(() => {
    const all = data?.items ?? EMPTY_WAREHOUSES
    if (!me?.access) return EMPTY_WAREHOUSES
    if (me.access.allWarehouses) return all
    const allowed = new Set(me.access.warehouseIds.map((id) => id.toLowerCase()))
    return all.filter((w) => allowed.has(w.id.toLowerCase()))
  }, [data, me])

  // Derive effective warehouse without syncing state in an effect.
  const activeWarehouse = useMemo(() => {
    if (warehouses.length === 0) return null
    if (selectedId) {
      const match = warehouses.find((w) => w.id === selectedId)
      if (match) return match
    }
    return warehouses.find((w) => w.status === 'ACTIVE') ?? warehouses[0] ?? null
  }, [warehouses, selectedId])

  const setActiveWarehouseId = useCallback((id: string) => {
    setSelectedId(id)
    writeStoredWarehouseId(id)
  }, [])

  const value = useMemo(
    () => ({
      warehouses,
      activeWarehouseId: activeWarehouse?.id ?? null,
      activeWarehouse,
      setActiveWarehouseId,
      isLoading: canReadLocations && isLoading,
      canReadLocations,
    }),
    [warehouses, activeWarehouse, setActiveWarehouseId, canReadLocations, isLoading],
  )

  return <WarehouseContext.Provider value={value}>{children}</WarehouseContext.Provider>
}
