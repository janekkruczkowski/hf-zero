import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export function keyFor(id, name) {
  if (!/^[0-9a-f-]{36}$/.test(id) || !/^([a-z0-9_-]+\.)*[a-z0-9_-]+$/.test(name))
    throw Error('Invalid render object')
  return 'hfzero/' + id + '/' + name
}
function check(key) {
  const parts = key?.split('/')
  if (parts?.length !== 3 || keyFor(parts[1], parts[2]) !== key) throw Error('Invalid storage key')
  return key
}
function ttl(n) {
  if (!Number.isInteger(n) || n < 1 || n > 3600)
    throw Error('Signed URL lifetime must be 1–3600 seconds')
  return n
}
export function fileStore(root) {
  const filename = (key) => path.join(root, check(key))
  return {
    provider: 'local',
    async list(name) {
      const dir = path.join(root, 'hfzero')
      let entries
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch (e) {
        if (e.code === 'ENOENT') return []
        throw e
      }
      const keys = []
      for (const entry of entries) {
        if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue
        const key = keyFor(entry.name, name)
        if (await this.has(key)) keys.push(key)
      }
      return keys
    },
    async put(key, bytes) {
      const target = filename(key),
        temp = target + '.' + randomUUID()
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
      try {
        await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600 })
        await fs.rename(temp, target)
      } finally {
        await fs.rm(temp, { force: true })
      }
    },
    async get(key) {
      return fs.readFile(filename(key))
    },
    async has(key) {
      try {
        await fs.access(filename(key))
        return true
      } catch (e) {
        if (e.code === 'ENOENT') return false
        throw e
      }
    },
    async delete(key) {
      await fs.rm(filename(key), { force: true })
    },
    async clear(id) {
      await fs.rm(path.dirname(filename(keyFor(id, 'check'))), { recursive: true, force: true })
    }
  }
}
export async function s3Store({ bucket, region, client, endpoint, credentials }) {
  if (!bucket) throw Error('S3 bucket required')
  const s3 = await import('@aws-sdk/client-s3'),
    { getSignedUrl } = await import('@aws-sdk/s3-request-presigner')
  const api =
    client ??
    new s3.S3Client({
      region,
      credentials,
      endpoint,
      forcePathStyle: !!endpoint,
      requestChecksumCalculation: 'WHEN_REQUIRED'
    })
  const object = (key) => ({ Bucket: bucket, Key: check(key) })
  return {
    provider: 's3',
    bucket,
    async list(name) {
      const keys = []
      let ContinuationToken
      do {
        const response = await api.send(
          new s3.ListObjectsV2Command({ Bucket: bucket, Prefix: 'hfzero/', ContinuationToken })
        )
        for (const { Key } of response.Contents ?? [])
          if (Key.endsWith('/' + name)) keys.push(check(Key))
        ContinuationToken = response.NextContinuationToken
      } while (ContinuationToken)
      return keys
    },
    async put(key, bytes, type = 'application/octet-stream') {
      await api.send(new s3.PutObjectCommand({ ...object(key), Body: bytes, ContentType: type }))
    },
    async get(key) {
      return Buffer.from(
        await (await api.send(new s3.GetObjectCommand(object(key)))).Body.transformToByteArray()
      )
    },
    async has(key) {
      try {
        await api.send(new s3.HeadObjectCommand(object(key)))
        return true
      } catch (e) {
        if (e.$metadata?.httpStatusCode === 404 || e.name === 'NotFound') return false
        throw e
      }
    },
    async delete(key) {
      await api.send(new s3.DeleteObjectCommand(object(key)))
    },
    async clear(id) {
      const Prefix = keyFor(id, 'marker').split('/').slice(0, -1).join('/') + '/'
      let ContinuationToken
      do {
        const list = await api.send(
          new s3.ListObjectsV2Command({ Bucket: bucket, Prefix, ContinuationToken })
        )
        const Objects = list.Contents?.map(({ Key }) => ({ Key: check(Key) })) || []
        if (Objects.length) {
          const result = await api.send(
            new s3.DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects } })
          )
          if (result.Errors?.length) throw Error('Failed to clean up S3 objects')
        }
        ContinuationToken = list.NextContinuationToken
      } while (ContinuationToken)
    },
    async sign(key, method = 'GET', expires = 300) {
      if (!['GET', 'PUT'].includes(method)) throw Error('Expected GET or PUT')
      const Request = method === 'PUT' ? s3.PutObjectCommand : s3.GetObjectCommand
      return getSignedUrl(api, new Request(object(key)), { expiresIn: ttl(expires) })
    }
  }
}
export async function gcsStore({ bucket, projectId, client }) {
  if (!bucket) throw Error('Cloud Storage bucket required')
  const { Storage } = await import('@google-cloud/storage')
  const container = (client ?? new Storage({ projectId })).bucket(bucket)
  const file = (key) => container.file(check(key))
  return {
    provider: 'gcs',
    bucket,
    async list(name) {
      const [objects] = await container.getFiles({ prefix: 'hfzero/' })
      return objects.filter((o) => o.name.endsWith('/' + name)).map((o) => check(o.name))
    },
    async put(key, bytes, type = 'application/octet-stream') {
      await file(key).save(bytes, { resumable: false, contentType: type, validation: 'crc32c' })
    },
    async get(key) {
      return (await file(key).download())[0]
    },
    async has(key) {
      return (await file(key).exists())[0]
    },
    async delete(key) {
      await file(key).delete({ ignoreNotFound: true })
    },
    async clear(id) {
      await container.deleteFiles({
        prefix: keyFor(id, 'marker').split('/').slice(0, -1).join('/') + '/'
      })
    },
    async sign(key, method = 'GET', expires = 300) {
      if (!['GET', 'PUT'].includes(method)) throw Error('Expected GET or PUT')
      return (
        await file(key).getSignedUrl({
          version: 'v4',
          action: method === 'GET' ? 'read' : 'write',
          expires: Date.now() + ttl(expires) * 1000
        })
      )[0]
    }
  }
}
export async function objectStore(opts) {
  if (opts.store) return opts.store
  if (opts.provider === 'lambda') return s3Store(opts)
  if (opts.provider === 'cloudrun') return gcsStore(opts)
  if (opts.root) return fileStore(opts.root)
  throw Error('Specify an object store')
}
