import { S3Client, HeadObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm'
import { ChatError } from './session.mjs'
import { createPortraitService, renderPortrait } from './portrait.mjs'

export function awsPortraits(env) {
  const options = { region: env.AWS_REGION || 'us-east-1' }
  const s3 = new S3Client(options)
  const ssm = env.ONLYYOU_CLOUDFLARE_PARAMETER ? new SSMClient(options) : null
  const key = id => ({ Bucket: env.ONLYYOU_PORTRAIT_BUCKET, Key: 'portraits/' + id })
  const images = {
    async exists(id) {
      try { await s3.send(new HeadObjectCommand(key(id))); return true }
      catch (error) {
        if (error.$metadata?.httpStatusCode === 404) return false
        throw error
      }
    },
    async put(id, { bytes, type }) {
      try { await s3.send(new PutObjectCommand({ ...key(id), Body: bytes, ContentType: type, IfNoneMatch: '*' })) }
      catch (error) { if (error.$metadata?.httpStatusCode !== 412) throw error }
    },
    async read(id) {
      try {
        const out = await s3.send(new GetObjectCommand(key(id)))
        return { bytes: await out.Body.transformToByteArray(), type: out.ContentType }
      } catch (error) {
        if (error.$metadata?.httpStatusCode === 404) throw new ChatError(404, '找不到肖像。')
        throw error
      }
    }
  }
  return {
    ...createPortraitService(images, async description => {
      let credentials = { accountId: env.CLOUDFLARE_ACCOUNT_ID, token: env.CLOUDFLARE_API_TOKEN }
      if (ssm) {
        const out = await ssm.send(new GetParameterCommand({ Name: env.ONLYYOU_CLOUDFLARE_PARAMETER, WithDecryption: true }))
        credentials = JSON.parse(out.Parameter.Value)
      }
      return renderPortrait(credentials, description)
    }),
    close() { s3.destroy(); ssm?.destroy() }
  }
}
