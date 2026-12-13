# 組員 3｜AI 合照與非同步效能

組員 3 維護 AI 雙人合照、可下載合照卡，以及同步／非同步處理的第三個實驗。正式站的同步合照由使用者完成操作驗收；本機以 Locust 比較無生圖、同步合照與模擬背景工作。AWS 測試主佇列、DLQ、合照儲存桶及測試資料表已建立；測試部署、Worker 與雲端實測仍待完成。本機數字不能當成雲端結果。更新日期：2026-12-13。

| 交付項目 | 現況 | 驗收方式 |
|---|---|---|
| 真人與 Q 版雙人合照、下載原圖與合照卡 | 正式站同步合照可生成；團隊測試站曾生成兩種樣式。 | 實際操作兩種樣式並下載圖片。 |
| SQS 非同步合照程式 | App 提交／查詢、Worker、S3 輸入／結果與 DLQ 重試邏輯已備妥；團隊 Learner Lab 已建立主佇列、DLQ、合照儲存桶及測試資料表。 | 本機測試 17/17 通過；測試部署、Worker 與 AWS 端到端驗收仍待完成。 |
| 第三個實驗：有／無生圖、同步／非同步 | 已完成九輪本機模擬 Locust 預跑與高負載校準；AWS 實測待完成。 | 下表有聊天 p95、圖片提交／完成時間、錯誤與原始 CSV。 |
| 成本與地區對照 | Cloudflare 免費額度與每張模型用量已有公開單價估算；實際帳單和台灣／美東延遲待測。 | 共用 Cloudflare Usage、AWS 計費資料與兩地量測。 |

## 本機 Locust 對照實測

**2026-12-13 本機預跑完成。** Node 24.22.3、Locust 2.48.0，App 綁定 `127.0.0.1`，聊天固定模擬延遲 2 秒，合照固定模擬延遲 5 秒。N 關閉生圖；S 在 App 同步處理；A 使用**記憶體佇列與單一模擬 Worker**，不是 AWS SQS。每輪送流量 60 秒，使用新的本機 SQLite 記憶體資料庫和合成圖片。低、中負載取自[九輪原始摘要](evidence/member3-local-2026-12-13/initial/summary.json)；高負載因初輪聊天速率低於目標 5% 範圍而校準重跑，取自[校準摘要](evidence/member3-local-2026-12-13/calibrated/summary.json)。測試時 App 基底版本為 `e32f2f6`，本機壓測腳本為未提交工作檔。

| 目標聊天 RPS | 模式 | 聊天筆數／失敗 | 聊天 p95 | 合照提交／成功 | 提交 p95 | 圖片完成 p95 | 等候佇列峰值 |
|---:|---|---:|---:|---:|---:|---:|---:|
| 2 | N | 116／0 | 2003 ms | — | — | — | — |
| 2 | S | 116／0 | 2002 ms | 3／3 | 5196 ms | 5196 ms | — |
| 2 | A | 116／0 | 2003 ms | 3／3 | 14 ms | 5600 ms | 1 |
| 5 | N | 285／0 | 2001 ms | — | — | — | — |
| 5 | S | 284／0 | 2001 ms | 6／6 | 5100 ms | 5100 ms | — |
| 5 | A | 284／0 | 2100 ms | 6／6 | 2 ms | 13705 ms | 2 |
| 10 | N | 587／0 | 2002 ms | — | — | — | — |
| 10 | S | 584／0 | 2002 ms | 12／11，1 次 HTTP 429 | 5162 ms | 5162 ms | — |
| 10 | A | 605／0 | 2000 ms | 12／12，含停止送新工作後完成的 3 張 | 5 ms | 20000 ms | 3 |

高負載同步組的失敗是程式同時最多處理 3 張合照所回的 [HTTP 429 紀錄](evidence/member3-local-2026-12-13/calibrated/10rps_S_failures.csv)。高負載 A 組啟用 Locust `--stop-timeout 60`，使已開始的合照輪詢到完成；因此該輪聊天筆數包含停止送新工作後的回覆，不能直接以 605÷60 當作實際 RPS。此表報告每個 API 的 p95，不使用 Locust 的 Aggregated p95。[低負載 CSV](evidence/member3-local-2026-12-13/initial/2rps_A_stats.csv) · [中負載 CSV](evidence/member3-local-2026-12-13/initial/5rps_A_stats.csv) · [高負載 CSV](evidence/member3-local-2026-12-13/calibrated/10rps_A_stats.csv)

