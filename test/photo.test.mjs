import assert from 'node:assert/strict'
import test from 'node:test'
import { cropRect, filmDate } from '../public/photo.js'

test('日期以裝置當地時間為準，月份和日期補零', () => {
  assert.equal(filmDate(new Date(2026, 0, 9, 0, 1)), '2026.01.09')
  assert.equal(filmDate(new Date(2026, 11, 31, 23, 59)), '2026.12.31')
})

test('原始比例保留整張照片，放大後從原圖中央裁切', () => {
  const center = { x: 600, y: 800 }
  assert.deepEqual(cropRect(1200, 1600, 3 / 4, 1, center), { x: 0, y: 0, w: 1200, h: 1600 })
  assert.deepEqual(cropRect(1200, 1600, 1, 2, center), { x: 300, y: 500, w: 600, h: 600 })
})

test('橫幅照片裁成人像時，拖曳不能超出原始圖片', () => {
  const rect = cropRect(1600, 1200, 3 / 4, 2, { x: 2000, y: -50 })
  assert.deepEqual(rect, { x: 1150, y: 0, w: 450, h: 600 })
})
