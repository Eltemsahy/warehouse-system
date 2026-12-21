import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Pencil, Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import {
  addCustomerAddress,
  ADDRESS_TYPES,
  CUSTOMER_STATUSES,
  deleteCustomerAddress,
  getCustomer,
  listCustomerAddresses,
  updateCustomer,
  updateCustomerAddress,
  type AddressType,
  type Customer,
  type CustomerAddress,
  type CustomerStatus,
} from '../../api/endpoints/catalog'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
import { statusTone } from '../../components/ui/badge-tone'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { ConflictBanner } from '../../components/ui/ConflictBanner'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { Modal } from '../../components/ui/Modal'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'

function CustomerProfileCard({
  customer,
  canManage,
  onReload,
}: {
  customer: Customer
  canManage: boolean
  onReload: () => void
}) {
  const { push } = useToast()
  const queryClient = useQueryClient()
  const [name, setName] = useState(customer.name)
  const [carrier, setCarrier] = useState(customer.defaultCarrierService ?? '')
  const [status, setStatus] = useState<CustomerStatus>(customer.status)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)

  const mutation = useMutation({
    mutationFn: () => {
      const patch: Parameters<typeof updateCustomer>[1] = { version: customer.version }
      if (name.trim() !== customer.name) patch.name = name.trim()
      const nextCarrier = carrier.trim() || null
      if (nextCarrier !== customer.defaultCarrierService) patch.defaultCarrierService = nextCarrier
      if (status !== customer.status) patch.status = status
      return updateCustomer(customer.code, patch)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'customer', customer.code] })
      queryClient.invalidateQueries({ queryKey: ['catalog', 'customers'] })
      setConflict(false)
      setErrorMessage(null)
      push('Customer profile updated.')
    },
    onError: (err) => {
      if (err instanceof ApiError && err.isConflict) {
        setConflict(true)
        setErrorMessage(null)
      } else {
        setErrorMessage(err instanceof ApiError ? err.message : 'Could not update customer.')
      }
    },
  })

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault()
        if (!name.trim()) {
          setErrorMessage('Customer name is required.')
          return
        }
        mutation.mutate()
      }}
      className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6"
      noValidate
    >
      <div className="flex items-center justify-between">
        <h2 className="font-display text-base font-bold text-ink">Account details</h2>
        <span className="font-mono text-xs text-muted tabular-nums">v{customer.version}</span>
      </div>
      {conflict ? <ConflictBanner onReload={onReload} /> : null}
      <ErrorSummary message={errorMessage} />
      <FormField id="cd-name" label="Name" required>
        <input id="cd-name" value={name} onChange={(e) => setName(e.target.value)} disabled={!canManage} className={INPUT_CLASSES} />
      </FormField>
      <FormField id="cd-carrier" label="Default carrier service">
        <input id="cd-carrier" value={carrier} onChange={(e) => setCarrier(e.target.value)} disabled={!canManage} className={`${INPUT_CLASSES} font-mono`} />
      </FormField>
      <FormField id="cd-status" label="Status">
        <select id="cd-status" value={status} onChange={(e) => setStatus(e.target.value as CustomerStatus)} disabled={!canManage} className={INPUT_CLASSES}>
          {CUSTOMER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </FormField>
      {canManage ? (
        <div className="mt-2 flex justify-end border-t border-line pt-4">
          <Button type="submit" loading={mutation.isPending}>Save changes</Button>
        </div>
      ) : null}
    </form>
  )
}

