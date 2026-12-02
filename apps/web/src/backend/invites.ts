import { createHash, randomBytes } from 'crypto'

export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function newInviteToken(): string {
  return `inv_${randomBytes(24).toString('base64url')}`
}
