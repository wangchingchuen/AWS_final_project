// Cloudflare Workers AI FLUX.2 [klein] 4B public unit prices checked 2026-12-13.
// Usage estimate only; actual account charges depend on the daily free allocation.
const inputTileUsd = 0.000059
const outputTileUsd = 0.000287
const inputTileNeurons = 5.37
const outputTileNeurons = 26.05

function count(flag, fallback) {
  const index = process.argv.indexOf(flag)
  if (index < 0) return fallback
  const value = Number(process.argv[index + 1])
  if (!Number.isSafeInteger(value) || value < 0) throw Error(`${flag} needs a nonnegative integer`)
  return value
}

const portraits = count('--portraits', 1)
const couples = count('--couples', 2)
// Current app: portrait output 768x1024; couple uses two <=448px inputs and 1024x768 output.
const portraitTiles = 4
const coupleInputTiles = 2
const coupleOutputTiles = 4
const portraitUsd = portraitTiles * outputTileUsd
const coupleUsd = coupleInputTiles * inputTileUsd + coupleOutputTiles * outputTileUsd
const portraitNeurons = portraitTiles * outputTileNeurons
const coupleNeurons = coupleInputTiles * inputTileNeurons + coupleOutputTiles * outputTileNeurons
const totalUsd = portraits * portraitUsd + couples * coupleUsd
const totalNeurons = portraits * portraitNeurons + couples * coupleNeurons

if (!process.argv.includes('--burst')) {
  console.log(`肖像 ${portraits} 張 × US$${portraitUsd.toFixed(6)} ≈ US$${(portraits * portraitUsd).toFixed(6)}`)
  console.log(`合照 ${couples} 張 × US$${coupleUsd.toFixed(6)} ≈ US$${(couples * coupleUsd).toFixed(6)}`)
  console.log(`模型用量估值合計 US$${totalUsd.toFixed(6)}；約 ${totalNeurons.toFixed(2)} Neurons`)
  console.log('實際扣款請查看共用 Cloudflare 帳號的 Workers AI Usage 與 Billing；每日免費額度和其他人的用量會影響帳單。')
} else {
  // Scenario estimates only. Use the same 30-second allocation for all three arms.
  const ec2 = 0.0209 * 30 / 3600
  const photos = 9
  const queue = photos * 5 * 0.40 / 1_000_000
  console.error('30 秒情境估算，假設 9 張皆成功，單位 USD。僅含 EC2、SQS 和選用的模型費用。')
  console.log('模式,模擬總額,真實模型總額,真實模型相較純聊天增加,每張增量含模型,每張增量不含模型')
  for (const mode of ['N', 'S', 'A']) {
    const extra = mode === 'A' ? ec2 + queue : 0
    const increase = mode === 'N' ? 0 : extra + photos * coupleUsd
    const values = [ec2 + extra, ec2 + increase, increase]
    if (mode !== 'N') values.push(increase / photos, extra / photos)
    console.log([mode, ...values.map(v => v.toFixed(8))].join(',') + (mode === 'N' ? ',,' : ''))
  }
}
