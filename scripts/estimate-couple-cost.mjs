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

console.log(`肖像 ${portraits} 張 × US$${portraitUsd.toFixed(6)} ≈ US$${(portraits * portraitUsd).toFixed(6)}`)
console.log(`合照 ${couples} 張 × US$${coupleUsd.toFixed(6)} ≈ US$${(couples * coupleUsd).toFixed(6)}`)
console.log(`模型用量估值合計 US$${totalUsd.toFixed(6)}；約 ${totalNeurons.toFixed(2)} Neurons`)
console.log('實際扣款請查看共用 Cloudflare 帳號的 Workers AI Usage 與 Billing；每日免費額度和其他人的用量會影響帳單。')
