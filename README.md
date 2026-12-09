# OnlyYou

OnlyYou 是一個粉色系的伴侶聊天室 Web Service，讓使用者自訂角色，在課業忙碌時也能有自己的聊天空間。初版已部署到課程的 AWS Academy Learner Lab。

## 程式功能

| 功能 | 目前可操作的內容 |
|---|---|
| 自訂伴侶 | 編輯名字、個性背景和說話語氣。背景顯示在角色卡，Gemma 會依角色設定回覆。 |
| 生成角色肖像 | 在伴侶設定輸入外觀描述後手動生成。啟用時由 Cloudflare Workers AI 的 FLUX.2 [klein] 4B 出圖，S3 保存圖片，DynamoDB 會話記錄肖像識別碼。角色卡、頭像及合照卡共用這張圖。 |
| 文字聊天 | 後端設定 Cloudflare Workers AI 憑證後，Gemma 4 會參考同一會話最近四輪對話，以繁體中文回覆。完成一輪對話增加 2 點好感度。本機也可使用模擬聊天。 |
| 語音聊天 | 支援瀏覽器語音辨識和回覆朗讀。功能取決於瀏覽器、權限和連線環境，公開 HTTP 下的麥克風功能可能受限。 |
| 合照卡 | 在瀏覽器用自己的照片與目前的角色肖像製作合照卡，可選兩種樣式並下載 PNG。照片在瀏覽器內處理。 |
| 排程訊息 | 設定或取消伴侶訊息。開著頁面時，到期就送達。關頁期間到期的訊息會在重新開啟後補送。 |
| 會話資料 | 角色設定、好感度和新對話由後端儲存。開發時可用 SQLite，設定 DynamoDB 後多台 App 可共用會話。排程和升級前的聊天記錄留在原瀏覽器。 |
| 帳號登入 | 設定 Cognito 後，從原本聊天的瀏覽器登入並選擇連結訪客對話。同一帳號在另一台裝置登入即可接續聊天。 |

### 本機執行

使用 Node.js 24。單機開發模式使用內建 SQLite，直接啟動即可。使用 DynamoDB 時先安裝 npm 依賴。

```powershell
npm.cmd start
```