**本機觀察：** 三組聊天 p95 都約 2.0–2.1 秒，尚無證據顯示非同步明顯改善聊天延遲。A 的提交 API 比 S 快，但單一 Worker 排隊使完整圖片完成時間較長。這批每輪僅 3–12 張合照、未按雲端計畫暖機或持續 5–12 分鐘；圖片 p95 只供預跑檢查。記憶體佇列沒有 SQS 網路和 AWS 計費，不能推算雲端成本。

在專案根目錄重跑本機預跑時，先確認 Node.js 24 與 `uv` 已安裝，第一次執行 `uvx --from locust locust --version` 取得 Locust。之後執行 `python3 scripts/run-member3-local.py --node /你的/Node24/路徑 --duration 60`。腳本固定只向 `127.0.0.1:8765` 發流量，CSV、錯誤與 Worker 日誌會寫入當天的 `docs/evidence/member3-local-日期/initial/`；每輪重建本機測試 App。

## 對照原計畫｜組員 3 還缺什麼

| 計畫項目 | 已有證據 | 尚待交付 |
|---|---|---|
| 同步 AI 合照、真人與 Q 版 | 使用者已在正式站生成合照；團隊測試站曾各生成一張 1024×768 真實合照，原圖 WebP 和合照卡 PNG 可下載。 | 功能已驗收；正式站耗時和錯誤率尚未作多人測量。 |
| SQS 非同步合照 | App 提交／查詢、Worker、S3 與 DLQ 程式在 `codex/async-couple-photo`；Node 24 的 8 個測試檔共 17/17 通過。測試主佇列、DLQ、合照儲存桶與資料表已建立。[CloudShell 建置輸出](evidence/member3-aws-2026-12-13/resource-setup.txt) | 測試 App／Worker 與 AWS 端到端待完成；測試站尚未顯示 `asyncEnabled:true`。 |
| 第三個實驗：聊天 p95 與合照完成時間 | 已完成上方九輪本機模擬預跑。 | 隔離 AWS 測試站的 N／S／A 九輪 Locust、SQS 指標及雲端成本待測；不能把本機結果寫成 AWS 結論。 |
| 老師的有／無生圖與地區問題 | 已計算免費額度下的理論張數，規劃同聊天量的 N／S／A 對照及台灣／美東小樣本測量。 | 共用 Cloudflare 實際 Usage、AWS 帳單和跨地區延遲待蒐集。 |

## 一、SQS 非同步合照：逐步驗收

只在專用測試環境做停 Worker 或 DLQ 注入；正式站已有可用的同步合照，這些故障測試不在正式站執行。CloudShell 只用 AWS CLI，不需要 clone 整個專案。測試 App 與 Worker 應指向同一個測試 DynamoDB 表、S3 bucket 和 SQS 主 queue，與正式資料分開。

**2026-12-13 資源建立結果：** 使用者在團隊帳號 `637423242670` 的 CloudShell 建立 `onlyyou-couple-jobs-m3`、`onlyyou-couple-dlq-m3`、私人儲存桶 `onlyyou-couple-637423242670-us-east-1` 及測試表 `OnlyYouChatMember3Test`。[使用者提供的 AWS CLI 建置輸出](evidence/member3-aws-2026-12-13/resource-setup.txt)確認 S3 四項公開存取封鎖、測試表 `ACTIVE` 且主鍵為字串 `pk`／`sk`、主佇列 120 秒可見性逾時及指向 DLQ 的三次接收重送規則。此輸出只證明資源設定，不代表 App／Worker 已使用它們。本機重新查團隊測試站 `http://3.87.93.2:8000/api/couple/status`，仍只得到 `{"enabled":true}`，未有 `asyncEnabled:true`。

**隔離實驗準備：** 已寫好 [AWS 模擬服務入口](../scripts/experiment-aws.mjs)與 [Locust 執行器](../scripts/run-member3-aws.py)，固定只接受上述組員 3 的 DynamoDB 表、S3 桶與 SQS 佇列。它使用真正的 AWS 排隊、狀態及儲存，聊天、肖像與合照輸出為模擬資料，不會讀 Cloudflare Token 或呼叫模型。程式尚未部署或跑過 AWS，因此此段不算實測證據。預定放在閒置的 `onlyyou-locust` t3.small，與既有 `onlyyou-web` 驗收入口和正式 ASG 分開；同一台機器兼任 App、Worker 與 Locust，最後結果需註明同機負載限制。

