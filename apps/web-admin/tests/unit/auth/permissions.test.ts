import { describe, expect, it } from 'vitest'
import { can, PERMISSIONS } from '../../../src/auth/permissions'

describe('can()', () => {
  it('returns false when access is missing or permission is absent', () => {
    expect(can(null, PERMISSIONS.LOCATIONS_READ)).toBe(false)
    expect(
      can(
        { permissions: [PERMISSIONS.CATALOG_READ], allWarehouses: false, warehouseIds: [] },
        PERMISSIONS.LOCATIONS_READ,
      ),
    ).toBe(false)
  })

  it('allows global permissions without warehouseId', () => {
    const access = {
      permissions: [PERMISSIONS.CATALOG_MANAGE],
      allWarehouses: false,
      warehouseIds: [],
    }
    expect(can(access, PERMISSIONS.CATALOG_MANAGE)).toBe(true)
  })

  it('checks warehouseId case-insensitively when not allWarehouses', () => {
    const access = {
      permissions: [PERMISSIONS.LOCATIONS_MANAGE],
      allWarehouses: false,
      warehouseIds: ['00000000-0000-0000-0000-0000000000ab'],
    }
    expect(can(access, PERMISSIONS.LOCATIONS_MANAGE, '00000000-0000-0000-0000-0000000000AB')).toBe(
      true,
    )
    expect(can(access, PERMISSIONS.LOCATIONS_MANAGE, '00000000-0000-0000-0000-0000000000cd')).toBe(
      false,
    )
  })

  it('allows any warehouse when allWarehouses is true', () => {
    const access = {
      permissions: [PERMISSIONS.LOCATIONS_MANAGE],
      allWarehouses: true,
      warehouseIds: [],
    }
    expect(can(access, PERMISSIONS.LOCATIONS_MANAGE, 'any-warehouse-id')).toBe(true)
  })
})
