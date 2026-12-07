# 組員 2｜聊天與資料

組員 2 維護聊天 API、角色設定和對話紀錄。驗收時先取得一筆已寫入的聊天回覆，停止原本處理請求的 App，再由另一台 App 成功寫入新對話。最後逐輪讀回停機前後所有已確認的對話，核對使用者原文與角色回覆。正式展示使用測試資料。

| 交付項目 | 現況 | 驗收方式 |
|---|---|---|
| 聊天與角色設定 | 已實作。預設模擬延遲 2 秒，名字、背景、語氣和好感度隨會話保存。 | 修改角色後從另一個 App 讀回，送出同一個請求兩次只增加一次好感度。 |
| DynamoDB 會話持久化 | 已實作資料表建立、強一致讀取、條件式交易寫入，以及 DynamoDB Local 整合測試。 | 下方的 `test:dynamo` 會在本機端點建立獨立測試表。 |
| 本機容錯 | 兩個 Node 程序共用 SQLite，已驗證停止一個程序、接續寫入、全部重啟及讀回紀錄。 | `npm.cmd test`。測試套件將模擬延遲調為 0。 |
| AWS 容錯 | 需組員 1 提供 ALB 與跨兩個可用區的 EC2 測試環境。 | 透過 ALB 實測錯誤率、恢復時間、訊息保存率，並記錄 target 健康狀態。 |

本機雙程序測試分別使用 SQLite 和 DynamoDB Local。兩組測試中，停止 A 前已確認 6 輪對話，B 成功寫入第 7 輪，並讀回前 6 輪的全部 12 則訊息，保存率為 100%。兩個 App 程序都關閉後，重新啟動也能還原會話。AWS 雙 AZ 的保存率、故障期間錯誤率與恢復時間仍待實測。

下表是用模擬 HTTP 回應執行驗收腳本的本機結果。「寫入」指送出一輪對話並收到有效回覆。

| 故障提示前 | 故障提示後 | 已確認對話保存率 | `passed` | CLI 結束碼 |
|---|---|---|---|---|
| 1 筆寫入成功 | 2 筆都回 HTTP 503 | 100%（1/1 輪） | `false` | `1` |
| 1 筆寫入成功 | 先回 HTTP 503，下一筆寫入成功 | 100%（2/2 輪） | `true` | `0` |
| 1 筆寫入失敗 | 2 筆寫入成功 | 100%（2/2 輪） | `false` | `1` |

## 一、本機直接操作

在專案根目錄用 Node.js 24 執行 `npm.cmd start`，開啟 `http://127.0.0.1:8000/`。另一個終端機可執行 `npm.cmd test`。這兩個指令無須 AWS 帳號。單機模式會將資料保存在使用者家目錄的 `.local/share/onlyyou/chat.sqlite`，可用 `ONLYYOU_DB_PATH` 指定其他路徑。測試使用獨立的暫存資料庫。

每個瀏覽器來源第一次開啟時會建立隨機 UUID v4，後續以 `X-Session-Id` 傳給 API。同一個 ALB 網址背後切換 EC2 時，瀏覽器會沿用原來的 ID。直接開不同連接埠屬於不同瀏覽器來源，兩台直連測試請在 API 請求傳入同一個 ID。這個 ID 可以讀寫整段測試會話，公開展示請使用測試資料。

瀏覽器保留舊版聊天、問候語和排程送達的訊息。首次建立會話時沿用原有角色和好感度，之後新送出的對話才寫入後端。畫面顯示最近 120 則訊息。更新頁面會重新讀取會話，伺服器未確認寫入時，頁面會保留輸入文字供重試。

## 二、用 DynamoDB Local 驗收

以下為 Windows PowerShell 指令。需要 Docker 或 AWS 提供的 DynamoDB Local Java 版本。資料庫使用 8001，聊天室沿用 8000。首次使用 Docker 時執行：

```powershell
docker run -d --name onlyyou-dynamodb -p 127.0.0.1:8001:8000 amazon/dynamodb-local -jar DynamoDBLocal.jar -sharedDb
```

之後可用 `docker start onlyyou-dynamodb` 重新啟動同一個容器。若使用 Java，請依 [AWS 本機版安裝說明](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.html) 在安裝目錄執行 `java "-Djava.library.path=./DynamoDBLocal_lib" -jar DynamoDBLocal.jar -sharedDb -port 8001`。

在專案根目錄執行：

```powershell
npm.cmd install
$env:DYNAMODB_ENDPOINT = 'http://127.0.0.1:8001'
$env:DYNAMODB_TABLE = 'OnlyYouChat'
$env:AWS_REGION = 'us-east-1'
npm.cmd run dynamo:init
npm.cmd run test:dynamo
npm.cmd start
```

本機端點使用程式內的測試憑證。`dynamo:init` 可以重跑，會確認既有資料表的主鍵。`test:dynamo` 使用另一張隨機命名的測試表，啟動兩個 App 程序，驗證後移除該測試表。停止 App 後，可用 `docker stop onlyyou-dynamodb` 暫停資料庫。DynamoDB 模式下若資料庫無法讀寫，API 會回報錯誤，保留原請求 ID 即可重試。

## 三、聊天 API