1. **核對現有資源（唯讀）。** 在團隊 Learner Lab CloudShell 確認帳號 `637423242670` 和區域 `us-east-1`，使用 `aws sqs get-queue-url --queue-name onlyyou-couple-jobs-m3 --region us-east-1` 取得主佇列 URL。記錄 App／Worker Git SHA、EC2 規格、bucket、測試表與測試開始時間。上述資源已建立，無須再執行預設名稱不同且會操作 DynamoDB TTL 的 `scripts/setup-couple-aws.sh`。先確認測試站已部署此分支的非同步程式；正式站只有同步合照可用，不能直接測 SQS。
2. **核對服務設定。** 測試 App 的 `GET /api/couple/status` 應回傳 `enabled:true`、`asyncEnabled:true`。第一次驗證設 `ONLYYOU_COUPLE_PROVIDER=mock` 與 `MOCK_COUPLE_DELAY_MS=5000`，避免消耗 Cloudflare 額度。Worker 的日誌應顯示服務在運作，SQS 主 queue 的 `RedrivePolicy` 應指向測試 DLQ、`maxReceiveCount=3`；S3 bucket 應封鎖公開存取。若 `asyncEnabled` 不為 true，先停在這一步。
   取得主 queue URL 後，可用 `aws sqs get-queue-attributes --queue-url "$ONLYYOU_COUPLE_QUEUE_URL" --attribute-names All --region us-east-1` 檢查重試規則與 `ApproximateNumberOfMessages`、`ApproximateNumberOfMessagesNotVisible`。測試 Worker 所在機器才執行 `node scripts/couple-worker.mjs`；CloudShell 僅查 AWS 狀態。
3. **驗證排隊。** 在**測試 Worker**暫停服務，使用已有角色肖像的測試聊天室，上傳授權的示範照片並送出一筆 Q 版合照。瀏覽器網路面板應看到 `POST /api/couple/jobs` 立即回傳 `id` 和 `queued`；`GET /api/couple/jobs/{id}` 應仍是 `queued`。記下 job ID 和提交時間。SQS 主 queue 的可見訊息數應增加；此時不能宣稱圖片已完成。
4. **驗證處理與下載。** 重新啟動測試 Worker。輪詢同一 job ID，觀察 `processing → completed`；下載原始 WebP 和合照卡 PNG，檢查圖片能開啟且有兩人。以 `aws s3api head-object --bucket "$ONLYYOU_COUPLE_BUCKET" --key "couple/result/$JOB_ID.webp" --region us-east-1` 確認結果存在；輸入物件 `couple/input/$JOB_ID` 應在完成後刪除。主 queue 應回到零筆，DLQ 應維持零筆。由於 Worker 可能處理很快，未看到瞬間的 `processing` 不單獨判失敗；以 API 最終狀態和日誌為準。
5. **核對重試與 DLQ。** 先確認 queue 的重送規則，再在**隔離測試 queue**放入一筆無效 UUID 的假工作；Worker 應記錄錯誤、不呼叫 Cloudflare，經三次接收後由 SQS 移到 DLQ。主 queue 的 visibility timeout 是 120 秒，因此這一步可能需要數分鐘。記錄主 queue、DLQ 的訊息數及 Worker 日誌；不要把假訊息送進正式 queue。SQS 的可見／處理中訊息數是近似值，不要求每秒精確等於預期。[SQS 指標說明](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-available-cloudwatch-metrics.html)
6. **最後做一張真實非同步合照。** 前面全通過後，短暫切回 `ONLYYOU_COUPLE_PROVIDER=cloudflare`，只送一張授權測試照，確認最後下載的是真實合照而非模擬圖。記錄提交時間、完成時間、樣式與是否成功；之後恢復測試設定。這一步會使用共用 Cloudflare 額度。

### SQS 驗收紀錄（實測後填入）

| 日期、環境與 Git SHA | `asyncEnabled` | Queue／DLQ 設定 | 排隊→完成 | S3 結果／輸入清理 | 下載 | 真實模型 | 結論與證據位置 |
|---|---|---|---|---|---|---|---|
| 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 |

## 二、第三個實驗：同步、非同步與無生圖

### 比較什麼

