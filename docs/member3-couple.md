# 組員 3：AI 合照、背景工作與第三個實驗

## 交付狀態

第一階段的真人／Q 版雙人合照已在共用測試站實際呼叫 Cloudflare FLUX.2 [klein] 4B 成功。原圖 WebP 與加字合照卡 PNG 可以下載。

第二階段的程式包含：工作提交與查詢 API、私人 S3 輸入與結果、DynamoDB 工作狀態、SQS Worker、三次重試後的 DLQ、前端進度與重新整理後續查。若未設定佇列與儲存桶，網站仍使用第一階段的同步 API。AWS 資源與獨立 Worker EC2 需在團隊 Learner Lab 建立後才算完成雲端驗收。

| 功能 | 路徑 | 說明 |
|---|---|---|
| 生圖狀態 | `GET /api/couple/status` | `enabled`、`asyncEnabled`、`provider`；`mock` 表示模擬，不可當真實生圖成果 |
| 同步合照 | `POST /api/couple` | 保留作第三個實驗的 A 組；等待生圖後回傳圖片 |
| 提交工作 | `POST /api/couple/jobs` | B 組；回傳工作 ID 和 `queued`，不等待模型 |
| 查詢工作 | `GET /api/couple/jobs/{id}` | `queued`、`processing`、`completed`、`failed`；完成時回傳 WebP |

兩條路線共用同一個 FLUX.2 模型、1024×768 輸出、真人／Q 版 prompt 和兩張縮小的參考圖。S3 儲存桶不公開；Web App 用自己的聊天室權限查結果。輸入照片存在 `couple/input/`，完成後立即刪除，儲存桶另設一天到期。結果存在 `couple/result/` 七天。DynamoDB 的 `expiresAt` 可啟用 TTL。重送 SQS 訊息時，已完成工作不再呼叫模型。

## CloudShell 建立 AWS 資源

在組長的 Learner Lab，先按 **AWS** 進 Console 的 CloudShell；確認 `aws sts get-caller-identity --query Account --output text` 為團隊帳號 `637423242670`、`aws configure get region` 或命令選項為 `us-east-1`。建置腳本也會先核對帳號，若不一致就停止。不需要貼帳密、Cloudflare Token 或 Parameter Store 值到聊天室。

CloudShell 不需要整個專案。先只做唯讀檢查，確認帳號、資料表與是否已存在合照資源：

```bash
aws sts get-caller-identity --query '{Account:Account,Arn:Arn}' --output table
aws dynamodb describe-table --table-name OnlyYouChat --region us-east-1 --query 'Table.TableStatus' --output text
aws sqs list-queues --queue-name-prefix onlyyou-couple --region us-east-1 --output json
aws s3api list-buckets --query "Buckets[?starts_with(Name, 'onlyyou-couple-')].Name" --output json
```

上述指令不下載檔案、不建立資源。`list-buckets` 若因 Lab 權限不足而拒絕，可先略過並回報錯誤。確認確實缺少資源後，才需要建立；可只取得並檢查[單一建置腳本](../scripts/setup-couple-aws.sh)，不用 clone 專案。若從 GitHub 下載，請固定提交 SHA 並先閱讀內容，**不要用 `curl | bash`**：

```bash
curl --fail --location --output /tmp/onlyyou-couple-setup.sh \
  https://raw.githubusercontent.com/wangchingchuen/AWS_final_project/397d8638e97ae234442019e8536851a155acc012/scripts/setup-couple-aws.sh
sed -n '1,160p' /tmp/onlyyou-couple-setup.sh
AWS_REGION=us-east-1 DYNAMODB_TABLE=OnlyYouChat bash /tmp/onlyyou-couple-setup.sh
```

