'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useConfirm } from './ui'
import { ApiPlayground } from './api-playground'

type ApiKeyRow = {
  id: string
  name: string | null
  key_hint: string
  status: string
  created_at: string
  last_used_at: string | null
}

type WebhookRow = {
  id: string
  url: string
  events: string[]
  status: string
  has_secret: boolean
  last_response_code: number | null
}

type DeliveryRow = {
  id: string
  job_id?: string | null
  webhook_id: string | null
  event_type: string
  target_url: string
  status: string
  attempt_count: number
  last_status_code: number | null
  last_error: string | null
  created_at: string
}

type BillingPlanView = {
  code: string
  name: string
  plan_type: string
  price_inr: number
  pages_granted: number
}

type CreditLotView = {
  id: string
  lot_type: string
  plan_code: string
  granted_pages: number
  remaining_pages: number
  reserved_pages: number
  consumed_pages: number
  status: string
  expires_at: string | null
  created_at: string
}

type PurchaseHistoryView = {
  id: string
  order_id: string | null
  payment_id: string | null
  plan_code: string
  plan_name: string
  purchase_kind: string
  status: string
  amount_inr: number
  granted_pages: number
  period_end: string | null
  created_at: string
}

type UsageHistoryView = {
  id: string
  event_type: string
  job_id: string | null
  pages_delta: number
  billable_pages: number
  cost_inr: number
  funding_source: string | null
  plan_code: string | null
  created_at: string
}

type BillingStatusView = {
  quota?: {
    plan_code: string
    mode: string
    free_used?: number
    free_reserved?: number
    free_limit?: number
    pages_remaining?: number
    subscription_pages_remaining?: number
    pack_pages_remaining?: number
    reserved_pages?: number
    subscription_status?: string | null
    checkout_required?: boolean
  }
  subscription?: {
    id: string
    plan_code: string
    plan_name: string
    status: string
    pages_remaining: number
    period_end: string | null
    canceled_at?: string | null
  } | null
  credit_lots?: CreditLotView[]
  purchase_history?: PurchaseHistoryView[]
  usage_history?: UsageHistoryView[]
  plans?: BillingPlanView[]
  ledger?: { jobs: number; billable_pages: number; cost_inr_estimate: number }
  test_mode?: boolean
}

function loadRazorpayCheckoutScript(): Promise<void> {
  if (typeof window !== 'undefined' && 'Razorpay' in window) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
    )
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true })
      existing.addEventListener('error', () => reject(new Error('Failed to load Razorpay SDK')), {
        once: true,
      })
      return
    }
    const script = document.createElement('script')
    script.src = 'https://checkout.razorpay.com/v1/checkout.js'
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('Failed to load Razorpay SDK'))
    document.body.appendChild(script)
  })
}

type SettingsMode = 'all' | 'billing' | 'keys' | 'usage' | 'docs'

