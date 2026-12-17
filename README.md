# OnlyYou

OnlyYou 是一個粉色系的伴侶聊天室 Web Service，讓使用者自訂角色，在課業忙碌時也能有自己的聊天空間。正式站部署在 AWS Academy Learner Lab 的 `us-east-1`，由跨兩個可用區的 EC2 提供服務。

## 程式功能

| 功能 | 目前可操作的內容 |
|---|---|
| 自訂伴侶 | 編輯名字、個性背景和說話語氣。背景顯示在角色卡，Gemma 會依角色設定回覆。 |
| 生成角色肖像 | 在伴侶設定輸入外觀描述後手動生成。啟用時由 Cloudflare Workers AI 的 FLUX.2 [klein] 4B 出圖，S3 保存圖片，DynamoDB 會話記錄肖像識別碼。角色卡、頭像及合照卡共用這張圖。 也可以上傳自己的伴侶照片，伺服器會縮小、重新編碼並移除 EXIF 後存成肖像。 |
| 文字聊天 | 後端設定 Cloudflare Workers AI 憑證後，Gemma 4 會參考同一會話最近四輪對話，以繁體中文回覆。完成一輪對話增加 2 點好感度。本機也可使用模擬聊天。 |
| 好感度與解鎖 | 每完成一輪加 1 點，每個台北日最多 8 點，從 12 到滿分至少要 11 天。50 分解鎖「星空約會」限定合照，75 分解鎖回憶相簿（挑出伴侶最甜的五句話做成可下載、分享的回憶卡），100 分進入戀人模式（角色用使用者設定的暱稱稱呼對方、語氣和語音更親密，介面換成戀人配色）。解鎖由伺服器檢查，新會話的好感度不會高於起始值。 |
| 語音聊天 | 支援瀏覽器語音辨識和回覆朗讀。設定 OpenAI 金鑰後，伴侶回覆改由 `gpt-4o-mini-tts` 依角色語氣和「聲音描述」朗讀，未設定或失敗時改用瀏覽器語音。麥克風功能取決於瀏覽器、權限和連線環境，公開 HTTP 下可能受限。 |
| AI 合照 | 先生成角色肖像，再上傳自己的照片，選擇「真人・自然寫真」或「Q 版・可愛漫畫」。後端用 Cloudflare FLUX.2 [klein] 4B 將兩人生成在同一個場景，頁面可下載原始合照與 OnlyYou 合照卡。同步模式不儲存上傳照片；啟用 SQS 背景工作後，私人 S3 會暫存輸入並保存結果，依生命週期設定刪除。需啟用肖像服務。 |
| 排程訊息 | 設定或取消伴侶訊息。預設由瀏覽器處理：開著頁面時到期就送達，關頁期間到期的訊息會在重新開啟後補送。設定 `ONLYYOU_SCHEDULE_ENABLED=1` 後，登入使用者的排程改存後端，本機用 SQLite，AWS 上用 DynamoDB 加 EventBridge 觸發的 Lambda，可跨裝置同步。 |
| 會話資料 | 角色設定、好感度和新對話由後端儲存。開發時可用 SQLite，設定 DynamoDB 後多台 App 可共用會話。未啟用後端排程時，排程和升級前的聊天記錄留在原瀏覽器。 |
| 帳號登入 | 設定 Cognito 後，從原本聊天的瀏覽器登入並選擇連結訪客對話。同一帳號在另一台裝置登入即可接續聊天。 |

### 本機執行

使用 Node.js 24。單機開發模式使用內建 SQLite，直接啟動即可。使用 DynamoDB 時先安裝 npm 依賴。

```powershell
npm.cmd start
```

