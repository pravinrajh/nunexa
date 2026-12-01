import { NextResponse } from 'next/server'
import { listPaidPlans, ensurePlansSeeded } from '@/backend/plans'
import { razorpayConfigured } from '@/backend/billing'

export async function GET() {
  await ensurePlansSeeded()
  const plans = await listPaidPlans()
  return NextResponse.json({
    plans,
    razorpay_configured: razorpayConfigured(),
    test_mode: !razorpayConfigured(),
  })
}
