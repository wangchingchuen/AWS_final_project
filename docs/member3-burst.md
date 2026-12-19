# 實驗三　30 秒固定負載對照

使用獨立的模擬聊天室。每輪先建好所有會話及肖像，再開始計時。5 個聊天使用者在第 0、5、10、15、20、25 秒各送一筆。S、A 組另有 3 人在第 0、10、20 秒各送一張。若上筆尚未完成，記錄為 skipped，不補送。第 30 秒後只等已送出的請求結束。

| 組別 | 聊天 | 生圖 | AWS 實驗配置 |
|---|---|---|---|
| N | 30 筆 | 無 | App 一台 |
| S | 30 筆 | 9 張 | App 一台，最多三張同步生成 |
| A | 30 筆 | 9 張 | App 一台，另一台執行三個 Worker 程序，使用 SQS、S3 及 DynamoDB |

聊天固定模擬 2 秒，生圖固定模擬 5 秒。每組重複三次。兩個生圖方案的並行上限相同，A 額外有獨立 Worker 主機，結果比較的是整套部署。測試不調整機器數量，不觸發故障，也不呼叫外部 AI。

## 本機

使用 Node.js 24 及 Locust。預設透過 uvx 離線執行已快取的 Locust，也可傳入 `--locust .venv/bin/locust`。

```sh
python3 scripts/member3_burst.py --node node
```

本機使用 SQLite、記憶體佇列及三個並行處理槽，同一程序執行 App 和背景任務。這些數據只用來檢查測試流程。原有的多負載測試沿用 run-member3-local.py。

## AWS 隔離測試環境

兩台測試 EC2 使用相同程式版本、Node.js 24、已安裝的專案相依套件及可存取組員三隔離資源的 AWS CLI。使用封存檔時，兩台都設定 MEMBER3_SOURCE_SHA。啟動前核對測試表、桶、主佇列和死信佇列，確保沒有其他消費者。腳本不建立或關閉 EC2，也不切換正式服務。

1. 在獨立 Worker 主機執行 `python3 scripts/run-member3-aws.py workers`。確認有三個不同 PID 的 ready 訊息，保留此終端與工作起訖日誌。
2. 在 App 主機執行 `python3 scripts/run-member3-aws.py burst --locust .venv/bin/locust`。Locust 只連接該主機的 127.0.0.1。每次 A 結束後檢查 SQS 和 DLQ，未清空則停止後續測試。
3. 完成後在 Worker 終端按 Ctrl+C 停止程序。依日誌核對不同 PID 的任務處理時段是否重疊，並另行停止本次專用的測試資源。

## 讀取結果

執行器輸出至 output/member3 下的獨立時間戳目錄。summary.json 保存每輪統計。performance.csv 合併同組三輪成功樣本，時間單位為毫秒，p95 使用最近秩法。成功率分母是實際送出的筆數，另列漏送數與最大發送延遲。非同步每 0.5 秒查詢一次，取圖時間從送出到收到完整圖片，包含輪詢等待。原始 JSONL 包含每次預定與實際提交時間，Locust CSV 保留 HTTP 層統計。可用 `python3 scripts/member3_burst.py --report 結果目錄` 重新彙整。

`node scripts/estimate-couple-cost.mjs --burst` 估算 30 秒分攤與每張增量（USD）。假設 9 張全成功，每台 t3.small 每小時 0.0209 美元，A 組另計 45 次 SQS 請求，每百萬次 0.40 美元。假設使用真實模型時每張另計 0.001266 美元，沿用[既有估價](member3-chat.md)。僅將 Worker 算入 A 組的使用時段，待機、最低計費時間、空輪詢、儲存和網路等未計入，與實際帳單有差異。