若 GitHub 是私人儲存庫而無法下載，可在 GitHub 網頁開啟同一檔案，檢查後只把這個檔案上傳 CloudShell。腳本建立專用的私人 S3 bucket、主 SQS queue、DLQ 和重送規則；不修改網站的現有發布版。記下輸出的 `ONLYYOU_COUPLE_BUCKET`、`ONLYYOU_COUPLE_QUEUE_URL`，加到 App 和 Worker 的環境檔。腳本會在尚未啟用 TTL 的表設定 `expiresAt`。**測試 App 和正式 App 若使用不同 DynamoDB 表，不能共用同一條 SQS queue**；分開執行腳本時要分別設定 `ONLYYOU_COUPLE_QUEUE_NAME`、`ONLYYOU_COUPLE_DLQ_NAME` 與 `ONLYYOU_COUPLE_BUCKET`，並讓各自的 Worker 指向正確的表。

先用 App 的 EC2 身分在 Session Manager 驗證權限（與 CloudShell 的權限可能不同）：

```bash
aws sts get-caller-identity
aws sqs get-queue-attributes --queue-url "$ONLYYOU_COUPLE_QUEUE_URL" --attribute-names All --region us-east-1
aws s3api head-bucket --bucket "$ONLYYOU_COUPLE_BUCKET" --region us-east-1
```

若收到 `AccessDenied`，先調整 LabInstanceProfile 或課程允許的角色權限；不要改用個人長期 access key。App 需要 SQS `SendMessage`、S3 `PutObject/GetObject/DeleteObject/ListBucket`、DynamoDB `GetItem/PutItem`；Worker 另外需要 SQS `ReceiveMessage/DeleteMessage/GetQueueAttributes`、SSM `GetParameter` 和既有肖像桶的 S3 讀取。`ListBucket` 讓 S3 對不存在的結果物件回傳 404，以便 Worker 判斷是否需要生圖。主 queue 的 VisibilityTimeout 為 120 秒，Worker 的模型逾時為 45 秒，最多三次接收後送入 DLQ。

Worker 建議用獨立 EC2 或 Worker ASG，放私有子網，不加 ALB Target Group，也不開入站規則。它需能經 NAT 連 Cloudflare API，並能讀 SQS、S3、DynamoDB 和 Parameter Store。正式 App 發布包與 Worker 使用同一 Git SHA。在 Worker 主機把發布包裝到 `/opt/onlyyou`、設定寫入 `/etc/onlyyou/production.env` 後安裝並啟動 [`onlyyou-couple-worker.service`](../deploy/ec2/onlyyou-couple-worker.service)：

```bash
sudo cp deploy/ec2/onlyyou-couple-worker.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now onlyyou-couple-worker.service
sudo journalctl -u onlyyou-couple-worker.service -f
```

App 加入 `ONLYYOU_COUPLE_BUCKET`、`ONLYYOU_COUPLE_QUEUE_URL` 後重新發布。`GET /api/couple/status` 的 `asyncEnabled` 應為 `true`。先用一張授權測試照生成一張，觀察前端狀態依序 `queued → processing → completed`、原圖與合照卡可下載。CloudShell 可查佇列：

```bash
aws sqs get-queue-attributes --queue-url "$ONLYYOU_COUPLE_QUEUE_URL" \
  --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible --region us-east-1
```

若要看 DLQ，使用建置腳本輸出的 `ONLYYOU_COUPLE_DLQ_URL` 查相同屬性。不要把真實使用者照片或 Token 放進測試報告。

## 模型成本與「有／無生圖」

