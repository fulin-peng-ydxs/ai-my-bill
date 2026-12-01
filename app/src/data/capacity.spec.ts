import { afterAll, afterEach, expect, it, vi } from 'vitest'
import type { createSqliteBridge } from '../../test-support/sqliteBridge'
const state = vi.hoisted(() => ({ fixture:undefined as ReturnType<typeof createSqliteBridge> | undefined }))
vi.mock('@capacitor/core',async () => {
  const { createSqliteBridge } = await import('../../test-support/sqliteBridge')
  const fixture = createSqliteBridge()
  state.fixture = fixture
  return { Capacitor:{ getPlatform:() => 'ios',isPluginAvailable:() => true },
    registerPlugin:(name:string) => name === 'CapacitorSQLite' ? fixture.sqlite : fixture.files }
})
import { LedgerDatabase } from './ledgerDatabase'
import { seedCapacity } from '../../test-support/capacityScenario'
const databases: LedgerDatabase[] = []
afterEach(async () => { for (const db of databases.splice(0)) await db.close() })
afterAll(() => state.fixture!.dispose())
it('容量夹具只接受固定规模，拒绝误用且不写正式账本',async () => {
  const db = new LedgerDatabase('capacity_invalid')
  databases.push(db)
  await db.open()
  await expect(seedCapacity(db,9999)).rejects.toThrow('仅允许')
  await expect(seedCapacity(db,10000)).rejects.toThrow('拒绝正式')
  expect((await db.read(sql => sql.query('SELECT count(*) AS n FROM ledger_entry')))[0].n).toBe(0)
})
it.each([10_000,100_000])('固定 %i 条覆盖收支、历史、退款和回收站，保留其他数据集',async count => {
  const db = new LedgerDatabase('probe_scale_'+crypto.randomUUID().replaceAll('-','')+'_main'), other = new LedgerDatabase('capacity_other_'+count)
  databases.push(db,other)
  await db.open(); await other.open()
  const originalCache = (await db.read(sql => sql.query('PRAGMA cache_size')))[0].cache_size
  const otherCache = (await other.read(sql => sql.query('PRAGMA cache_size')))[0].cache_size
  const originalSchema = await db.read(sql => sql.query("SELECT type,name,sql FROM sqlite_master ORDER BY type,name"))
  const cacheStatements: string[] = []
  const actualRun = state.fixture!.sqlite.run.bind(state.fixture!.sqlite)
  const observed = vi.spyOn(state.fixture!.sqlite,'run').mockImplementation(options => {
    if (options.database === db.name && options.statement.startsWith('PRAGMA ')) cacheStatements.push(options.statement)
    return actualRun(options)
  })
  try {
    await seedCapacity(db,count)
  } finally {
    observed.mockRestore()
  }
  expect(cacheStatements).toEqual(['PRAGMA cache_size=-65536',`PRAGMA cache_size=${originalCache}`,'PRAGMA shrink_memory'])
  expect((await db.read(sql => sql.query('PRAGMA cache_size')))[0].cache_size).toBe(originalCache)
  expect((await other.read(sql => sql.query('PRAGMA cache_size')))[0].cache_size).toBe(otherCache)
  expect(await db.read(sql => sql.query("SELECT type,name,sql FROM sqlite_master ORDER BY type,name"))).toEqual(originalSchema)
  const rows = await db.read(sql => sql.query(`SELECT count(*) AS n,
    sum(entry_type='EXPENSE') AS expense,sum(entry_type='INCOME') AS income,
    sum(lifecycle_status='TRASHED') AS trash,count(DISTINCT business_date) AS days FROM ledger_entry`))
  expect(rows[0]).toEqual({ n:count,expense:count/2,income:count/2,trash:count/10-1,days:365 })
  const adjustments = await db.read(sql => sql.query('SELECT count(*) AS n FROM expense_adjustment'))
  expect(adjustments[0].n).toBe(count/20)
  expect((await db.read(sql => sql.query("SELECT count(*) AS n FROM expense_adjustment WHERE id NOT GLOB '????????-????-4???-[89ab]???-????????????'")))[0].n).toBe(0)
  expect((await other.read(sql => sql.query('SELECT count(*) AS n FROM ledger_entry')))[0].n).toBe(0)
  await expect(seedCapacity(db,count)).rejects.toBeDefined()
  expect((await db.read(sql => sql.query('SELECT count(*) AS n FROM ledger_entry')))[0].n).toBe(count)
},30_000)

