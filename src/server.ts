import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { Store } from './db.ts'

const config = loadConfig()
const store = new Store(join(config.dataDir, 'library.db'))
const server = serve({ fetch: createApp(config, store).fetch, hostname: config.host, port: config.port }, () => {
  console.log(`已启动：${config.baseUrl}`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close()
    store.close()
    process.exit(0)
  })
}