目前生圖費用屬於 **Cloudflare** 帳號，AWS Learner Lab 額度不會支付。[Cloudflare 官方計價](https://developers.cloudflare.com/workers-ai/platform/pricing/)列出每天 10,000 Neurons 的免費額度，超額後（需 Workers Paid）按 Neurons 計費。FLUX.2 [klein] 4B 的單價是每張輸入 512×512 tile 約 US$0.000059、每張輸出 tile 約 US$0.000287；一張兩張輸入、1024×768 輸出的合照約 US$0.00127 的模型用量價值。這是估算，不等於帳單扣款。本機可執行 `node scripts/estimate-couple-cost.mjs --portraits 1 --couples 2` 重算指定張數。查實際用量：登入持有共用 Token 的 Cloudflare 帳號 → **AI → Workers AI → Usage**，對照生成的 UTC 日期與 Neurons；帳單看 Billing。共用帳號會混入其他人的生圖和聊天用量，不能從 AWS CLI 分辨單次請求的實際扣款。

老師問「With/Without Photo generation, what is the difference?」可從 **使用者體驗、聊天延遲、模型用量、AWS 基礎設施成本** 四項回答。`ONLYYOU_COUPLE_ENABLED=0` 讓 App 關閉合照，同時保留聊天；只移除 App 功能並不會自動停止 Worker EC2 或 NAT Gateway，因此無生圖場景的成本比較也要停用專用 Worker。Cloudflare 用量應與 AWS 費用分列。

## 第三個實驗：同步與非同步合照

1. **固定條件。** App 使用同一 Git SHA、相同 EC2 規格與部署區域 `us-east-1`，聊天用 `ONLYYOU_CHAT_PROVIDER=mock`、`MOCK_CHAT_DELAY_MS=2000`。合照用 `ONLYYOU_COUPLE_PROVIDER=mock`、`MOCK_COUPLE_DELAY_MS=5000`，避免大量壓測耗掉共用 Cloudflare 額度；報告清楚標示「模擬生圖」。保留一次真實 Cloudflare 合照作功能展示，與負載實驗數據分開。
2. **固定工作量。** 使用固定種子的 Locust 使用者與既有測試肖像；每輪固定總到達率、相同測試時間及聊天／合照比例，例如每 10 個請求有 9 個聊天、1 個合照。建議 10、50、100 位虛擬使用者各跑 5 分鐘，先 1 分鐘暖機，再記 4 分鐘。不能讓 A 組只送聊天、B 組送聊天加合照。
3. **A 同步組。** 合照送 `POST /api/couple`，每次等 5 秒模型模擬後才收到圖片。聊天同時送 `POST /api/chat`。同步組可以不運行 Worker；App 規格不變。
4. **B 非同步組。** 合照送 `POST /api/couple/jobs`，收到 ID 後每 2 秒查 `GET /api/couple/jobs/{id}`，直到完成。Worker EC2 單獨運行，先固定一台；再可加 Worker ASG 比較佇列增加時的擴容。聊天負載與 A 組完全相同。每組前清空測試資料或使用不同工作 ID，確認 SQS 沒有前一組待處理工作。
5. **收集指標。** 分別記聊天 p95、錯誤率、吞吐量；合照「提交回應時間」與「提交到圖片完成時間」的 p50/p95、完成率；SQS 可見與處理中訊息數、DLQ 數；App／Worker 的 EC2 instance-hours 和 SQS 請求數。每張成功合照的基礎設施成本 = 實驗期間增量 EC2 + SQS + S3 費用 ÷ 成功合照數。模型費用另列。Locust 的輪詢請求要單獨命名，避免混入聊天 p95。
6. **地區檢查。** 核心 A/B 比較先固定壓測機地點，例如同在 `us-east-1`，避免跨洋 RTT 影響結論。另從台灣與美東各做少量相同測試，記錄地點、時間、入口、p95 與錯誤率。現有服務只部署在美東，這是在量測跨區使用體驗，不表示已完成多 Region 備援。
7. **報告結論。** 同步端點的 HTTP 等待時間與非同步端點的提交時間不能直接當作同一種「完成時間」。比較完整工作完成時間，再說明聊天延遲是否真的改善；Node.js 原本會非阻塞等待外部 API，因此預期優勢必須以數據證明。附 Locust CSV／圖、CloudWatch 圖、SQS/DLQ 數、環境與 Git SHA。老師要求的實驗結果不可用純設計圖代替。

實驗 1 的 10／50／100 人 Locust 擴展性測試已由組長完成；組員 3 只需要將 Locust 用在第三個實驗的混合聊天／合照流量。實驗 2 的容錯測試已由組員 2 完成。
