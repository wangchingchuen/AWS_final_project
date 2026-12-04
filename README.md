# OnlyYou

OnlyYou 是專為課業忙碌、想在一天結束時有人陪伴的人設計的伴侶聊天室。目標是提供自訂伴侶、文字與語音互動、合照和主動訊息，並用三個可重複的實驗展示 AWS 的擴展與容錯能力。

## 本機啟動

使用 Node.js 24。專案無 npm 套件依賴。

```powershell
npm.cmd start
```

開啟 http://127.0.0.1:8000 。API 健康檢查為 GET /health，聊天為 POST /api/chat，接受 message 與 tone。設定 MOCK_CHAT_DELAY_MS=2000 可模擬提案中的兩秒回應延遲。服務預設只監聽本機，部署於 EC2 時可透過 HOST=0.0.0.0、PORT=8000 接到 ALB。

| 提案功能 | v0.1 本機展示 | AWS 實作目標 |
|---|---|---|
| 自訂伴侶 | 編輯名字、背景與語氣。語氣會改變模擬回覆，背景顯示在角色卡 | 由 Bedrock 使用角色設定與對話上下文回覆 |
| 文字與語音 | 文字走 Node API，聊天與好感度存在瀏覽器。語音使用瀏覽器辨識與朗讀，依瀏覽器與權限而定 | Cognito 驗證，DynamoDB 保存會話，Transcribe 與 Polly 處理語音 |
| 合照 | Canvas 製作可下載的雙人卡，使用者照片留在瀏覽器 | SQS 派工，Worker 呼叫 Bedrock 生成插畫或 Q 版合照，存入私有 S3 |
| 排程 | 到期訊息在開啟頁面時送達，關頁期間到期的訊息下次開啟時補上 | EventBridge Scheduler 喚起 Lambda，寫入 DynamoDB，前端讀取訊息 |

## AWS 架構與服務設計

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
- 預算緊時先在 Learner Lab 驗證可用服務、區域與剩餘額度。優先短時段運行單一 EC2 與 Mock Bedrock 展示版，完整環境只在對應實驗時開啟，並記錄 EC2、ALB、NAT、公開 IPv4 和模型用量。雲端整合、部署與實驗仍待執行。

## 實驗設計

| 實驗 | 設置與對照 | 指標與展示 |
|---|---|---|
| 聊天擴展性 | Locust 分別以 10、50、100 位虛擬使用者請求 /api/chat，每組使用同樣的兩秒 Mock Bedrock，比較固定 EC2 與 ASG | Locust p95 及錯誤率，配合 CloudWatch EC2 實例數時間線 |
| 會話容錯 | 兩個 AZ 各有健康 App，持續對話時停止其中一台實例，透過 ALB 繼續發送與讀取會話 | 故障期間請求錯誤率、恢復時間、已確認寫入訊息的保存率，保留 ALB target 健康狀態截圖 |
| 合照效能與成本 | 同一模型、輸入量及聊天／合照比例下，比較同步生成與 SQS + EC2 Worker | 聊天 p95、從提交到完成的圖片時間、實驗期間 EC2 與 SQS 成本 / 成功合照數，另記模型費用 |

預期 ASG 擴容後能降低高負載下的延遲，失去一個 App 後另一個 AZ 能繼續提供會話，合照非同步處理可降低對聊天的影響。等 AWS 實測後再用圖表或截圖報告結果。

## Learner Lab 待確認與替代方案

以下基於本課程提供的 Learner Lab Readme。部署初版時，EC2 先執行現有的模擬聊天、瀏覽器語音、本機合照卡與頁面內排程。[EC2 部署與 GitHub 同步](deploy/ec2/README.md)

| 提案項目 | 目前狀態 |
|---|---|
| Bedrock 文字與合照模型 | Lab 清單未列出，模型與呼叫權限未驗證。聊天沿用 Mock。合照沿用本機卡片。 |
| CloudFront 與 S3 OAC | CloudFront 未列出。初版由 EC2 提供網頁，S3 本身列為可用。 |
| Cognito | 清單未列出。初版使用瀏覽器內的示範狀態，尚無雲端帳號。 |
| Polly、Transcribe | 清單未列出。初版的語音依瀏覽器支援與權限。 |
| EventBridge Scheduler | EventBridge 和 Lambda 有列出，Scheduler 的個別權限未驗證。 |
| 自訂 IAM App／Worker 角色 | 課程限制自訂角色，EC2 使用預建的 LabInstanceProfile。 |
| NAT Gateway、Gateway Endpoints | VPC 有列出，個別建立權限仍待確認。雙 NAT 架構先保留在設計中。 |
| DynamoDB、ALB、ASG、SQS／DLQ、SNS、CloudWatch | Lab 清單列出對應服務。初次 EC2 部署之後另行整合和驗證，不消耗本次部署預算。 |