開啟 [本機 OnlyYou](http://127.0.0.1:8000/)。

- [server.mjs](server.mjs) 提供靜態頁面、健康檢查、聊天與會話 API。本機設定伺服器環境變數 `CLOUDFLARE_ACCOUNT_ID` 和 `CLOUDFLARE_API_TOKEN` 後，重新啟動即可使用 Gemma；合照還需要 `ONLYYOU_PORTRAIT_BUCKET` 和可讀取肖像的 AWS 憑證。無憑證時預設使用模擬聊天。壓測時可設定 `ONLYYOU_CHAT_PROVIDER=mock`，並用 `MOCK_CHAT_DELAY_MS` 調整模擬延遲。
- 本機金鑰可寫在 `.env`（參考 [.env.example](.env.example)，不會進 git），`npm start` 會自動讀取。`OPENAI_API_KEY` 啟用伴侶語音。正式站改用 Parameter Store 的 SecureString，以 `ONLYYOU_OPENAI_PARAMETER` 指定參數名稱。語音只朗讀會話中已保存的伴侶回覆。
- [組員 2 聊天與資料](docs/member2-chat.md) 包含 DynamoDB 資料設計、本機建表、雙程序容錯驗收及與組員 1 的整合步驟。
- [組員 3 AI 合照與非同步效能](docs/member3-chat.md) 包含真人／Q 版合照、SQS 驗收步驟、Locust 本機對照結果與成本估算；原始 CSV 在文件連結的 `docs/evidence/`。
- [組員 4 語音與雲端排程](README-schedule.md) 包含排程 API、本機與 AWS 模式設定、EventBridge＋Lambda 資源、測試結果與回退方式。
- [public/](public/) 包含聊天介面、粉色響應式版面、原創示範肖像和瀏覽器互動。

## EC2 部署

| 項目 | 目前設定 |
|---|---|
| 正式站 | [固定 HTTPS 聊天室](https://orn46aqoajd7by46c56hljcace0lmlfr.lambda-url.us-east-1.on.aws/) 由 Lambda Function URL 轉送至內部 `onlyyou-alb`，再轉到 `onlyyou-app-asg` 的私有 EC2。 |
| 正式網路 | 自訂 VPC `onlyyou-vpc`（`10.0.0.0/16`）跨 `us-east-1a`、`us-east-1c`，每區各有一個公有與私有子網及 NAT Gateway。S3、DynamoDB Gateway Endpoints 都綁定兩張私有路由表。 |
| 安全群組 | 內部 ALB 的 TCP 80 接受 Lambda 入口與 Locust 測試機的安全群組。App 的 TCP 8000 只接受 ALB 安全群組，不配置公開 IPv4。 |
| 容量與驗收 | ASG 日常維持兩台，最多三台。正式切換後固定網址連續七次通過 `/health`，也完成 Cognito 登入、歷史對話讀取與 Gemma 回覆保存驗收。 |
| 舊站與發布 | 原本的 `onlyyou-web` 留在預設 VPC，作為驗收站、S3 發布來源及回退入口。它在線時，systemd 每分鐘檢查 GitHub `main`，並將通過本機健康檢查的版本打包到私有 S3。 |

首次安裝、註冊 Deploy Key 和管理服務的指令見 [EC2 部署與 GitHub 同步](deploy/ec2/README.md)。

### 從本機開發到正式上線

1. 在本機開功能分支，完成修改並跑測試，再合併至 GitHub `main`。直接改舊 EC2 上的檔案不會進入 S3 發布包，發布以 Git 提交為準。
2. 在舊 `onlyyou-web` 驗收介面與聊天。它會自動更新到 `main`，通過本機健康檢查後，發布計時器會把同一個 SHA 打包到私有 S3。**發布包出現在 S3 時，正式站仍在跑先前指定的版本。**
3. 驗收通過後，以同一個 SHA 的 S3 發布包建立新版 Launch Template，更新 ASG 並逐台替換。Learner Lab 封鎖了 Instance Refresh，目前須手動換機。兩個 AZ 各有一台新版健康主機後，用正式 HTTPS 網址確認 `/health`、登入與聊天。

舊站與正式站目前共用 DynamoDB、Cognito 和 S3。介面和一般聊天使用測試帳號與合成訊息。測試刪除、資料結構變更或會影響共用資源的操作時，使用獨立測試表、測試儲存位置或本機 SQLite。

在舊 `onlyyou-web` 檢查 GitHub 同步與 S3 發布。更新成功的日誌會顯示 `Deployed <SHA>`，發布成功會顯示 `Release: s3://...`。

```bash
systemctl --user list-timers onlyyou-update.timer
journalctl --user -u onlyyou-update.service -n 20 --no-pager
journalctl --user -u onlyyou-publish.service -n 20 --no-pager
readlink "$HOME/.local/share/onlyyou/current"
curl -fsS http://127.0.0.1:8000/health
```

### Learner Lab 停機與重開

只停止舊 `onlyyou-web` 時，GitHub 同步和 S3 打包會暫停。只要正式 ASG 還在運行，固定 HTTPS 網址仍會提供服務。Lab 結束時 EC2 可能停機，重開後先確認 ASG 有兩台健康主機。若舊站的公開 IPv4 改變，只需更新舊站的 HTTP 連結和 SSH 指令，正式 HTTPS 網址照常使用。NAT Gateway 和 ALB 留著仍會計費。

## AWS 提案架構與後續實驗

下圖保留期末提案的目標架構。正式站現已採用單區域雙 AZ 部署，入口使用 Lambda Function URL，聊天模型使用 Cloudflare Gemma 4。聊天擴展性與雙 AZ 會話容錯的 AWS 實測結果見下方實驗表與說明。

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
- 預算緊時先在 Learner Lab 驗證可用服務、區域與剩餘額度。優先短時段運行單一 EC2 與模擬聊天展示版，完整環境只在對應實驗時開啟，並記錄 EC2、ALB、NAT、公開 IPv4 和模型用量。
- 壓測使用兩秒模擬聊天回覆。AI 合照提供同步 API 與 SQS 背景工作程式；組員 3 已建立測試主佇列、DLQ、私人合照桶與測試 DynamoDB 表，並在隔離 EC2 完成 N／S／A 的 AWS 60 秒對照。5 RPS 三組的原始 Locust CSV、結果圖、同一 job ID 的 DynamoDB 完成狀態與 S3 結果物件，以及假設下的 EC2＋SQS 成本對照均已記錄。EventBridge 每分鐘觸發 Lambda 的雲端排程已在測試資源驗證自動送達，正式站啟用與登入後的端到端驗收尚待部署；多 Region 備援仍待實作。

### 實驗設計

| 實驗 | 設置與對照 | 指標與展示 |
|---|---|---|
| [聊天擴展性（組員 1）](docs/member1-chat-scaling.md) | Locust 分別以 10、50、100 位虛擬使用者請求 `POST /api/chat`，每組使用同樣的兩秒模擬回覆，比較固定單台 EC2 與 ASG（1 至 3 台） | Locust p95、錯誤率與吞吐量，配合 CloudWatch 實例數時間線 |
| 會話容錯 | 兩個 AZ 各有健康 App，持續對話時停止其中一台實例，透過 ALB 繼續發送與讀取會話 | 故障期間請求錯誤率、恢復時間、已確認寫入訊息的保存率，保留 ALB target 健康狀態截圖 |
| 合照效能與成本（組員 3） | 約 5 聊天 RPS 下比較無生圖、同步生成與 SQS + EC2 Worker；聊天與生圖使用相同固定延遲模擬 | 聊天 p95、提交及完整圖片完成時間、成功數與假設下的 EC2＋SQS 每張成本。[組員 3 實驗紀錄](docs/member3-chat.md#二第三個實驗同步非同步與無生圖) · [結果圖](docs/evidence/member3-aws-2026-12-13/prelim/5rps-comparison.png) |

- **聊天擴展性已實測。** 12/09 以 Locust 比較固定單台 EC2 與 ASG（起始 1 台、最多 3 台），各跑 10／50／100 人、每階段 6 分鐘，共 56,140 次請求、0 錯誤。ASG 在 50 人階段末端與 100 人階段各擴容一次，服務中實例由 1 台增至 3 台。100 人時，固定組與 ASG 的 p95 分別為 2,112／2,058 ms，吞吐量為 48.38／48.97 req/s。兩秒固定延遲下 100 人的吞吐量上限約 50 req/s，因此擴容後提升有限。[組員 1 實測紀錄](docs/member1-chat-scaling.md)
- **會話容錯已實測。** 確認一台 EC2 停機後，另一台成功接續 60 輪新對話。全程 72 輪已確認對話均可讀回。 [雙 AZ 容錯紀錄](docs/member2-chat.md#aws-雙-az-容錯實測)
- **組員 3 合照效能與成本對照已整理。** 隔離 EC2 的 AWS SQS／S3／DynamoDB 模擬測試中，約 5 聊天 RPS 的 N／S／A 聊天 p95 為 2.0／2.1／2.0 秒，三組聊天均零失敗；S/A 各完成 6/6 張，非同步提交較快、完整取圖較慢。另依公開價格估算新增 Worker＋SQS 每張成本；這是短時間、少量圖片的架構對照，高負載仍有未完成工作。[結果圖](docs/evidence/member3-aws-2026-12-13/prelim/5rps-comparison.png) · [報告與成本假設](docs/member3-chat.md#二第三個實驗同步非同步與無生圖) · [原始 CSV](docs/member3-chat.md#aws-sqs-實測中負載主對照與其他負載紀錄) · [單筆工作證據](docs/evidence/member3-aws-2026-12-13/job-completed.json)。真實模型的非同步操作與下載仍未驗收。

### Learner Lab 待確認與替代方案

以下基於本課程提供的 Learner Lab Readme。聊天室可透過 Cloudflare 生成文字、肖像與 AI 合照。語音、合照卡排版與頁面內排程由瀏覽器處理。

| 提案項目 | 目前狀態 |
|---|---|
| Bedrock 文字與合照模型 | 聊天使用 Cloudflare Gemma 4，肖像與真正同框的 AI 合照使用 Cloudflare FLUX.2。 |
| CloudFront 與 S3 OAC | CloudFront 未列出。正式 HTTPS 入口由 Lambda 轉送至內部 ALB，EC2 提供網頁，私有 S3 存放肖像及發布包。 |
| Cognito | 程式支援 Cognito User Pool。啟用環境與測試方式見部署文件。 |
| Polly、Transcribe | 清單未列出。初版的語音依瀏覽器支援與權限。 |
| EventBridge Scheduler | 未使用 Scheduler，改用 EventBridge 規則 `rate(1 minute)` 觸發 Lambda 掃描 DynamoDB 排程表，已在測試資源驗證自動送達。見[組員 4 文件](README-schedule.md)。 |
| 自訂 IAM App／Worker 角色 | 課程限制自訂角色，EC2 使用預建的 LabInstanceProfile。 |
| NAT Gateway、Gateway Endpoints | 兩個 AZ 各有一個 NAT Gateway。S3 與 DynamoDB 端點已綁定兩個私有子網的路由表。 |
| DynamoDB、ALB、ASG、CloudWatch | 已用於正式部署或雙 AZ、擴展性實驗。 |
| SQS／DLQ、SNS | 合照背景工作與 DLQ 程式已完成，組員 3 已建立測試資源並完成模擬圖片的 AWS SQS 對照；同一 job ID 的 DynamoDB 完成狀態與 S3 結果已保存，真實模型非同步處理與 DLQ 故障注入尚未驗收。SNS 通知尚未整合。 |