開啟 [本機 OnlyYou](http://127.0.0.1:8000/)。

- [server.mjs](server.mjs) 提供靜態頁面、健康檢查、聊天與會話 API。本機設定伺服器環境變數 `CLOUDFLARE_ACCOUNT_ID` 和 `CLOUDFLARE_API_TOKEN` 後，重新啟動即可使用 Gemma。無憑證時預設使用模擬聊天。壓測時可設定 `ONLYYOU_CHAT_PROVIDER=mock`，並用 `MOCK_CHAT_DELAY_MS` 調整模擬延遲。
- [組員 2 聊天與資料](docs/member2-chat.md) 包含 DynamoDB 資料設計、本機建表、雙程序容錯驗收及與組員 1 的整合步驟。
- [public/](public/) 包含聊天介面、粉色響應式版面、原創示範肖像和瀏覽器互動。

## EC2 部署

| 項目 | 目前設定 |
|---|---|
| 執行環境 | AWS Academy Learner Lab 的 `us-east-1`，單台 `onlyyou-web` EC2，Amazon Linux 2023 + Node.js 24 |
| 網路 | 使用預設 VPC 與公開 IPv4。SSH 的 TCP 22 限管理者 IP，網站的 TCP 8000 對公開 IPv4 開放。 |
| 網站入口 | [固定 HTTPS 聊天室](https://orn46aqoajd7by46c56hljcace0lmlfr.lambda-url.us-east-1.on.aws/)。EC2 目前的 HTTP 網址可供既有訪客連結對話。 |
| 上線驗證 | 從 EC2 外部確認首頁回傳 HTTP 200，`/health` 回傳 `{"status":"ok"}`。 |
| GitHub 同步 | EC2 使用單一 repo 的唯讀 SSH Deploy Key。systemd 計時器每分鐘檢查 `main`。有新提交時執行檢查、切換版本並重啟服務，健康檢查失敗會嘗試回復前一版。 |

首次安裝、註冊 Deploy Key 和管理服務的指令見 [EC2 部署與 GitHub 同步](deploy/ec2/README.md)。

### 確認 GitHub 更新已上線

推送到 GitHub `main` 後，在 EC2 執行以下指令。部署成功會顯示 `Deployed <SHA>`，目前版本的 SHA 也會出現在發布目錄路徑末尾。

```bash
systemctl --user list-timers onlyyou-update.timer
journalctl --user -u onlyyou-update.service -n 20 --no-pager
readlink "$HOME/.local/share/onlyyou/current"
curl -fsS http://127.0.0.1:8000/health
```

### Learner Lab 停機與重開

Lab 結束時 EC2 會停機，網站和同步暫停。下次 **Start Lab** 後，服務和計時器會隨 EC2 開機恢復，並在下一次檢查時抓取 `main` 的更新。若公開 IPv4 改變，從 EC2 Console 複製新地址來更新網站連結和 SSH 指令即可。

## AWS 提案架構與後續實驗

以下是期末專案的目標架構。現有部署是單台 EC2，完整架構與實驗仍待實作或驗證。

```mermaid
flowchart LR
  U[瀏覽器] --> CF[CloudFront]
  U --> ID[Cognito]
  CF -->|靜態資產 OAC| S[S3]
  CF -->|API 停用快取| LB[跨兩個 AZ 的 ALB]
  subgraph VPC
    LB --> A[AZ A 的 EC2 App]
    LB --> B[AZ B 的 EC2 App]
    W[EC2 Worker ASG]
  end
  A & B --> D[DynamoDB 會話與工作狀態]
  A & B --> AI[Bedrock / Polly / Transcribe]
  A & B --> Q[SQS 合照佇列]
  Q --> W
  Q --> DLQ[DLQ 與 CloudWatch 告警]
  DLQ --> SNS[SNS]
  W --> AI & S & D
  E[EventBridge Scheduler] --> L[Lambda]
  L --> D
```

- App 由 EC2 Auto Scaling Group 跨可用區執行，外部會話寫入 DynamoDB。ALB 以 /health 檢查服務。靜態檔可移至 S3，維持同源 API 路徑。
- ALB security group 限制 CloudFront origin-facing prefix list，並在 ALB listener 驗證 CloudFront 的自訂來源標頭，以區分不同 distribution。App 在 8000 僅允許 ALB security group。Worker 不開入站，主動拉 SQS，各角色使用獨立 IAM 權限。
- 私有子網使用 S3 與 DynamoDB Gateway Endpoints。完整實驗架構依提案規劃每個 AZ 配置 NAT Gateway。NAT 按運行時間與處理流量計費，費率與預算應以實驗區域和 Learner Lab 為準。[AWS NAT Gateway 定價](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-pricing.html)
- 預算緊時先在 Learner Lab 驗證可用服務、區域與剩餘額度。優先短時段運行單一 EC2 與 Mock Bedrock 展示版，完整環境只在對應實驗時開啟，並記錄 EC2、ALB、NAT、公開 IPv4 和模型用量。完整的雲端整合與實驗仍待執行。

### 實驗設計

| 實驗 | 設置與對照 | 指標與展示 |
|---|---|---|
| 聊天擴展性 | Locust 分別以 10、50、100 位虛擬使用者請求 /api/chat，每組使用同樣的兩秒 Mock Bedrock，比較固定 EC2 與 ASG | Locust p95 及錯誤率，配合 CloudWatch EC2 實例數時間線 |
| 會話容錯 | 兩個 AZ 各有健康 App，持續對話時停止其中一台實例，透過 ALB 繼續發送與讀取會話 | 故障期間請求錯誤率、恢復時間、已確認寫入訊息的保存率，保留 ALB target 健康狀態截圖 |
| 合照效能與成本 | 同一模型、輸入量及聊天／合照比例下，比較同步生成與 SQS + EC2 Worker | 聊天 p95、從提交到完成的圖片時間、實驗期間 EC2 與 SQS 成本 / 成功合照數，另記模型費用 |

預期 ASG 擴容後能降低高負載下的延遲，失去一個 App 後另一個 AZ 能繼續提供會話，合照非同步處理可降低對聊天的影響。等 AWS 實測後再用圖表或截圖報告結果。

### Learner Lab 待確認與替代方案

以下基於本課程提供的 Learner Lab Readme。聊天室可透過 Cloudflare 生成文字與肖像。語音、合照卡與排程由瀏覽器處理。

| 提案項目 | 目前狀態 |
|---|---|
| Bedrock 文字與合照模型 | 聊天可使用 Cloudflare Gemma 4，肖像可使用 Cloudflare FLUX.2。合照由瀏覽器組成。 |
| CloudFront 與 S3 OAC | CloudFront 未列出。初版由 EC2 提供網頁，S3 本身列為可用。 |
| Cognito | 程式支援 Cognito User Pool。啟用環境與測試方式見部署文件。 |
| Polly、Transcribe | 清單未列出。初版的語音依瀏覽器支援與權限。 |
| EventBridge Scheduler | EventBridge 和 Lambda 有列出，Scheduler 的個別權限未驗證。 |
| 自訂 IAM App／Worker 角色 | 課程限制自訂角色，EC2 使用預建的 LabInstanceProfile。 |
| NAT Gateway、Gateway Endpoints | VPC 有列出，個別建立權限仍待確認。雙 NAT 架構先保留在設計中。 |
| DynamoDB、ALB、ASG、SQS／DLQ、SNS、CloudWatch | Lab 清單列出對應服務。後續依實驗需求與 Lab 預算整合和驗證。 |
