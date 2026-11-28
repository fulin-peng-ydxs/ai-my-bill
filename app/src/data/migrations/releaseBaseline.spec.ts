import { expect, it } from 'vitest'
import config from '../../../../config/ios-release.json'
import baseline from '../../../../config/ios-release-baseline.json'
import { migrations, publishedSchemaVersions } from './index'

it('已交付 schema 9 保留，当前 App 与迁移/备份版本分别核对', () => {
  expect(publishedSchemaVersions).toContain(baseline.schemaVersion)
  expect(migrations.at(-1)?.version).toBe(config.schemaVersion)
  expect(config.backupFormatVersion).toBe(baseline.backupFormatVersion)
  expect(baseline).toMatchObject({ version: '0.1.0', build: 3, schemaVersion: 9, backupFormatVersion: 1 })
})
