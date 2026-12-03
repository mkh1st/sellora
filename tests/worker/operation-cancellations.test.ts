import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, expect, test } from 'vitest'

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
})

test('closing a reference rolls back a late business write with that reference', async () => {
  const ref = crypto.randomUUID()
  await env.DB.prepare(`INSERT INTO operation_cancellations(tenant_id,operation,client_ref,actor_id,target_id)
    VALUES(1,'expense.correct',?,2,10)`).bind(ref).run()
  await expect(env.DB.batch([
    env.DB.prepare("INSERT INTO expenses(tenant_id,title,amount,biz_date,created_by) VALUES(1,'Late request',100,'2026-12-03',2)"),
    env.DB.prepare(`INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,request_hash,result_id,target_id)
      VALUES(1,'expense.correct',?,2,?,last_insert_rowid(),10)`).bind(ref, '0'.repeat(64)),
  ])).rejects.toThrow(/operation reference closed/)
  expect(await env.DB.prepare("SELECT id FROM expenses WHERE tenant_id=1 AND title='Late request'").first()).toBeNull()
  await expect(env.DB.prepare(`INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,request_hash,result_id)
    VALUES(1,'expense.create',?,2,?,1)`).bind(ref, '0'.repeat(64)).run()).resolves.toBeDefined()
})
