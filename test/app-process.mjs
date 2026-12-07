import { createApp } from '../server.mjs'

const server = await createApp()
server.listen(process.argv[2], () => process.send('ready'))