export function SettingsPanel({
  email,
  mode = 'all',
}: {
  email?: string | null
  mode?: SettingsMode
}) {
  const showBilling = mode === 'all' || mode === 'billing'
  const showKeys = mode === 'all' || mode === 'keys'
  const showUsage = mode === 'all' || mode === 'usage'
  const showDocs = mode === 'all' || mode === 'docs'

  const [keys, setKeys] = useState<ApiKeyRow[]>([])
  const [hooks, setHooks] = useState<WebhookRow[]>([])
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([])
  const [newKeyName, setNewKeyName] = useState('')
  const [revealedKey, setRevealedKey] = useState<string | null>(null)
  const [hookUrl, setHookUrl] = useState('')
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null)
  const [usage, setUsage] = useState<unknown>(null)
  const [billing, setBilling] = useState<BillingStatusView | null>(null)
  const [billingLoading, setBillingLoading] = useState(true)
  const [paymentMessage, setPaymentMessage] = useState<{
    tone: 'pending' | 'success' | 'error'
    text: string
  } | null>(null)
  const [pendingOrderId, setPendingOrderId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const checkoutLockRef = useRef(false)
  const { confirm, dialog: confirmDialog } = useConfirm()

  const load = useCallback(async () => {
    setError(null)
    const [k, w, u, b, d] = await Promise.all([
      fetch('/api/v1/api-keys'),
      fetch('/api/v1/webhooks'),
      fetch('/api/v1/usage'),
      fetch('/api/billing/status'),
      fetch('/api/v1/webhooks/deliveries?limit=30'),
    ])
    if (k.ok) {
      const data = await k.json()
      setKeys(data.api_keys ?? [])
    }
    if (w.ok) {
      const data = await w.json()
      setHooks(data.webhooks ?? [])
    }
    if (d.ok) {
      const data = await d.json()
      setDeliveries(data.deliveries ?? [])
    }
    if (u.ok) {
      const data = await u.json()
      setUsage(data.usage)
    }
    if (b.ok) {
      const statusData = (await b.json()) as BillingStatusView
      setBilling(statusData)
      if (pendingOrderId) {
        const matched = statusData.purchase_history?.find((p) => p.order_id === pendingOrderId)
        if (matched?.status === 'active') {
          setPendingOrderId(null)
          setPaymentMessage({
            tone: 'success',
            text: `Payment verified — ${matched.granted_pages} pages added (${matched.plan_name}).`,
          })
        } else if (matched?.status === 'failed') {
          setPendingOrderId(null)
          setPaymentMessage({
            tone: 'error',
            text: 'Payment failed according to Razorpay. No credits were granted.',
          })
        }
      }
    }
    setBillingLoading(false)
  }, [pendingOrderId])

  useEffect(() => {
    load()
  }, [load])

  // Poll briefly if a payment confirmation is awaiting delayed webhook fulfillment
  useEffect(() => {
    if (!pendingOrderId) return
    let attempts = 0
    const timer = window.setInterval(() => {
      attempts += 1
      load()
      if (attempts >= 8) {
        window.clearInterval(timer)
      }
    }, 3000)
    return () => window.clearInterval(timer)
  }, [pendingOrderId, load])

  async function createKey() {
    setBusy(true)
    setError(null)
    setRevealedKey(null)
    try {
      const res = await fetch('/api/v1/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newKeyName || 'default' }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Create key failed')
        return
      }
      setRevealedKey(data.api_key.api_key)
      setNewKeyName('')
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function revokeKey(id: string) {
    const ok = await confirm({
      title: 'Revoke API key?',
      body: 'Integrations using this key will stop working immediately.',
      confirmLabel: 'Revoke',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      const res = await fetch(`/api/v1/api-keys/${id}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = await res.json()
        setError(data?.error?.message ?? 'Revoke failed')
        return
      }
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function createHook() {
    setBusy(true)
    setError(null)
    setRevealedSecret(null)
    try {
      const res = await fetch('/api/v1/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: hookUrl }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Create webhook failed')
        return
      }
      setRevealedSecret(data.webhook.secret)
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function deleteHook(id: string) {
    const ok = await confirm({
      title: 'Delete webhook?',
      body: 'This endpoint will stop receiving job events.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      await fetch(`/api/v1/webhooks/${id}`, { method: 'DELETE' })
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function buyPlan(planCode: string) {
    if (checkoutLockRef.current || busy) return
    checkoutLockRef.current = true
    setBusy(true)
    setError(null)
    setPaymentMessage(null)

    const clickIdemKey = `ui_${planCode}_${Math.floor(Date.now() / 10000)}`

    try {
      const res = await fetch('/api/billing/checkout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': clickIdemKey,
        },
        body: JSON.stringify({ plan_code: planCode, idempotency_key: clickIdemKey }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Checkout failed')
        return
      }
      const checkout = data.checkout

      if (checkout.test_mode || !checkout.key_id) {
        setPaymentMessage({ tone: 'pending', text: 'Verifying test payment fulfillment…' })
        const conf = await fetch('/api/billing/confirm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ order_id: checkout.order_id }),
        })
        const confData = await conf.json()
        if (!conf.ok) {
          setPaymentMessage(null)
          setError(confData?.error?.message ?? 'Test confirm failed')
          return
        }
        await load()
        setPaymentMessage({
          tone: 'success',
          text: `Verified — ${checkout.pages_granted} pages granted (${checkout.plan_name}).`,
        })
        return
      }

      await loadRazorpayCheckoutScript()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const Razorpay = (window as any).Razorpay
      const rzp = new Razorpay({
        key: checkout.key_id,
        amount: checkout.amount_paise,
        currency: checkout.currency,
        order_id: checkout.order_id,
        name: 'Nunexa',
        description: `${checkout.plan_name} — ${checkout.pages_granted} pages`,
        handler: async (response: {
          razorpay_order_id: string
          razorpay_payment_id: string
          razorpay_signature: string
        }) => {
          setPendingOrderId(response.razorpay_order_id)
          setPaymentMessage({
            tone: 'pending',
            text: 'Verifying payment signature with server — credits appear only after verified fulfillment…',
          })
          try {
            const conf = await fetch('/api/billing/confirm', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                order_id: response.razorpay_order_id,
                payment_id: response.razorpay_payment_id,
                signature: response.razorpay_signature,
              }),
            })
            if (conf.ok) {
              setPendingOrderId(null)
              await load()
              setPaymentMessage({
                tone: 'success',
                text: `Payment verified — ${checkout.plan_name} activated.`,
              })
            } else {
              // Keep pendingOrderId active so webhook delivery can complete fulfillment asynchronously
              setPaymentMessage({
                tone: 'pending',
                text: 'Payment submitted. Waiting for Razorpay webhook confirmation…',
              })
              await load()
            }
          } catch {
            setPaymentMessage({
              tone: 'pending',
              text: 'Network interrupted during confirmation. Waiting for Razorpay webhook fulfillment…',
            })
          }
        },
        modal: {
          ondismiss: () => {
            setPaymentMessage(null)
          },
        },
      })
      rzp.on('payment.failed', () => {
        setPaymentMessage({
          tone: 'error',
          text: 'Payment failed in Razorpay Checkout. Your balance was not changed.',
        })
      })
      rzp.open()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start checkout')
    } finally {
      setBusy(false)
      checkoutLockRef.current = false
    }
  }

  async function cancelActiveSubscription(subscriptionId: string) {
    const ok = await confirm({
      title: 'Cancel subscription renewal?',
      body: 'Recurring renewal will stop. Paid credits remain usable until the period ends.',
      confirmLabel: 'Cancel renewal',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/billing/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription_id: subscriptionId }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Unable to cancel subscription')
        return
      }
      await load()
      setPaymentMessage({
        tone: 'success',
        text: 'Subscription canceled. Remaining paid pages stay available until period end.',
      })
    } finally {
      setBusy(false)
    }
  }

  const subscriptionPlans = (billing?.plans ?? []).filter((p) => p.plan_type === 'subscription')
  const packPlans = (billing?.plans ?? []).filter((p) => p.plan_type === 'page_pack')

  const usageRows: Array<{ template_id?: string; template_name?: string; jobs?: number; pages?: number; cost_inr?: number }> =
    Array.isArray(usage)
      ? (usage as Array<Record<string, unknown>>).map((row) => ({
          template_id: typeof row.template_id === 'string' ? row.template_id : undefined,
          template_name: typeof row.template_name === 'string' ? row.template_name : undefined,
          jobs: typeof row.jobs === 'number' ? row.jobs : typeof row.job_count === 'number' ? row.job_count : undefined,
          pages:
            typeof row.billable_pages === 'number'
              ? row.billable_pages
              : typeof row.pages === 'number'
                ? row.pages
                : undefined,
          cost_inr:
            typeof row.cost_inr_estimate === 'number'
              ? row.cost_inr_estimate
              : typeof row.cost_inr === 'number'
                ? row.cost_inr
                : undefined,
        }))
      : usage && typeof usage === 'object'
        ? Object.entries(usage as Record<string, unknown>).map(([templateId, raw]) => {
            const row = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
            return {
              template_id: templateId,
              jobs: typeof row.jobs === 'number' ? row.jobs : undefined,
              pages: typeof row.billable_pages === 'number' ? row.billable_pages : undefined,
              cost_inr: typeof row.cost_inr_estimate === 'number' ? row.cost_inr_estimate : undefined,
            }
          })
        : []

  return (
    <div className="space-y-4">
      {confirmDialog}
      {mode === 'all' && (
        <div className="rounded-2xl border border-line bg-card p-6 shadow-soft">
          <p className="nx-kicker">02 · Access</p>
          <h2 className="mt-1 font-display text-3xl tracking-tight">Get a key and connect your system</h2>
          <p className="mt-2 max-w-2xl text-sm text-ink/70">
            Signed in as {email}. Create a key, send files to{' '}
            <code className="rounded bg-paper px-1">/api/v1/extractions</code> with the published schema id,
            and optionally receive the JSON on a webhook you control.
          </p>
          {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
        </div>
      )}
      {error && mode !== 'all' && <p className="text-sm text-red-600">{error}</p>}

      {showBilling && (
      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-2xl">Pages for your account</h3>
          <button
            type="button"
            disabled={busy}
            onClick={() => load()}
            className="rounded-full border border-ink/15 px-3 py-1 text-xs text-ink/70 hover:border-gold disabled:opacity-60"
          >
            Refresh balance
          </button>
        </div>

        {billingLoading && <p className="text-xs text-ink/50">Loading authoritative entitlement state…</p>}

        {billing?.test_mode && (
          <p className="text-xs text-amber-700">
            Test mode (no Razorpay keys) — Buy activates pages instantly for local QA.
          </p>
        )}

        {paymentMessage && (
          <p
            className={`rounded-2xl px-3 py-2 text-xs ${
              paymentMessage.tone === 'success'
                ? 'bg-nx-primary-soft text-brand-mid border border-brand-mid/35'
                : paymentMessage.tone === 'error'
                  ? 'bg-red-50 text-red-800 border border-red-200'
                  : 'bg-amber-50 text-amber-900 border border-amber-200'
            }`}
          >
            {paymentMessage.text}
          </p>
        )}

        {billing?.quota && (
          <div className="space-y-1 text-sm text-ink/75">
            <p>
              Effective plan <code className="rounded bg-paper px-1">{billing.quota.plan_code}</code>
              {billing.quota.mode === 'paid_pages' && (
                <>
                  {' '}
                  · <strong>{billing.quota.pages_remaining ?? 0}</strong> spendable pages
                  {(billing.quota.reserved_pages ?? 0) > 0
                    ? ` (${billing.quota.reserved_pages} reserved in-flight)`
                    : ''}
                </>
              )}
              {billing.quota.mode === 'free_lifetime' && (
                <>
                  {' '}
                  · free allowance {billing.quota.free_used ?? 0}/{billing.quota.free_limit ?? 7} used
                  {(billing.quota.free_reserved ?? 0) > 0
                    ? ` (${billing.quota.free_reserved} in-flight)`
                    : ''}
                  {billing.quota.checkout_required ? ' · upgrade required' : ''}
                </>
              )}
            </p>
            {(billing.quota.subscription_pages_remaining != null ||
              billing.quota.pack_pages_remaining != null) &&
              billing.quota.mode === 'paid_pages' && (
                <p className="text-xs text-ink/55">
                  Monthly allocation remaining: {billing.quota.subscription_pages_remaining ?? 0} pages ·
                  Prepaid page packs remaining: {billing.quota.pack_pages_remaining ?? 0} pages · Free
                  lifetime used: {billing.quota.free_used ?? 0}/{billing.quota.free_limit ?? 7}
                </p>
              )}
          </div>
        )}

        {billing?.subscription && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-paper px-4 py-3 text-sm text-ink/75">
            <span>
              Subscription <strong>{billing.subscription.plan_name}</strong> · status{' '}
              <code className="rounded bg-card px-1 text-xs">{billing.subscription.status}</code>
              {billing.subscription.period_end
                ? ` · period ends ${new Date(billing.subscription.period_end).toLocaleDateString()}`
                : ''}
            </span>
            {billing.subscription.status === 'active' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => cancelActiveSubscription(billing.subscription!.id)}
                className="text-xs text-red-600 hover:underline disabled:opacity-60"
              >
                Cancel renewal
              </button>
            )}
          </div>
        )}

        {billing?.ledger && (
          <p className="text-xs text-ink/50">
            Consumed ledger: {billing.ledger.jobs} completed jobs · {billing.ledger.billable_pages}{' '}
            billable pages · ≈ ₹{Number(billing.ledger.cost_inr_estimate).toFixed(2)} estimated cost
          </p>
        )}

        {subscriptionPlans.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs uppercase tracking-[0.14em] text-ink/50">Monthly plans (30-day cycle)</p>
            <div className="flex flex-wrap gap-2">
              {subscriptionPlans.map((p) => (
                <button
                  key={p.code}
                  type="button"
                  disabled={busy}
                  onClick={() => buyPlan(p.code)}
                  className="rounded-full border border-ink/15 bg-paper px-4 py-2 text-sm hover:border-gold disabled:opacity-60"
                >
                  Subscribe {p.name} — ₹{p.price_inr} / {p.pages_granted} pages
                </button>
              ))}
            </div>
          </div>
        )}

        {packPlans.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs uppercase tracking-[0.14em] text-ink/50">
              Prepaid page packs (stackable, never overwrite existing credits)
            </p>
            <div className="flex flex-wrap gap-2">
              {packPlans.map((p) => (
                <button
                  key={p.code}
                  type="button"
                  disabled={busy}
                  onClick={() => buyPlan(p.code)}
                  className="rounded-full border border-ink/15 bg-paper px-4 py-2 text-sm hover:border-gold disabled:opacity-60"
                >
                  Buy {p.name} — ₹{p.price_inr} / {p.pages_granted} pages
                </button>
              ))}
            </div>
          </div>
        )}

        {billing?.purchase_history && billing.purchase_history.length > 0 && (
          <div className="space-y-1 pt-2">
            <p className="text-xs uppercase tracking-[0.14em] text-ink/50">Purchase & payment status</p>
            <ul className="max-h-36 overflow-auto divide-y divide-ink/10 rounded-2xl border border-ink/10 bg-paper text-xs">
              {billing.purchase_history.slice(0, 8).map((item) => (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span>
                    {item.plan_name} ({item.purchase_kind.replace('_', ' ')}) · {item.granted_pages} pages · ₹
                    {item.amount_inr}
                  </span>
                  <span className="text-ink/60">
                    <code>{item.status}</code> · {new Date(item.created_at).toLocaleDateString()}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {billing?.usage_history && billing.usage_history.length > 0 && (
          <div className="space-y-1 pt-1">
            <p className="text-xs uppercase tracking-[0.14em] text-ink/50">Recent ledger activity</p>
            <ul className="max-h-36 overflow-auto divide-y divide-ink/10 rounded-2xl border border-ink/10 bg-paper text-xs">
              {billing.usage_history.slice(0, 8).map((u) => (
                <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span>
                    <code>{u.event_type}</code>
                    {u.plan_code ? ` · ${u.plan_code}` : ''}
                    {u.billable_pages ? ` · ${u.billable_pages}p` : ''}
                    {u.pages_delta !== 0 ? ` (${u.pages_delta > 0 ? `+${u.pages_delta}` : u.pages_delta} bal)` : ''}
                  </span>
                  <span className="text-ink/55">{new Date(u.created_at).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {billing?.credit_lots && billing.credit_lots.length > 0 && (
          <div className="space-y-1 pt-1">
            <p className="text-xs uppercase tracking-[0.14em] text-ink/50">Credit lots (authoritative)</p>
            <ul className="max-h-40 overflow-auto divide-y divide-ink/10 rounded-2xl border border-ink/10 bg-paper text-xs">
              {billing.credit_lots.map((lot) => (
                <li key={lot.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span>
                    {lot.plan_code} · {lot.lot_type.replaceAll('_', ' ')} · {lot.remaining_pages}/
                    {lot.granted_pages} left
                    {lot.reserved_pages > 0 ? ` (${lot.reserved_pages} reserved)` : ''}
                  </span>
                  <span className="text-ink/55">
                    <code>{lot.status}</code>
                    {lot.expires_at ? ` · expires ${new Date(lot.expires_at).toLocaleDateString()}` : ' · no expiry'}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-ink/45">
              Balances come from the server. Failed jobs release reservations — they do not permanently consume
              paid pages.
            </p>
          </div>
        )}
      </div>
      )}

      {showKeys && (
      <>
      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6 space-y-3">
        <h3 className="font-display text-2xl">API key</h3>
        <p className="text-sm text-ink/65">
          Shown once. Put it on your server as <code className="rounded bg-paper px-1 text-xs">Authorization: Bearer …</code>.
          Do not ship it in a browser app.
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            value={newKeyName}
            onChange={(e) => setNewKeyName(e.target.value)}
            placeholder="Key name"
            className="rounded-full border border-ink/15 bg-paper px-4 py-2 text-sm"
          />
          <button
            type="button"
            disabled={busy}
            onClick={createKey}
            className="rounded-full bg-ink px-4 py-2 text-sm text-paper disabled:opacity-60"
          >
            Create key
          </button>
        </div>
        {revealedKey && (
          <pre className="overflow-auto rounded-lg bg-amber-50 p-3 text-xs text-amber-900 border border-amber-200">
            {revealedKey}
          </pre>
        )}
        <ul className="space-y-1 text-sm">
          {keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {k.name || 'unnamed'} · <code className="text-xs">{k.key_hint}</code> · {k.status}
              </span>
              {k.status === 'active' && (
                <button type="button" className="text-xs text-red-600" onClick={() => revokeKey(k.id)}>
                  Revoke
                </button>
              )}
            </li>
          ))}
          {keys.length === 0 && <li className="text-xs text-ink/50">No keys yet.</li>}
        </ul>
      </div>

      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6 space-y-3">
        <h3 className="font-display text-2xl">Where results should arrive</h3>
        <p className="text-xs text-ink/50">
          HMAC: <code>X-Signature = sha256(HMAC(secret, timestamp + &quot;.&quot; + body))</code>. Failed
          deliveries retry with exponential backoff (up to 5 attempts).
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            value={hookUrl}
            onChange={(e) => setHookUrl(e.target.value)}
            className="min-w-0 w-full flex-1 rounded-full border border-ink/15 bg-paper px-4 py-2 text-sm sm:min-w-[280px]"
            placeholder="https://your-app.example/webhooks/nunexa"
          />
          <button
            type="button"
            disabled={busy || !hookUrl.trim()}
            onClick={createHook}
            className="rounded-full bg-ink px-4 py-2 text-sm text-paper disabled:opacity-60"
          >
            Add webhook
          </button>
        </div>
        {revealedSecret && (
          <pre className="overflow-auto rounded-lg bg-amber-50 p-3 text-xs text-amber-900 border border-amber-200">
            secret: {revealedSecret}
          </pre>
        )}
        <ul className="space-y-1 text-sm">
          {hooks.map((h) => (
            <li key={h.id} className="flex flex-wrap items-center justify-between gap-2">
              <span className="truncate">
                {h.url}
                {h.last_response_code != null ? ` · last HTTP ${h.last_response_code}` : ''}
              </span>
              <button type="button" className="text-xs text-red-600" onClick={() => deleteHook(h.id)}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6 space-y-3">
        <h3 className="font-display text-2xl">Webhook deliveries</h3>
        <p className="text-xs text-ink/50">Payload bodies are not shown. Retry failed or dead deliveries.</p>
        <ul className="space-y-2 text-sm">
          {deliveries.map((row) => (
            <li
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ink/10 px-3 py-2"
            >
              <span className="min-w-0">
                <span className="font-medium">
                  {row.event_type}
                  {row.job_id ? ` · job ${row.job_id.slice(0, 8)}…` : ''}
                </span>
                <span className="mt-0.5 block truncate text-xs text-ink/55">
                  {row.status} · attempts {row.attempt_count}
                  {row.last_status_code != null ? ` · HTTP ${row.last_status_code}` : ''}
                  {row.last_error ? ` · ${row.last_error}` : ''}
                </span>
              </span>
              {(row.status === 'failed' || row.status === 'dead') && (
                <button
                  type="button"
                  className="text-xs text-brand-teal underline"
                  onClick={async () => {
                    await fetch(`/api/v1/webhooks/deliveries/${row.id}/retry`, { method: 'POST' })
                    void load()
                  }}
                >
                  Retry
                </button>
              )}
            </li>
          ))}
          {deliveries.length === 0 && <li className="text-xs text-ink/50">No deliveries yet.</li>}
        </ul>
      </div>
      </>
      )}

      {showUsage && (
      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6 space-y-3">
        <h3 className="font-display text-2xl">Usage by schema</h3>
        {usageRows.length === 0 ? (
          <p className="text-sm text-ink/55">No schema usage recorded yet.</p>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-ink/10">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-paper text-xs uppercase tracking-wide text-ink/50">
                <tr>
                  <th className="px-3 py-2 font-medium">Schema</th>
                  <th className="px-3 py-2 font-medium">Jobs</th>
                  <th className="px-3 py-2 font-medium">Pages</th>
                  <th className="px-3 py-2 font-medium">Est. ₹</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/10">
                {usageRows.map((row, idx) => (
                  <tr key={row.template_id ?? String(idx)}>
                    <td className="px-3 py-2">
                      {row.template_name || row.template_id || '—'}
                      {row.template_name && row.template_id ? (
                        <span className="mt-0.5 block text-[11px] text-ink/45">{row.template_id}</span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">{row.jobs ?? '—'}</td>
                    <td className="px-3 py-2">{row.pages ?? '—'}</td>
                    <td className="px-3 py-2">
                      {row.cost_inr != null ? Number(row.cost_inr).toFixed(2) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      )}

      {showDocs && (
      <>
      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6 space-y-3">
        <h3 className="font-display text-2xl">API quickstart</h3>
        <p className="text-sm text-ink/65">
          Authentication: <code className="rounded bg-paper px-1 text-xs">Authorization: Bearer nx_live_…</code>.
          Supported uploads: PDF and common images. Revoked keys return 401. Full reference lives in the
          repository <code className="rounded bg-paper px-1 text-xs">docs/API.md</code>.
        </p>
        <pre className="overflow-auto rounded-2xl bg-ink p-4 text-[11px] leading-relaxed text-paper whitespace-pre-wrap">{`# 1) Create a key (Keys tab), copy the schema id
export NUNEXA_KEY='nx_live_…'
export TEMPLATE_ID='…'   # from Schemas tab or GET /api/v1/templates

# 2) Extract (202 → poll)
curl -s -X POST https://YOUR_HOST/api/v1/extractions \\
  -H "Authorization: Bearer $NUNEXA_KEY" \\
  -F file=@invoice.pdf \\
  -F template_id=$TEMPLATE_ID

curl -s https://YOUR_HOST/api/v1/extractions/JOB_ID \\
  -H "Authorization: Bearer $NUNEXA_KEY"

# 3) Export
curl -sL "https://YOUR_HOST/api/v1/extractions/JOB_ID/export?format=csv" \\
  -H "Authorization: Bearer $NUNEXA_KEY" -o out.csv

# Webhook HMAC: X-Signature = sha256(HMAC(secret, timestamp + "." + body))
# Revoked key → 401
`}</pre>
      </div>
      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6">
        <ApiPlayground />
      </div>
      </>
      )}
    </div>
  )
}
