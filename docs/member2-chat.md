# 組員 2｜聊天與資料

組員 2 維護聊天 API、角色設定和對話紀錄。驗收時先取得一筆已寫入的聊天回覆，停止原本處理請求的 App，再由另一台 App 成功寫入新對話。最後逐輪讀回停機前後所有已確認的對話，核對使用者原文與角色回覆。正式展示使用測試資料。

| 交付項目 | 現況 | 驗收方式 |
|---|---|---|
| 聊天與角色設定 | 可用 Cloudflare Gemma 4 依角色與最近四輪對話生成回覆。模擬模式預設延遲 2 秒。 | 修改角色後從另一個 App 讀回，送出同一個請求兩次只增加一次好感度。 |
| DynamoDB 會話持久化 | 已在 `us-east-1` 的 `OnlyYouChat` 核對帳號對應、會話與逐輪訊息。 | 正式站讀回結果見下表。本機可用 `test:dynamo` 在獨立測試表重驗。 |
| Cognito 登入與跨裝置續聊 | 正式站通過。同一帳號可從另一個瀏覽器接續已連結的訪客對話。 | 桌面 Chrome 與獨立的 Pixel 7 模擬瀏覽器各送一輪，重新整理後核對雙方紀錄。 |
| 限時分享這段對話 | 正式站通過。收件人免登入即可閱讀選中的一輪，連結可隨時撤銷，有效期為 24 小時。 | [Pixel 8a 無痕實測](#限時分享這段對話) |
| 本機容錯 | 兩個 Node 程序共用 SQLite，已驗證停止一個程序、接續寫入、全部重啟及讀回紀錄。 | `npm.cmd test`。測試套件將模擬延遲調為 0。 |
| AWS 雙 AZ 容錯 | 通過。A 停止後，B 經同一 ALB 寫入 60/60 輪新對話，並讀回全程 72/72 輪已確認對話。 | [實測數據與 ALB 狀態截圖](#aws-雙-az-容錯實測) |

## AWS 雙 AZ 容錯實測

**2026-12-09 驗收通過。** 在 `us-east-1` 建立短期內部 ALB 和兩台 `t3.micro` 測試機。A 位於 `us-east-1a`，B 位於 `us-east-1c`。兩台執行同一版聊天 API，以 `LabInstanceProfile` 存取 `OnlyYouChat`。依計畫將回覆設為 `mock`、固定延遲 2 秒。測試從 B 經 ALB 對同一會話連續送出 76 輪請求，每輪間隔 450 ms。測試機在回應標頭 `X-OnlyYou-Test-Instance` 附上自己的 EC2 ID，供逐筆確認讀寫由哪一台處理。[受測版本 `dccb817`](https://github.com/wangchingchuen/AWS_final_project/commit/dccb817eadd3ff5cd4b3d3f5abd8e4fcd3c98b69)

| 驗收項目 | 實際觀察（台北時間 UTC+8） |
|---|---|
| 停機前的寫入 | 21:37:28 兩個 ALB target 均為 `healthy`。21:37:30.286 發出停止 A 的請求，此前已有 8 輪成功回覆，A、B 各寫入 4 輪。當時另有 1 輪已送出，稍後由 B 成功回覆。 |
| 故障期間錯誤率 | 自發出停止請求起算，新送出 67 輪，63 輪成功、4 輪失敗，錯誤率 **5.97%（4/67）**。失敗為 3 次 HTTP 502、1 次用戶端等候 10 秒逾時。原腳本以稍早的第 6 輪後提示為界，該視窗為 4/70（5.71%）。 |
| 恢復時間 | 第一次失敗請求開始至下一次成功回覆為 **2.488 秒**。之後仍有間歇失敗。從同一次失敗起算，經 **21.312 秒**收到第 17 輪回覆，第 17 至 76 輪連續成功。 |
| 確認 A 停機後的新寫入 | 21:37:48.273，ALB 回報 A 為 `unused / Target.InvalidState`，B 為 `healthy`。21:37:49.614，EC2 查詢確認 A 為 `stopped`。**此後才送出的 60 輪全部由 B 成功寫入**。 |
| 已確認訊息保存率 | A 停止後經同一 ALB 逐輪讀取，全部由 B 回應。**72/72 輪（144 則訊息）原文與回覆完全相符，保存率 100%**，包含 A 寫入的 4 輪。另以 DynamoDB 強一致讀取核對 72 筆 `TURN#`，也涵蓋已離開聊天室最近 120 則顯示範圍的訊息。 |

例如，第 2 輪「OnlyYou 容錯測試 2」由 A 寫入，A 停機後由 B 讀回。第 17 輪「OnlyYou 容錯測試 17」是確認 A 已停止後才發出的第一筆新寫入。兩筆的請求 ID、角色回覆與 DynamoDB 收據可在附件的 `consistentReadSamples` 核對。[逐輪結果與統計](evidence/member2-dual-az-2026-12-09/chat-probe.json)

下圖是 AWS `DescribeTargetHealth` 與 `DescribeInstances` 實際查詢結果的瀏覽器截圖，附每次 ALB 查詢的 AWS request ID。附件保留查詢時間、target 狀態與原因。[AWS 狀態快照與時間線](evidence/member2-dual-az-2026-12-09/target-health.json)

![AWS 雙 AZ 實測截圖。停機前 A、B 都是 healthy。停機後 us-east-1a 的 A 為 stopped、unused，us-east-1c 的 B 仍為 running、healthy。](evidence/member2-dual-az-2026-12-09/alb-target-health.png)

21:42 完成清理。已確認兩台測試 EC2 終止，測試磁碟、ALB、target group、安全群組、S3 暫存物件及該筆合成會話均已移除。正式站 `onlyyou-web` 仍在執行，固定 HTTPS 入口的 `/health` 回 HTTP 200，`OnlyYouChat` 為 `ACTIVE`。

## 正式站驗收｜Cognito 登入與跨裝置續聊

2026-12-09 在 AWS Learner Lab 的 `us-east-1` 完成測試。固定 HTTPS 入口由 Lambda 轉送至單台 `onlyyou-web` EC2。兩端透過 Cognito Lite 的登入頁與 `OnlyYouWeb` App Client 登入同一測試帳號。聊天使用 Gemma，資料寫入 `OnlyYouChat`。[受測版本 `dccb817`](https://github.com/wangchingchuen/AWS_final_project/commit/dccb817eadd3ff5cd4b3d3f5abd8e4fcd3c98b69) · [固定 HTTPS 聊天室](https://orn46aqoajd7by46c56hljcace0lmlfr.lambda-url.us-east-1.on.aws/)

| 操作 | 實際觀察 | 判定 |
|---|---|---|
| 在桌面 Chrome 從舊 HTTP 入口以訪客身分告訴角色讀書會代號「紫杉星舟-8183」，再勾選「首次登入時連結這段訪客對話」並登入。 | 返回固定 HTTPS 聊天室後，仍看得到訪客送出的第一輪對話。 | 通過 |
| 用 Chrome 的 Pixel 7 模擬環境開啟固定網址。兩個瀏覽器工作階段各自保存 Cookie 和網站資料。在手機端登入同一帳號，再詢問剛才的讀書會代號。 | 登入前看不到桌面訊息。登入後出現第一輪對話，Gemma 回答「紫杉星舟-8183」。兩端使用同一個聊天室 ID。 | 通過 |
| 重新整理桌面聊天室，再於手機端登出。 | 桌面可讀到手機送出的問題與回覆。手機回到訪客模式，畫面上看不到帳號對話。 | 通過 |
| 連結帳號後，僅帶原訪客的 `X-Session-Id` 呼叫 `GET /api/session`。 | 伺服器回 HTTP 403，拒絕讀取已連結的對話。 | 通過 |
| 以強一致讀取核對 DynamoDB 的 `ROOM`、`SESSION` 和兩筆 `TURN#`。 | 帳號對應到原聊天室，會話擁有者相符。兩輪共 4 則訊息均已寫入，逐輪讀回的原文與回覆相符，好感度由 12 增至 16。 | 通過 |

本次使用預先建立的測試帳號，驗收後已清除該帳號與測試資料。實體手機操作、首次註冊收取驗證信及忘記密碼流程均未列入本次實測。

## 限時分享這段對話

在 AWS Learner Lab 的 `us-east-1` 正式站，分享者從電腦登入 Cognito 測試帳號，送出兩輪不同的對話，預覽第一輪的提問與回覆後建立連結。收件端使用 **Pixel 8a 實體手機的 Chrome 無痕分頁**，免登入開啟連結。下表的 HTTP 狀態碼取自手機 Chrome 收到的網頁回應。[受測版本 `b8d8254`](https://github.com/wangchingchuen/AWS_final_project/commit/b8d82540f6e6f60be3b9cfa23cfa530625a7c0f0)

| 驗收項目 | 手機收到的回應 | 畫面與資料核對 |
|---|---|---|
| 開啟有效連結 | HTTP 200 | 頁面只有第一輪的提問與回覆，兩則文字都與分享預覽逐字相符。第二輪的提問與回覆均未出現。 |
| 分享者撤銷後，重開同一網址 | HTTP 404 | 手機顯示「分享連結已失效」，原先可見的提問與回覆均未出現。 |
| 重新建立連結，在到期前後各開啟一次 | 到期前 HTTP 200，到期後 HTTP 404 | 到期前可讀取同一輪問答。到期後顯示「分享連結已失效」，頁面沒有對話內容。此時 DynamoDB 仍保有該筆分享紀錄。 |

核對第二條連結的建立與到期時間，兩者相差 **86,400,000 毫秒（24 小時）**。為驗證到期行為，只將這條測試連結的到期時間改為 12 秒後，待期限經過再用手機重開。驗收完畢後已清除測試帳號、對話與分享紀錄。

## 對照原計畫｜組員 2 還缺什麼

依《OnlyYou｜四人分工與 AWS 實驗計畫》第 1 頁的組員 2 交付項目、第 2 頁的 Lab 調整與第 3 頁的實驗標準核對。

| 計畫項目 | 已有證據 | 尚待交付 |
|---|---|---|
| 聊天 API、角色設定、DynamoDB 資料設計（第 1 頁） | 正式站已寫入並讀回兩輪帳號對話。雙 AZ 實測亦確認兩台 EC2 可存取同一會話。API 與資料表設計見第三、四節。 | 已完成。 |
| 會話識別（第 2 頁） | 原計畫因 Cognito 權限未明，預計用測試會話 ID。正式站已額外驗證 Cognito 登入與跨裝置續聊，容錯腳本仍可用獨立訪客 ID。 | 此項登入驗收已通過。 |
| 會話容錯與訊息保存率（第 1、3 頁，組員 2 主責、組員 1 協助） | AWS 雙 AZ 實測通過，已交付故障期間錯誤率、恢復時間、訊息保存率與 ALB target 狀態截圖。 | 已完成。 |
| 兩秒模擬回覆與聊天擴展性（第 1–3 頁） | 組員 2 已保留 `ONLYYOU_CHAT_PROVIDER=mock`。設 `MOCK_CHAT_DELAY_MS=2000` 即可固定兩秒。 | 固定 EC2 與 ASG 的 Locust 10／50／100 人比較由組員 1 主責，另記 p95、錯誤率、吞吐量、CloudWatch 實例數時間線與是否擴容。 |

## 本機容錯與腳本驗證

本機雙程序測試分別使用 SQLite 和 DynamoDB Local。兩組測試中，停止 A 前已確認 6 輪對話，B 成功寫入第 7 輪，並讀回前 6 輪的全部 12 則訊息，保存率為 100%。兩個 App 程序都關閉後，重新啟動也能還原會話。

下表是用模擬 HTTP 回應執行驗收腳本的本機結果。「寫入」指送出一輪對話並收到有效回覆。

| 故障提示前 | 故障提示後 | 已確認對話保存率 | `passed` | CLI 結束碼 |
|---|---|---|---|---|
| 1 筆寫入成功 | 2 筆都回 HTTP 503 | 100%（1/1 輪） | `false` | `1` |
| 1 筆寫入成功 | 先回 HTTP 503，下一筆寫入成功 | 100%（2/2 輪） | `true` | `0` |
| 1 筆寫入失敗 | 2 筆寫入成功 | 100%（2/2 輪） | `false` | `1` |

## 一、本機直接操作

在專案根目錄用 Node.js 24 執行 `npm.cmd start`，開啟 `http://127.0.0.1:8000/`。另一個終端機可執行 `npm.cmd test`。這兩個指令無須 AWS 帳號。單機模式會將資料保存在使用者家目錄的 `.local/share/onlyyou/chat.sqlite`，可用 `ONLYYOU_DB_PATH` 指定其他路徑。測試使用獨立的暫存資料庫。

訪客在每個瀏覽器來源使用獨立的 UUID v4，後續以 `X-Session-Id` 傳給 API。經同一個 ALB 網址切換 EC2 時，瀏覽器會沿用原來的 ID。直接連兩台 App 測試時，在兩次 API 請求傳入同一個測試 ID，即可存取同一段訪客對話。連結 Cognito 後，由伺服器依登入帳號查回聊天室，原訪客 ID 單獨使用時會收到 HTTP 403。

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

下表的 `X-Session-Id` 適用於訪客。登入後，前端改送登入 Cookie 和與帳號 `sub` 相符的 `X-OnlyYou-Viewer`，伺服器依帳號選取聊天室。

| 請求 | 輸入 | 成功結果 |
|---|---|---|
| `GET /api/account/status` | 登入後由瀏覽器帶入 Cookie | `enabled` 表示是否啟用 Cognito。啟用時 `sub` 為登入帳號的識別碼，訪客為 `null`。 |
| `GET /api/chat/status` | 無 | `provider` 為 `gemma` 或 `mock`，代表目前設定的回覆模式。 |
| `POST /api/session` | `X-Session-Id` 和 JSON `{}`。首次可帶 `partner`、`affinity` 承接舊設定。 | 建立或載入會話，重開時沿用已存設定。 |
| `GET /api/session` | `X-Session-Id` | `partner`、`affinity`、`messages`、`version`。 |
| `PUT /api/session/partner` | `X-Session-Id` 和 `{name,bio,tone}` | 儲存後的會話。語氣支援「溫柔、俏皮、沉穩」。 |
| `POST /api/chat` | `X-Session-Id` 和 `{message,requestId}`，訊息上限 500 字。 | 含 `sessionId`、`requestId`、`reply` 和更新後的 `session`。每輪好感度加 2，上限 100。 |
| `GET /api/chat/<requestId>` | `X-Session-Id` | 該輪的原文、回覆和時間，可核對已離開最近 120 則視窗的對話。 |

舊版訪客呼叫 `POST /api/chat` 可繼續傳 `{message,tone}` 並讀取 `reply`。未帶會話 ID 時伺服器會建立新 ID 並回傳。要接續同一段訪客對話，請保留該 ID。每一輪由客戶端產生新的 UUID v4 作為 `requestId`，重送該輪時沿用它。相同 ID 與文字會取得原回覆，相同 ID 搭配不同文字會收到 HTTP 409。

## 四、DynamoDB 資料設計

資料表採用隨需容量，以字串 `pk` 為分割鍵、字串 `sk` 為排序鍵。每個會話有自己的分割鍵。

| pk | sk | 內容與用途 |
|---|---|---|
| `ACCOUNT#<userPoolId>#<sub>` | `ROOM` | `payload` 保存此帳號的聊天室 UUID。相同帳號從不同裝置登入都會查到這一筆。 |
| 會話 UUID | `SESSION` | `rev` 為數字版本號。`payload` 保存角色、好感度及最近 120 則聊天。連結帳號時，同一筆交易建立 `ROOM` 並更新 `SESSION` 的 `owner` 與版本。 |
| 同一會話 UUID | `TURN#<requestId>` | `payload` 保存該輪原文、回覆、請求 ID 和時間。可依完整主鍵核對歷史或辨識重送。 |

兩台 App 同時寫入時，DynamoDB 在同一筆交易中檢查會話版本、更新會話、建立唯一的對話紀錄。版本已改變時，App 重新讀取後再試。API 在交易成功後才回覆，所有讀回使用強一致讀取。兩台 EC2 必須使用同一區域、同一張 DynamoDB 表。

## 五、與組員 1 進行 AWS 驗收

1. 此次正式站已使用 `us-east-1` 的 `OnlyYouChat`。容錯實驗沿用這張表，設定 `AWS_REGION=us-east-1` 和 `DYNAMODB_TABLE=OnlyYouChat`，移除 `DYNAMODB_ENDPOINT`。若在新環境重建，由具權限的組員從專案執行 `npm run dynamo:init -- --aws` 建表。
2. 兩台 EC2 使用同一份程式與上述環境設定。systemd 服務用 `systemctl --user edit onlyyou.service` 的 `[Service]` 區段傳入兩個 `Environment=名稱=值`，然後重新啟動。由 EC2 的 LabInstanceProfile 提供憑證，確認可對此表執行 `GetItem` 與交易內的 `PutItem`。部署計時器會依發布版本的 npm 鎖定檔安裝 AWS SDK。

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

重跑時請保留實際發出停止請求及 EC2 首次回報 `stopped` 的時間，分別計算切換期間失敗率和確認停機後成功的新寫入，並將當次 target 狀態與逐筆結果一併保存。