| 組別 | 合照設定 | 相同聊天流量下測什麼 | 額外資源 |
|---|---|---|---|
| N：無合照 | `ONLYYOU_COUPLE_ENABLED=0`，不送合照請求 | 聊天 p95、錯誤率、吞吐量的基準 | 不運行專用 Worker |
| S：同步合照 | `POST /api/couple` | 聊天 p95 是否受混合負載影響；合照從提交到回圖的時間 | App 等待模型回覆，不用 SQS Worker |
| A：非同步合照 | `POST /api/couple/jobs`，再輪詢狀態 | 聊天 p95、提交回應時間、排隊與完整圖片完成時間 | SQS、S3、1 台 Worker EC2 |

三組保持相同的 App Git SHA、App EC2 數量與規格、`us-east-1`、測試照片尺寸、角色肖像及聊天內容。聊天設 `ONLYYOU_CHAT_PROVIDER=mock`、`MOCK_CHAT_DELAY_MS=2000`；S/A 的圖片設 `ONLYYOU_COUPLE_PROVIDER=mock`、`MOCK_COUPLE_DELAY_MS=5000`。模擬圖只能測系統處理，不能當作真實生圖品質證據。N/S/A 的聊天到達率必須相同；S 與 A 的合照到達率也必須相同。Locust 的輪詢請求另記，不能混進聊天 p95。

若老師要排除「只是多了 HTTP 請求」的影響，可在中負載加一輪 N'：關閉合照，但把原本每秒 0.10 筆合照改為 0.10 筆聊天。這使總請求率和 S/A 接近，再比較圖片工作本身帶來的變化；N' 不取代 N 的使用者情境比較。