| 請求 | 輸入 | 成功結果 |
|---|---|---|
| `POST /api/session` | `X-Session-Id` 和 JSON `{}`。首次可帶 `partner`、`affinity` 承接舊設定。 | 建立或載入會話，重開時沿用已存設定。 |
| `GET /api/session` | `X-Session-Id` | `partner`、`affinity`、`messages`、`version`。 |
| `PUT /api/session/partner` | `X-Session-Id` 和 `{name,bio,tone}` | 儲存後的會話。語氣支援「溫柔、俏皮、沉穩」。 |
| `POST /api/chat` | `X-Session-Id` 和 `{message,requestId}`，訊息上限 500 字。 | 含 `sessionId`、`requestId`、`reply` 和更新後的 `session`。每輪好感度加 2，上限 100。 |
| `GET /api/chat/<requestId>` | `X-Session-Id` | 該輪的原文、回覆和時間，可核對已離開最近 120 則視窗的對話。 |

舊版 `POST /api/chat` 可繼續傳 `{message,tone}` 並讀取 `reply`。未帶會話 ID 時伺服器會建立新 ID 並回傳。要接續同一段對話，請保留該 ID。每一輪由客戶端產生新的 UUID v4 作為 `requestId`，重送該輪時沿用它。相同 ID 與文字會取得原回覆，相同 ID 搭配不同文字會收到 HTTP 409。

## 四、DynamoDB 資料設計

資料表採用隨需容量，以字串 `pk` 為分割鍵、字串 `sk` 為排序鍵。每個會話有自己的分割鍵。

| pk | sk | 內容與用途 |
|---|---|---|
| 會話 UUID | `SESSION` | `rev` 為數字版本號。`payload` 保存角色、好感度及最近 120 則聊天，用一筆讀取還原畫面。 |
| 同一會話 UUID | `TURN#<requestId>` | `payload` 保存該輪原文、回覆、請求 ID 和時間。可依完整主鍵核對歷史或辨識重送。 |

兩台 App 同時寫入時，DynamoDB 在同一筆交易中檢查會話版本、更新會話、建立唯一的對話紀錄。版本已改變時，App 重新讀取後再試。API 在交易成功後才回覆，所有讀回使用強一致讀取。兩台 EC2 必須使用同一區域、同一張 DynamoDB 表。

## 五、與組員 1 進行 AWS 驗收

1. 在 Learner Lab 可用期間，由具權限的組員設定 `AWS_REGION=us-east-1` 和 `DYNAMODB_TABLE=OnlyYouChat`，移除 `DYNAMODB_ENDPOINT`。從已安裝 npm 依賴的專案執行 `npm run dynamo:init -- --aws` 建表。平時 App 不會自行建表。
2. 兩台 EC2 使用同一份程式與上述環境設定。systemd 服務用 `systemctl --user edit onlyyou.service` 的 `[Service]` 區段傳入兩個 `Environment=名稱=值`，然後重新啟動。由 EC2 的 LabInstanceProfile 提供憑證，確認可對此表執行 `GetItem` 與交易內的 `PutItem`。兩台都需要 AWS SDK。現有部署腳本只解壓 Git 版本，可在每台的共用發布目錄執行下列一次性安裝，供其下各版本載入 SDK。更新 SDK 依賴時請同步更新。

   ```bash
   state="$HOME/.local/share/onlyyou"
   cp "$state/current/package.json" "$state/package.json"
   npm install --prefix "$state" --omit=dev
   ```

3. 先確認 ALB 有兩個健康 target，各在不同 AZ，並確認從 A 寫入的會話可由 B 直接讀回。使用測試實例。從可連上 ALB 的電腦執行下列指令，替換實際網址。驗收程式會建立自己的會話，只傳送合成測試資料。

   ```powershell
   node scripts/probe-chat.mjs http://你的ALB網址 30 5 > failover-result.json
   $LASTEXITCODE
   ```

4. 第 5 次請求完成後，終端機會提示開始故障觀測，由組員 1 停止其中一台 EC2。記下實際停止時間和 EC2 ID，保留 ALB target 狀態截圖，剩下的請求繼續經相同 ALB 送出。最後程式會逐筆比對已確認的原文與回覆。
5. 開啟 `failover-result.json` 查看 `passed` 與逐筆 `rows`。腳本以發出提示的時間 `faultMarker` 劃分觀測區間。AWS 驗收時請用實際停機時間對照 `rows[].start`（Unix 毫秒），確認至少一筆成功的新對話是在 EC2 停機後才送出。

| 輸出指標 | 計算與判讀 |
|---|---|
| `baselineAcknowledgedTurns`、`faultWindowAcknowledgedTurns` | 分別計算故障提示前、後取得有效回覆的寫入輪數。失敗的寫入仍保留在 `rows`。 |
| `passed` 與 CLI 結束碼 | 提示前、後各至少一筆寫入成功，且每一輪已確認的對話都能讀回並核對原文與回覆時，輸出 `true`、結束碼 `0`。任一條件未達即輸出 `false`、結束碼 `1`，仍保留 JSON 報告。 |
| `retentionPercent` | 兩則訊息都讀回且內容相符的對話輪數 ÷ 收到成功回應的輪數 × 100%。沒有成功回應或驗證讀取發生連線問題時為 `null`。 |
| `faultWindowErrorPercent` | 提示停止後的送出失敗數 ÷ 該觀測期間送出總數 × 100%。提示時間與實際停機可能有差異，原始逐筆時間可重新對齊。 |
| `observedRecoveryMs` | 觀測期間第一次失敗請求開始，到下一次成功回覆的毫秒數。沒有觀測到中斷，或直到實驗結束仍未恢復時為 `null`，可由逐筆紀錄區分。 |

本機雙程序和 AWS 雙 AZ 的結果請分開記錄。AWS 實驗完成後，用實際的實例狀態、時間和量測數據製作報告。
