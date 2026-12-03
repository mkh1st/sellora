import type { Context } from 'hono'
import type { App } from '../env'

export function operationCancellation(c: Context<App>, operation: string, clientRef: string) {
  return c.env.DB.prepare(`SELECT actor_id AS actorId, target_id AS targetId FROM operation_cancellations
    WHERE tenant_id=? AND operation=? AND client_ref=? AND actor_id=?`)
    .bind(c.var.tenantId, operation, clientRef, c.var.user!.id)
    .first<{ actorId: number; targetId: number | null }>()
}

type Outcome = { state: 'committed'; id: number } | { state: 'closed' } | { state: 'conflict' }
type Row = { actorId: number; targetId: number | null; id: number | null }

export async function closeOperation(
  c: Context<App>, operation: string, clientRef: string, targetId: number | null, guard: D1PreparedStatement,
): Promise<Outcome> {
  const { DB: db } = c.env
  const { tenantId, user } = c.var
  const actorId = user!.id
  const scope = [tenantId, operation, clientRef] as const
  // The insert and replay lookup share a transaction with the access guard.
  const [, , outcome] = await db.batch<Row>([
    guard,
    db.prepare(`INSERT INTO operation_cancellations(tenant_id,operation,client_ref,actor_id,target_id)
      SELECT ?,?,?,?,? WHERE NOT EXISTS (
        SELECT 1 FROM operation_requests WHERE tenant_id=? AND operation=? AND client_ref=?
      ) ON CONFLICT(tenant_id,operation,client_ref,actor_id) DO NOTHING`).bind(...scope, actorId, targetId, ...scope),
    db.prepare(`SELECT actor_id AS actorId, target_id AS targetId, result_id AS id
      FROM operation_requests WHERE tenant_id=? AND operation=? AND client_ref=?
      UNION ALL
      SELECT actor_id, target_id, NULL FROM operation_cancellations
      WHERE tenant_id=? AND operation=? AND client_ref=? AND actor_id=?`).bind(...scope, ...scope, actorId),
  ])
  const row = outcome.results.find(result => result.id !== null) ?? outcome.results[0]
  if (!row || row.actorId !== actorId || row.targetId !== targetId) return { state: 'conflict' }
  return row.id === null ? { state: 'closed' } : { state: 'committed', id: row.id }
}