建議在隔離測試站用 Locust 發三種負載：每秒 **2、5、10 筆聊天**，S/A 同時分別每秒 **0.04、0.10、0.20 筆合照**，讓合照約佔混合請求的 2%；N 組維持相同聊天率但不送合照。每組先暖機 1 分鐘，低負載再測 12 分鐘，中、高負載各測 5 分鐘；每個負載各跑 N、S、A，總共九輪。低負載拉長是為了累積約 29 張合照，避免 p95 只靠幾張圖片。使用足夠的虛擬使用者維持目標到達率，並從 CSV 核對實際 RPS；若與目標差超過 5%，調整虛擬使用者與等待時間後重跑該輪。每輪使用不同測試聊天室；合照聊天室須預先有肖像，不能在壓測中呼叫真實肖像模型。A 組每輪結束後等待 queue 排空，再跑下一輪。Locust 可用 `--headless --run-time <時間> --csv <前綴>` 匯出統計檔。[Locust 無介面執行](https://docs.locust.io/en/stable/running-without-web-ui.html)、[CSV 設定](https://docs.locust.io/en/stable/configuration.html)

**測量方式：** 聊天 p95 只計 `POST /api/chat`；合照分開記「提交 API p95」和「從提交到 `completed` 的 p50/p95」。另記聊天／合照成功率、實際 RPS、SQS 可見與處理中訊息、最老訊息年齡、DLQ 訊息、App／Worker EC2 運行時間。同步合照的 HTTP 回覆時間與非同步的「立即收到 job ID」不是同一種完成時間，必須另比較完整圖片完成時間。可附 CloudWatch 圖、Locust CSV 與 Worker 日誌。高負載若出現佇列積壓，停止發送新工作後最多再觀察 10 分鐘；尚未完成的工作要計入未完成率，不能從統計中刪掉。若聊天 p95 沒有明顯改善，也如實報告；Node.js 等待 Cloudflare 回覆時本來就是非阻塞的，非同步主要可能改善請求連線佔用與排隊管理。

### 第三個實驗結果（不得先填預期數字）

| 聊天目標 RPS | 組別 | 實際聊天 RPS | 聊天 p95 (ms) | 聊天錯誤率 | 合照提交 p95 (ms) | 完成時間 p50／p95 (s) | 合照成功／提交 | 最高 queue 待處理 | DLQ | AWS 增量成本／成功張數 |
|---:|---|---:|---:|---:|---:|---|---|---:|---:|---:|
| 2 | N | 待測 | 待測 | 待測 | 不適用 | 不適用 | 不適用 | 不適用 | 不適用 | 待測 |
| 2 | S | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 不適用 | 不適用 | 待測 |
| 2 | A | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 |
| 5 | N | 待測 | 待測 | 待測 | 不適用 | 不適用 | 不適用 | 不適用 | 不適用 | 待測 |
| 5 | S | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 不適用 | 不適用 | 待測 |
| 5 | A | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 |
| 10 | N | 待測 | 待測 | 待測 | 不適用 | 不適用 | 不適用 | 不適用 | 不適用 | 待測 |
| 10 | S | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 不適用 | 不適用 | 待測 |
| 10 | A | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 | 待測 |

成本計算：同一測試時段的 **A 相對 S** 增量基礎設施成本，主要是 Worker EC2 運行時間、SQS 請求、S3 儲存與請求；既有 App、ALB、NAT 的固定成本不要全部算到合照。若測試額外建立 NAT，才把那筆增量列入。每張成本 = 該輪增量成本 ÷ 成功完成張數。Cloudflare 模型費用另列，模擬生圖輪次的模型費用為零。即使 Cloudflare 推論落在免費額度，常駐 Worker EC2 仍可能計費；SQS 有每月免費請求額度，但要看團隊帳號整體用量。[EC2 計費](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-on-demand-instances.html)、[SQS 計價](https://aws.amazon.com/sqs/pricing/)、[S3 計價](https://aws.amazon.com/s3/pricing/)

## 三、老師的「有／無生圖」：免費額度與實際差異

目前使用 Cloudflare Workers AI 的 FLUX.2 [klein] 4B。依 [Cloudflare 官方計價](https://developers.cloudflare.com/workers-ai/platform/pricing/)（2026-12-13 查核），Workers AI **每個帳號每天有 10,000 Neurons 免費額度**，於 **00:00 UTC／台灣 08:00** 重置。Workers Free 超過額度後請求會失敗；Workers Paid 超額部分按 **US$0.011／1,000 Neurons** 計費。這是 Cloudflare 的額度，與 AWS Learner Lab 餘額分開。

| 目前程式的圖片 | 保守 tile 假設 | 推論用量估計 | 超額後的模型價值 |
|---|---|---:|---:|
| 角色肖像 768×1024 | 4 個輸出 512×512 tile | 約 104.20 Neurons | 約 US$0.001148 |
| 一張雙人合照 1024×768 | 2 張小於 512×512 的輸入圖 + 4 個輸出 tile | 約 114.94 Neurons | 約 US$0.001266 |

若**完全沒有其他 AI 用量**，理論上 `⌊10000 ÷ 114.94⌋ = 87` 張合照；若當天先生成 1 張角色肖像，理論上約 **86 張**。這是目前尺寸與公開 tile 單價推算，不是 Cloudflare 對團隊帳號保證的張數；聊天 Gemma、其他成員的肖像與合照也共用額度，實際可用張數會更少，還可能受速率限制。先前測試的 1 張肖像 + 2 張合照，模型用量估值約 **US$0.00368／334.08 Neurons**；實際扣款要在持有共用 Token 的 Cloudflare 帳號 **AI → Workers AI → Usage／Billing** 查，不可從 AWS CLI 判斷。本機可用 `node scripts/estimate-couple-cost.mjs --portraits 1 --couples 2` 重算估值。

因此「無生圖」省下的不只是 Cloudflare 每張模型用量；若關閉專用 Worker，還可能省 AWS 常駐運算和佇列／儲存請求。「有生圖」提供額外功能，但要報告圖片完成等待時間、聊天 p95 是否受影響，以及在免費額度內外的成本。結論以第二節九輪實測和 Cloudflare 實際用量為準。

## 四、不同地區的使用者

目前 App 在 AWS `us-east-1`，不宣稱多 Region 部署。核心 N/S/A 比較固定從同一地點發壓，避免跨洋網路延遲混入架構差異。另從台灣與美東各做少量相同的 `GET /health`、聊天及一張合照操作，記錄地點、時間、入口、p95 與錯誤率；這回答不同地區的使用體驗，不需要為此另建一套多 Region 系統。

| 來源地區與時間 | 入口 | 操作 | p95／完成時間 | 錯誤率 | 備註 |
|---|---|---|---|---|---|
| 台灣：待測 | 待測 | 待測 | 待測 | 待測 | 待測 |
| 美東：待測 | 待測 | 待測 | 待測 | 待測 | 待測 |

## 實測證據清單

- [x] SQS／S3／測試表建置輸出、測試帳號與資源名稱（不記錄 Token、密碼、原始照片）。
- [ ] 一筆排隊→完成的 job ID、時間戳、API 狀態、圖片下載與 S3 檢查。
- [ ] DLQ 重試規則與隔離測試的截圖或 CLI 輸出。
- [ ] 九輪 Locust CSV、CloudWatch／SQS 圖與各輪 App／Worker 配置。
- [ ] Cloudflare 用量前後對照，以及 AWS 成本估算的價格、時數與假設。
- [ ] 台灣／美東小樣本延遲對照與最後結論。
