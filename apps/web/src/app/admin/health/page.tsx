'use client'

import { useEffect, useState } from 'react'
import { KpiStat, Skeleton, btnSecondary } from '@/frontend/ui'

type Health = {
  database: string
  worker: string
  worker_detail: string | null
  storage_provider: string
  queue_queued: number
  queue_stale_processing: number
  webhook_pending: number
  checked_at: string
}

export default function AdminHealthPage() {
  const [data, setData] = useState<Health | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  async function load() {
    setLoading(true)
    try {
      const res = await fetch('/api/platform/health')
      const json = await res.json()
      if (!res.ok) {
        setError(json?.error?.message ?? 'Forbidden')
        return
      }
      setError(null)
      setData(json)
    } catch {
      setError('Unable to load health')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  if (loading && !data) {
    return <Skeleton className="h-40" />
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">System health</h1>
          <p className="mt-1 text-sm text-ink-secondary">Live probes — no secrets exposed.</p>
        </div>
        <button type="button" onClick={() => void load()} className={btnSecondary}>
          Refresh
        </button>
      </div>
      {error && <p className="text-sm text-[var(--nx-danger)]">{error}</p>}
      {data && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6">
            <KpiStat
              label="Database"
              value={data.database}
              tone={data.database === 'ok' ? 'green' : 'red'}
              icon={data.database === 'ok' ? 'check' : 'warning'}
            />
            <KpiStat
              label="Worker"
              value={data.worker}
              hint={data.worker_detail || undefined}
              tone={data.worker === 'ok' ? 'green' : 'orange'}
              icon={data.worker === 'ok' ? 'check' : 'clock'}
            />
            <KpiStat label="Storage provider" value={data.storage_provider} tone="blue" icon="box" />
            <KpiStat label="Queued jobs" value={String(data.queue_queued)} tone="cyan" icon="assets" />
            <KpiStat label="Stale processing" value={String(data.queue_stale_processing)} tone="amber" icon="clock" />
            <KpiStat label="Webhook pending" value={String(data.webhook_pending)} tone="orange" icon="webhook" />
          </div>
          <p className="text-xs text-ink-muted">Checked at {new Date(data.checked_at).toLocaleString()}</p>
        </>
      )}
    </div>
  )
}