it('夹具批次失败回滚，并在失败后恢复缓存', async () => {
  const db = new LedgerDatabase('probe_scale_'+crypto.randomUUID().replaceAll('-','')+'_main')
  databases.push(db)
  await db.open()
  const original = (await db.read(sql => sql.query('PRAGMA cache_size')))[0].cache_size
  const originalSchema = await db.read(sql => sql.query("SELECT type,name,sql FROM sqlite_master ORDER BY type,name"))
  await db.read(sql => sql.run(`CREATE TEMP TRIGGER fail_capacity_batch BEFORE INSERT ON ledger_entry
    WHEN NEW.id='00000000-0000-4000-8000-000000000100'
    BEGIN SELECT RAISE(ABORT,'controlled-seed-batch-failure'); END`))
  await expect(seedCapacity(db,10_000)).rejects.toThrow('controlled-seed-batch-failure')
  expect((await db.read(sql => sql.query('PRAGMA cache_size')))[0].cache_size).toBe(original)
  expect((await db.read(sql => sql.query('SELECT count(*) AS n FROM ledger_entry')))[0].n).toBe(2)
  expect(await db.read(sql => sql.query("SELECT type,name,sql FROM sqlite_master ORDER BY type,name"))).toEqual(originalSchema)
})

it('夹具构造保留唯一约束，冲突回滚后恢复全部索引', async () => {
  const db = new LedgerDatabase('probe_scale_'+crypto.randomUUID().replaceAll('-','')+'_main')
  databases.push(db)
  await db.open()
  await db.read(sql => sql.run('CREATE UNIQUE INDEX capacity_unique_guard ON ledger_entry(entry_type)'))
  const schema = await db.read(sql => sql.query("SELECT type,name,sql FROM sqlite_master ORDER BY type,name"))
  await expect(seedCapacity(db,10_000)).rejects.toThrow('UNIQUE constraint failed')
  expect((await db.read(sql => sql.query('SELECT count(*) AS n FROM ledger_entry')))[0].n).toBe(2)
  expect(await db.read(sql => sql.query("SELECT type,name,sql FROM sqlite_master ORDER BY type,name"))).toEqual(schema)
})

it('夹具失败与缓存恢复失败同时保留，不能生成成功结果', async () => {
  const db = new LedgerDatabase('probe_scale_'+crypto.randomUUID().replaceAll('-','')+'_main')
  databases.push(db)
  await db.open()
  const original = (await db.read(sql => sql.query('PRAGMA cache_size')))[0].cache_size
  const primary = new Error('controlled-seed-failure'), cleanup = new Error('controlled-cache-restore-failure')
  const write = vi.spyOn(db,'write').mockRejectedValue(primary)
  const read = db.read.bind(db)
  const observed = vi.spyOn(db,'read').mockImplementation((work,signal) => read(sql => work({ ...sql,
    run: (statement,values) => statement === `PRAGMA cache_size=${original}`
      ? Promise.reject(cleanup) : sql.run(statement,values),
  }),signal))
  try {
    const failure = await seedCapacity(db,10_000).catch(error => error)
    expect(failure).toBeInstanceOf(AggregateError)
    expect(failure.errors).toEqual([primary,cleanup])
  } finally {
    observed.mockRestore()
    write.mockRestore()
    await db.read(sql => sql.run(`PRAGMA cache_size=${original}`))
  }
})
