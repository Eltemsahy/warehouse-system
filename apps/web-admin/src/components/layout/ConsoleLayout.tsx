import {
  ArrowLeftRight,
  Box,
  Building2,
  ChevronDown,
  ClipboardCheck,
  ClipboardList,
  FolderTree,
  KeyRound,
  Layers,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  Package,
  PackageCheck,
  PackagePlus,
  RefreshCw,
  ScanBarcode,
  ScrollText,
  Shield,
  SlidersHorizontal,
  Truck,
  UserCog,
  Users,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState, type ComponentType } from 'react'
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS, type PermissionCode } from '../../auth/permissions'
import { ChangePasswordModal } from '../../features/auth/ChangePasswordModal'
import { ThemeToggle } from '../../theme/ThemeToggle'
import { BrandMark } from '../ui/BrandMark'
import { useWarehouse } from '../../warehouse/warehouse-context'

interface NavItem {
  to: string
  label: string
  icon: ComponentType<{ className?: string }>
  end?: boolean
  permission?: PermissionCode
}

interface NavGroup {
  title: string
  items: NavItem[]
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: 'Workspace',
    items: [{ to: '/app', label: 'Overview', icon: LayoutDashboard, end: true }],
  },
  {
    title: 'Inbound',
    items: [
      {
        to: '/app/inbound/orders',
        label: 'Purchase orders',
        icon: PackagePlus,
        permission: PERMISSIONS.INBOUND_READ,
      },
      {
        to: '/app/inbound/asns',
        label: 'ASNs',
        icon: ClipboardList,
        permission: PERMISSIONS.INBOUND_READ,
      },
    ],
  },
  {
    title: 'Outbound',
    items: [
      {
        to: '/app/outbound/orders',
        label: 'Orders',
        icon: PackageCheck,
        permission: PERMISSIONS.OUTBOUND_READ,
      },
      {
        to: '/app/outbound/waves',
        label: 'Pick waves',
        icon: Layers,
        permission: PERMISSIONS.OUTBOUND_READ,
      },
      {
        to: '/app/outbound/carton-types',
        label: 'Carton types',
        icon: Box,
        permission: PERMISSIONS.OUTBOUND_READ,
      },
    ],
  },
  {
    title: 'Inventory',
    items: [
      {
        to: '/app/inventory',
        label: 'Stock & movements',
        icon: ArrowLeftRight,
        end: true,
        permission: PERMISSIONS.INVENTORY_READ,
      },
      {
        to: '/app/inventory/cycle-counts',
        label: 'Cycle counts',
        icon: ClipboardCheck,
        permission: PERMISSIONS.INVENTORY_READ,
      },
      {
        to: '/app/inventory/replenishment',
        label: 'Replenishment',
        icon: RefreshCw,
        permission: PERMISSIONS.INVENTORY_READ,
      },
    ],
  },
  {
    title: 'Locations',
    items: [
      {
        to: '/app/locations/warehouses',
        label: 'Warehouses',
        icon: Building2,
        permission: PERMISSIONS.LOCATIONS_READ,
      },
      {
        to: '/app/locations/zones',
        label: 'Zones',
        icon: Layers,
        permission: PERMISSIONS.LOCATIONS_READ,
      },
      {
        to: '/app/locations/bins',
        label: 'Storage locations',
        icon: MapPin,
        permission: PERMISSIONS.LOCATIONS_READ,
      },
      {
        to: '/app/locations/reference',
        label: 'Types & classes',
        icon: SlidersHorizontal,
        permission: PERMISSIONS.LOCATIONS_READ,
      },
    ],
  },
  {
    title: 'Catalog',
    items: [
      {
        to: '/app/catalog/items',
        label: 'Items',
        icon: Package,
        permission: PERMISSIONS.CATALOG_READ,
      },
      {
        to: '/app/catalog/scan',
        label: 'Barcode lookup',
        icon: ScanBarcode,
        permission: PERMISSIONS.CATALOG_READ,
      },
      {
        to: '/app/catalog/categories',
        label: 'Categories & UoMs',
        icon: FolderTree,
        permission: PERMISSIONS.CATALOG_READ,
      },
      {
        to: '/app/catalog/suppliers',
        label: 'Suppliers',
        icon: Truck,
        permission: PERMISSIONS.CATALOG_READ,
      },
      {
        to: '/app/catalog/customers',
        label: 'Customers',
        icon: Users,
        permission: PERMISSIONS.CATALOG_READ,
      },
    ],
  },
  {
    title: 'Administration',
    items: [
      {
        to: '/app/admin/users',
        label: 'Users',
        icon: UserCog,
        permission: PERMISSIONS.IDENTITY_USERS_READ,
      },
      {
        to: '/app/admin/roles',
        label: 'Roles & permissions',
        icon: Shield,
        permission: PERMISSIONS.IDENTITY_USERS_READ,
      },
      {
        to: '/app/admin/audit',
        label: 'Audit trail',
        icon: ScrollText,
        permission: PERMISSIONS.AUDIT_READ,
      },
    ],
  },
]

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'U'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
}

