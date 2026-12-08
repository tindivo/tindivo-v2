import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/http/auth', () => ({ requireUser: async () => ({ user: { id: 'u1' } }) }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => {
    const q: Record<string, unknown> = {}
    const chain = () => q
    Object.assign(q, { delete: chain, eq: chain, neq: chain })
    const ok = { error: null }
    return {
      from: () => ({
        delete: () => Object.assign(Promise.resolve(ok), { eq: chain, neq: chain }),
        upsert: async () => ok,
      }),
    }
  },
}))

const BODY = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  keys: { p256dh: 'p'.repeat(20), auth: 'a'.repeat(10) },
}

describe('push/subscriptions · CAX-001', () => {
  beforeEach(() => vi.resetModules())

  it.each([
    '+51987654321',
    '123456',
    'eyJhbGciOiJIUzI1NiJ9.e30.firma-secreta',
    'VAbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  ])('un x-request-id hostil (%s) no llega a stdout ni a stderr', async (hostil) => {
    const lines: string[] = []
    const spies = (['stderr', 'stdout'] as const).map((m) =>
      vi.spyOn(process[m], 'write').mockImplementation((chunk: unknown) => {
        lines.push(String(chunk))
        return true
      }),
    )
    const { POST } = await import('../../app/api/v1/push/subscriptions/route')
    const res = await POST(
      new Request('http://localhost:3001/api/v1/push/subscriptions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-request-id': hostil },
        body: JSON.stringify(BODY),
      }),
    )
    for (const s of spies) s.mockRestore()
    expect(res.status).toBe(201)
    const all = lines.join('\n')
    expect(all).toContain('subscribe_ok')
    expect(all).not.toContain(hostil)
  })
})
