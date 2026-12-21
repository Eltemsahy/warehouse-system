export interface CursorPage<T> {
  items: T[]
  nextAfter: string | null
}

export interface ListWrapper<T> {
  items: T[]
}

export interface ZodFlatError {
  formErrors?: string[]
  fieldErrors?: Record<string, string[] | undefined>
}

export interface AuditedFields {
  createdAt: string
  updatedAt: string
  version: number
}