export function ConsoleLayout() {
  const { me, logout } = useAuth()
  const { warehouses, activeWarehouse, activeWarehouseId, setActiveWarehouseId, canReadLocations } =
    useWarehouse()
  const navigate = useNavigate()

  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [userMenuOpen, setUserMenuOpen] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false)
      }
    }
    if (userMenuOpen) {
      document.addEventListener('mousedown', handleOutside)
      return () => document.removeEventListener('mousedown', handleOutside)
    }
  }, [userMenuOpen])

  const visibleGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.permission || can(me?.access, item.permission)),
  })).filter((group) => group.items.length > 0)

  async function handleLogout() {
    setUserMenuOpen(false)
    await logout()
    navigate('/login', { replace: true })
  }

  const sidebarContent = (
    <>
      <nav aria-label="Primary navigation" className="flex flex-1 flex-col gap-5 overflow-y-auto px-4 py-5">
        {visibleGroups.map((group) => (
          <div key={group.title}>
            <p className="mb-2 px-3 text-[10px] font-bold tracking-[0.14em] text-rail-sage/75 uppercase">
              {group.title}
            </p>
            <ul className="space-y-1">
              {group.items.map((item) => {
                const Icon = item.icon
                return (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.end}
                      onClick={() => setMobileNavOpen(false)}
                      className={({ isActive }) =>
                        `relative flex min-h-10 items-center gap-3 rounded-lg border px-3 text-sm font-medium no-underline transition-colors duration-120 ${
                          isActive
                            ? 'border-rail-border bg-rail-container text-white shadow-[inset_3px_0_0_#B84B31]'
                            : 'border-transparent text-rail-sage/90 hover:bg-rail-container/70 hover:text-white'
                        }`
                      }
                    >
                      <Icon className="size-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{item.label}</span>
                    </NavLink>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="border-t border-rail-border px-5 py-4">
        <div className="flex items-center gap-3">
          <span className="grid size-8 shrink-0 place-items-center rounded-full border border-rail-border bg-rail-container font-display text-xs font-bold text-rail-sage">
            {initialsOf(me?.user.displayName ?? me?.user.username ?? 'U')}
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-white">
              {me?.user.displayName ?? me?.user.username}
            </p>
            <p className="truncate font-mono text-[11px] text-rail-sage/80">
              {activeWarehouse ? activeWarehouse.code : 'No site'}
            </p>
          </div>
        </div>
      </div>
    </>
  )

  return (
    <div className="flex min-h-screen bg-paper text-ink">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-green focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
      >
        Skip to main content
      </a>

      {/* Persistent Deep Forest-Green Desktop Rail */}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-rail-border bg-rail text-white lg:flex">
        <Link
          to="/app"
          className="flex h-16 items-center gap-3 border-b border-rail-border/80 px-5 no-underline"
        >
          <BrandMark size="md" />
          <div className="flex flex-col">
            <span className="font-display text-lg font-extrabold leading-tight tracking-[-0.03em] text-white">
              cargo<span className="text-orange">.</span>
            </span>
            <span className="font-mono text-[10px] font-medium tracking-[0.08em] text-rail-sage/80">
              WMS · CONSOLE
            </span>
          </div>
        </Link>
        {sidebarContent}
      </aside>

      {/* Mobile sidebar drawer */}
      {mobileNavOpen ? (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-rail/55 backdrop-blur-[2px]"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 flex w-72 max-w-[82vw] flex-col border-r border-rail-border bg-rail text-white shadow-2xl">
            <div className="flex h-16 items-center justify-between border-b border-rail-border px-4">
              <Link
                to="/app"
                onClick={() => setMobileNavOpen(false)}
                className="flex items-center gap-2.5 no-underline"
              >
                <BrandMark size="md" />
                <span className="font-display text-lg font-extrabold text-white">
                  cargo<span className="text-orange">.</span>
                </span>
              </Link>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation menu"
                className="grid size-9 cursor-pointer place-items-center rounded-md text-rail-sage hover:bg-rail-container hover:text-white"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
            {sidebarContent}
          </aside>
        </div>
      ) : null}

      {/* Main Workspace Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Frosted Warm-Paper Topbar */}
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-line bg-paper/85 px-4 backdrop-blur-md lg:px-8">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open navigation menu"
            className="grid size-10 cursor-pointer place-items-center rounded-md text-ink hover:bg-surface-subtle lg:hidden"
          >
            <Menu className="size-5" aria-hidden="true" />
          </button>

          <Link
            to="/app"
            className="flex shrink-0 items-center gap-2.5 no-underline lg:hidden"
          >
            <BrandMark size="sm" />
            <span className="font-display text-lg font-extrabold leading-none tracking-[-0.03em] text-ink">
              cargo<span className="text-orange">.</span>
            </span>
          </Link>

          <span className="hidden h-5 w-px bg-line sm:block lg:hidden" aria-hidden="true" />

          {/* Warehouse switcher */}
          {canReadLocations ? (
            <div className="flex min-w-0 items-center gap-2 rounded-xl border border-line-strong bg-surface px-2.5 py-1 shadow-[0_1px_2px_rgb(28_28_24/4%)] transition-colors hover:border-green/70 focus-within:border-green">
              <div className="hidden shrink-0 items-center gap-1.5 border-r border-line pr-2 sm:flex">
                <span className="grid size-6 place-items-center rounded-md bg-forest-tint text-green">
                  <Building2 className="size-3.5" aria-hidden="true" />
                </span>
                <span className="hidden font-mono text-[10px] font-bold tracking-[0.08em] text-muted uppercase md:inline">
                  Site
                </span>
              </div>
              <label htmlFor="warehouse-switcher" className="sr-only">
                Active warehouse
              </label>
              <select
                id="warehouse-switcher"
                value={activeWarehouseId ?? ''}
                onChange={(e) => setActiveWarehouseId(e.target.value)}
                disabled={warehouses.length === 0}
                className="min-h-7 max-w-[140px] cursor-pointer truncate bg-transparent pr-1 text-xs font-semibold leading-5 text-ink focus:outline-none sm:max-w-[300px] md:max-w-[380px]"
              >
                {warehouses.length === 0 ? (
                  <option value="">No warehouses</option>
                ) : (
                  warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {w.name}
                    </option>
                  ))
                )}
              </select>
            </div>
          ) : null}

          <div className="ml-auto flex items-center gap-1.5 sm:gap-2.5">
            <ThemeToggle />
            {/* User menu */}
            <div ref={menuRef} className="relative">
              <button
                type="button"
                onClick={() => setUserMenuOpen((open) => !open)}
                aria-expanded={userMenuOpen}
                aria-haspopup="menu"
                aria-label={`Account menu for ${me?.user.displayName ?? me?.user.username ?? 'user'}`}
                className="flex min-h-10 cursor-pointer items-center gap-2 rounded-full border border-transparent p-1 pr-2 text-left transition-colors hover:border-line-strong hover:bg-surface"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-green font-display text-xs font-bold text-white">
                  {initialsOf(me?.user.displayName ?? me?.user.username ?? 'U')}
                </span>
                <ChevronDown className="hidden size-3.5 text-muted sm:block" aria-hidden="true" />
              </button>

              {userMenuOpen ? (
                <div
                  role="menu"
                  className="card-elevated absolute right-0 mt-2 w-60 rounded-xl border border-line bg-surface p-1.5"
                >
                  <div className="border-b border-line px-3 py-2.5">
                    <p className="truncate text-xs font-semibold text-ink">{me?.user.displayName}</p>
                    <p className="truncate font-mono text-[11px] text-muted">{me?.user.username}</p>
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setUserMenuOpen(false)
                      setPasswordOpen(true)
                    }}
                    className="mt-1 flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 text-xs font-medium text-ink transition-colors hover:bg-surface-subtle"
                  >
                    <KeyRound className="size-4 text-muted" aria-hidden="true" />
                    Change password
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleLogout}
                    className="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 text-xs font-medium text-danger-fg transition-colors hover:bg-danger-bg"
                  >
                    <LogOut className="size-4" aria-hidden="true" />
                    Sign out
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </header>

        <main id="main-content" className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <div className="mx-auto max-w-[1200px]">
            <Outlet />
          </div>
        </main>
      </div>

      <ChangePasswordModal open={passwordOpen} onClose={() => setPasswordOpen(false)} />
    </div>
  )
}
