import { useState, type FormEvent } from 'react'
import { ApiError } from '../../api/client'
import { changeOwnPassword } from '../../api/endpoints/identity'
import { Button } from '../../components/ui/Button'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES, INPUT_ERROR_CLASSES } from '../../components/ui/FormField'
import { Modal } from '../../components/ui/Modal'
import { useToast } from '../../components/ui/toast-context'

export function ChangePasswordModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { push } = useToast()
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [focusKey, setFocusKey] = useState(0)

  function handleClose() {
    setCurrentPassword('')
    setNewPassword('')
    setConfirmPassword('')
    setErrorMessage(null)
    setFieldErrors({})
    onClose()
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const nextFieldErrors: Record<string, string> = {}
    if (!currentPassword) nextFieldErrors.currentPassword = 'Enter your current password.'
    if (newPassword.length < 10)
      nextFieldErrors.newPassword = 'New password must be at least 10 characters.'
    if (newPassword !== confirmPassword)
      nextFieldErrors.confirmPassword = 'Passwords do not match.'

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors)
      setErrorMessage(null)
      setFocusKey((k) => k + 1)
      return
    }

    setSubmitting(true)
    setErrorMessage(null)
    setFieldErrors({})
    try {
      await changeOwnPassword({ currentPassword, newPassword })
      push('Password updated. Other active sessions were signed out.', 'success')
      handleClose()
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMessage(
          err.status === 429 && err.retryAfterSeconds !== null
            ? `Too many attempts. Try again in ${err.retryAfterSeconds}s.`
            : err.message,
        )
      } else {
        setErrorMessage('Could not update password. Please try again.')
      }
      setFocusKey((k) => k + 1)
    } finally {
      setSubmitting(false)
    }
  }

  const summaryItems = Object.entries(fieldErrors).map(([field, message]) => ({
    fieldId: `cp-${field}`,
    label:
      field === 'currentPassword'
        ? 'Current password'
        : field === 'newPassword'
          ? 'New password'
          : 'Confirm password',
    message,
  }))

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Change password"
      description="Other devices signed in to your account will be signed out immediately."
      size="sm"
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
        <ErrorSummary message={errorMessage} items={summaryItems} focusKey={focusKey} />

        <FormField
          id="cp-currentPassword"
          label="Current password"
          error={fieldErrors.currentPassword}
          required
        >
          <input
            id="cp-currentPassword"
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            aria-invalid={Boolean(fieldErrors.currentPassword)}
            className={`${INPUT_CLASSES} ${fieldErrors.currentPassword ? INPUT_ERROR_CLASSES : ''}`}
          />
        </FormField>

        <FormField
          id="cp-newPassword"
          label="New password"
          hint="Use 10 to 128 characters. Must differ from your username."
          error={fieldErrors.newPassword}
          required
        >
          <input
            id="cp-newPassword"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            aria-invalid={Boolean(fieldErrors.newPassword)}
            className={`${INPUT_CLASSES} ${fieldErrors.newPassword ? INPUT_ERROR_CLASSES : ''}`}
          />
        </FormField>

        <FormField
          id="cp-confirmPassword"
          label="Confirm new password"
          error={fieldErrors.confirmPassword}
          required
        >
          <input
            id="cp-confirmPassword"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            aria-invalid={Boolean(fieldErrors.confirmPassword)}
            className={`${INPUT_CLASSES} ${fieldErrors.confirmPassword ? INPUT_ERROR_CLASSES : ''}`}
          />
        </FormField>

        <div className="mt-2 flex justify-end gap-2">
          <Button variant="secondary" onClick={handleClose}>
            Cancel
          </Button>
          <Button type="submit" loading={submitting}>
            Update password
          </Button>
        </div>
      </form>
    </Modal>
  )
}
