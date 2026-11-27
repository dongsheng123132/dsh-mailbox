import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, openSync, closeSync, writeSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../lib/cli.mjs', import.meta.url))

test('scan 清点 10 万封 mbox，在 64 MiB V8 老生代上限内完成', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mailbox-scan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = openSync(join(dir, 'large.mbox'), 'wx')
  const body = '中文待办'.repeat(32)
  try {
    for (let batch = 0; batch < 100; batch++) {
      let block = ''
      for (let i = 0; i < 1000; i++) {
        const id = (batch * 1000 + i) % 99000
        block += `From a@example.com Mon Jan 1 00:00:00 2024\r\nDate: Mon, 1 Jan 2024 00:00:00 +0000\r\nMessage-ID: <${id}@example.com>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`
      }
      const bytes = Buffer.from(block)
      for (let offset = 0; offset < bytes.length;) offset += writeSync(file, bytes, offset)
    }
  } finally { closeSync(file) }
  const run = spawnSync(process.execPath, ['--max-old-space-size=64', cli, 'scan', dir, '--json'], { encoding: 'utf8', timeout: 30000 })
  assert.equal(run.status, 0, run.stderr.slice(0, 800))
  const stats = JSON.parse(run.stdout)
  assert.equal(stats.total, 100000)
  assert.equal(stats.unique, 99000)
  assert.equal(stats.duplicates, 1000)
  assert.equal(stats.withValidDate, 99000)
  assert.deepEqual(stats.skipped, [])
})

test('scanArchive 与 loadArchive 统计口径逐项一致', async () => {
  const { loadArchive, scanArchive } = await import('../lib/archive.mjs')
  const { fileURLToPath } = await import('node:url')
  const dirs = ['fixtures', 'fixtures-encoding', 'fixtures-subject'].map(
    (d) => fileURLToPath(new URL(`./${d}`, import.meta.url)),
  )
  for (const dir of dirs) {
    const full = await loadArchive(dir)
    const lean = await scanArchive(dir)
    assert.deepEqual(
      { ...lean.stats, skipped: undefined },
      { ...full.stats, skipped: undefined },
      `${dir} 两条路径的统计必须一致`,
    )
  }
})

test('iterateMbox：逐封产出，不依赖整档读入', async () => {
  const { iterateMbox } = await import('../lib/archive.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mailbox-iter-'))
  try {
    const path = join(dir, 'two.mbox')
    const fd = openSync(path, 'wx')
    writeSync(fd, Buffer.from(
      'From a@example.com Mon Jan 1 00:00:00 2024\r\nSubject: one\r\n\r\nbody 1\r\n' +
      'From b@example.com Tue Jan 2 00:00:00 2024\r\nSubject: two\r\n\r\nbody 2\r\n',
    ))
    closeSync(fd)
    const seen = []
    for await (const raw of iterateMbox(path)) seen.push(raw)
    assert.equal(seen.length, 2)
    assert.match(seen[0], /Subject: one/)
    assert.match(seen[1], /Subject: two/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