export function CustomerDetailPage() {
  const params = useParams()
  const code = params.code ? decodeURIComponent(params.code) : ''
  const { me } = useAuth()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const canManage = can(me?.access, PERMISSIONS.CATALOG_MANAGE)

  const [typeFilter, setTypeFilter] = useState('')
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<CustomerAddress | null>(null)
  const [addrType, setAddrType] = useState<AddressType>('SHIP')
  const [linesText, setLinesText] = useState('')
  const [city, setCity] = useState('')
  const [region, setRegion] = useState('')
  const [postal, setPostal] = useState('')
  const [country, setCountry] = useState('EG')
  const [isDefault, setIsDefault] = useState(false)
  const [addrError, setAddrError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<CustomerAddress | null>(null)

  const customerQuery = useQuery({
    queryKey: ['catalog', 'customer', code],
    queryFn: ({ signal }) => getCustomer(code, signal),
    enabled: Boolean(code),
  })

  const addressesQuery = useQuery({
    queryKey: ['catalog', 'customer', code, 'addresses', typeFilter],
    queryFn: ({ signal }) =>
      listCustomerAddresses(code, (typeFilter || undefined) as AddressType | undefined, signal),
    enabled: Boolean(code),
  })

  function openAdd() {
    setEditing(null)
    setAddrType('SHIP')
    setLinesText('')
    setCity('')
    setRegion('')
    setPostal('')
    setCountry('EG')
    setIsDefault(false)
    setAddrError(null)
    setModalOpen(true)
  }

  function openEdit(a: CustomerAddress) {
    setEditing(a)
    setAddrType(a.type)
    setLinesText(a.lines.join('\n'))
    setCity(a.city)
    setRegion(a.region ?? '')
    setPostal(a.postal ?? '')
    setCountry(a.country)
    setIsDefault(a.isDefault)
    setAddrError(null)
    setModalOpen(true)
  }

  const saveAddrMutation = useMutation({
    mutationFn: () => {
      const lines = linesText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
      const payload = {
        lines,
        city: city.trim(),
        region: region.trim() || null,
        postal: postal.trim() || null,
        country: country.trim().toUpperCase(),
        isDefault,
      }
      return editing
        ? updateCustomerAddress(code, editing.id, { version: editing.version, ...payload })
        : addCustomerAddress(code, { type: addrType, ...payload })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'customer', code, 'addresses'] })
      push(editing ? 'Address updated.' : 'Address added.')
      setModalOpen(false)
    },
    onError: (err) => setAddrError(err instanceof ApiError ? err.message : 'Could not save address.'),
  })

  const deleteAddrMutation = useMutation({
    mutationFn: (id: string) => deleteCustomerAddress(code, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'customer', code, 'addresses'] })
      push('Address deleted.')
      setDeleting(null)
    },
    onError: (err) => push(err instanceof ApiError ? err.message : 'Could not delete address.', 'error'),
  })

  function submitAddress(e: FormEvent) {
    e.preventDefault()
    const lines = linesText.split('\n').map((l) => l.trim()).filter(Boolean)
    if (lines.length < 1 || lines.length > 4) {
      setAddrError('Enter 1 to 4 address lines (one per line).')
      return
    }
    if (!city.trim()) {
      setAddrError('City is required.')
      return
    }
    if (!/^[A-Za-z]{2}$/.test(country.trim())) {
      setAddrError('Country must be a 2-letter ISO code (e.g. EG, US).')
      return
    }
    setAddrError(null)
    saveAddrMutation.mutate()
  }

  if (customerQuery.isLoading) {
    return <div className="h-48 animate-pulse rounded-lg border border-line bg-surface" />
  }

  if (customerQuery.isError || !customerQuery.data) {
    return (
      <section className="rounded-lg border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Customer not found</h1>
        <Link to="/app/catalog/customers" className="mt-4 inline-flex min-h-11 items-center rounded-md border border-line-strong px-4 text-sm font-semibold text-ink no-underline">
          Back to Customers
        </Link>
      </section>
    )
  }

  const customer = customerQuery.data

  return (
    <div>
      <Link
        to="/app/catalog/customers"
        className="mb-4 inline-flex items-center gap-1.5 text-xs font-semibold text-muted no-underline hover:text-green"
      >
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to Customers
      </Link>

      <PageHeader
        eyebrow="Catalog · Customer"
        title={customer.name}
        actions={
          <div className="flex items-center gap-2">
            <CodeBadge value={customer.code} copyable />
            <Badge tone={statusTone(customer.status)}>{customer.status}</Badge>
          </div>
        }
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[0.85fr_1.15fr]">
        <CustomerProfileCard
          key={`${customer.code}-${customer.version}`}
          customer={customer}
          canManage={canManage}
          onReload={() => customerQuery.refetch()}
        />

        <section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <h2 className="font-display text-base font-bold text-ink">Addresses</h2>
              <label htmlFor="addr-type-filter" className="sr-only">Filter address type</label>
              <select
                id="addr-type-filter"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="min-h-9 cursor-pointer rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium leading-5 text-ink transition-colors hover:border-green"
              >
                <option value="">All types</option>
                {ADDRESS_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            {canManage ? (
              <Button size="sm" onClick={openAdd}>
                <Plus className="size-3.5" aria-hidden="true" />
                Add address
              </Button>
            ) : null}
          </div>

          <div className="space-y-3">
            {(addressesQuery.data?.items ?? []).length === 0 ? (
              <div className="rounded-lg border border-line bg-surface p-8 text-center">
                <p className="font-display text-sm font-bold text-ink">No addresses saved</p>
                <p className="mt-1 text-xs text-muted">Add ship-to or bill-to addresses for this customer.</p>
              </div>
            ) : (
              (addressesQuery.data?.items ?? []).map((a) => (
                <article key={a.id} className="rounded-lg border border-line bg-surface p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <Badge tone={a.type === 'SHIP' ? 'info' : 'neutral'}>{a.type}</Badge>
                        {a.isDefault ? <Badge tone="success">Default</Badge> : null}
                      </div>
                      <address className="mt-2 not-italic text-sm leading-relaxed text-ink">
                        {a.lines.map((line, i) => <div key={i}>{line}</div>)}
                        <div>
                          {a.city}
                          {a.region ? `, ${a.region}` : ''}
                          {a.postal ? ` ${a.postal}` : ''} · <span className="font-mono text-xs">{a.country}</span>
                        </div>
                      </address>
                    </div>
                    {canManage ? (
                      <div className="flex gap-1.5">
                        <Button variant="secondary" size="sm" onClick={() => openEdit(a)} aria-label="Edit address">
                          <Pencil className="size-3.5" aria-hidden="true" />
                        </Button>
                        <Button variant="danger" size="sm" onClick={() => setDeleting(a)} aria-label="Delete address">
                          <Trash2 className="size-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </article>
              ))
            )}
          </div>
        </section>
      </div>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editing ? 'Edit address' : 'Add address'}>
        <form onSubmit={submitAddress} className="flex flex-col gap-4" noValidate>
          <ErrorSummary message={addrError} />
          <FormField id="addr-type" label="Address type" required>
            <select id="addr-type" value={addrType} onChange={(e) => setAddrType(e.target.value as AddressType)} disabled={Boolean(editing)} className={INPUT_CLASSES}>
              {ADDRESS_TYPES.map((t) => <option key={t} value={t}>{t === 'SHIP' ? 'SHIP (Ship-to)' : 'BILL (Bill-to)'}</option>)}
            </select>
          </FormField>
          <FormField id="addr-lines" label="Street lines (1–4, one per line)" required>
            <textarea id="addr-lines" rows={3} value={linesText} onChange={(e) => setLinesText(e.target.value)} className={`${INPUT_CLASSES} min-h-20 resize-y`} />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="addr-city" label="City" required>
              <input id="addr-city" value={city} onChange={(e) => setCity(e.target.value)} className={INPUT_CLASSES} />
            </FormField>
            <FormField id="addr-region" label="Region / State">
              <input id="addr-region" value={region} onChange={(e) => setRegion(e.target.value)} className={INPUT_CLASSES} />
            </FormField>
            <FormField id="addr-postal" label="Postal code">
              <input id="addr-postal" value={postal} onChange={(e) => setPostal(e.target.value)} className={`${INPUT_CLASSES} font-mono`} />
            </FormField>
            <FormField id="addr-country" label="Country (ISO-2)" required>
              <input id="addr-country" maxLength={2} value={country} onChange={(e) => setCountry(e.target.value.toUpperCase())} placeholder="EG" className={`${INPUT_CLASSES} font-mono uppercase`} />
            </FormField>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ink">
            <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} className="size-4 accent-green" />
            Set as default {addrType} address
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saveAddrMutation.isPending}>{editing ? 'Save address' : 'Add address'}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(deleting)} onClose={() => setDeleting(null)} title="Delete address?" size="sm">
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setDeleting(null)}>Cancel</Button>
          <Button variant="danger" loading={deleteAddrMutation.isPending} onClick={() => deleting && deleteAddrMutation.mutate(deleting.id)}>
            Delete
          </Button>
        </div>
      </Modal>
    </div>
  )
}
