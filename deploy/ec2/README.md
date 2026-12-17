# OnlyYou 正式環境部署與操作

正式站位於 AWS Academy Learner Lab 的 `us-east-1`。組員共用 [固定 HTTPS 網址](https://orn46aqoajd7by46c56hljcace0lmlfr.lambda-url.us-east-1.on.aws/)。舊 `onlyyou-web` 在原本的 VPC，負責驗收、發布包上傳及正式入口回退。

## 正式環境架構

```mermaid
flowchart LR
  User[瀏覽器] -->|HTTPS| Proxy[Lambda Function URL]
  subgraph VPC[onlyyou-vpc 10.0.0.0/16]
    Proxy -->|HTTP 80| ALB[內部 onlyyou-alb]
    ALB -->|HTTP 8000| A[私有 App EC2 us-east-1a]
    ALB -->|HTTP 8000| C[私有 App EC2 us-east-1c]
  end
  A & C -->|Gateway Endpoints| Data[DynamoDB 與私有 S3]
  A & C -->|各 AZ 的 NAT| AI[Cloudflare Workers AI]
  User -->|登入| Cognito[Cognito]
  GitHub[GitHub main] --> Old[舊 onlyyou-web 驗收與打包]
  Old --> Releases[私有 S3 發布包]
  Releases -->|指定 Git SHA| A & C
```

| 資源 | 正式設定 |
|---|---|
| VPC 與公有子網 | `onlyyou-vpc` 使用 `10.0.0.0/16`，涵蓋 `us-east-1a`、`us-east-1c`。兩個公有子網共用 `onlyyou-rtb-public`，預設路由指向 `onlyyou-igw`。 |
| 私有子網與出站 | `onlyyou-subnet-private1-us-east-1a`（`10.0.128.0/20`）與 `onlyyou-subnet-private2-us-east-1c`（`10.0.144.0/20`）各有一張私有路由表。預設路由分別指向同 AZ 的 `onlyyou-nat-a`、`onlyyou-nat-c`。S3 和 DynamoDB Gateway Endpoints 都綁定這兩張私有路由表。 |
| Lambda 與 ALB | `onlyyou-https` Lambda 接在兩個私有子網，使用 `onlyyou-ingress-sg`。內部 `onlyyou-alb` 使用兩個公有子網，HTTP 80 listener 轉送至 `onlyyou-app-tg`。 |
| Target Group 與安全群組 | Target Group 為 Instance 型、HTTP 8000，健康檢查用 `/health`。`onlyyou-alb-sg` 的 TCP 80 接受 Lambda 入口與 Locust 測試機的安全群組。`onlyyou-app-sg` 的 TCP 8000 只接受 ALB 安全群組。App 沒有公開 IPv4，管理使用 Session Manager。 |
| EC2 與 ASG | `onlyyou-app-asg` 使用 `onlyyou-app-lt` 的指定版本。主機為 Amazon Linux 2023、`t3.micro`、Node.js 24，使用 `LabInstanceProfile`。Min 2／Desired 2／Max 3，啟用 ELB 健康檢查，啟動寬限 600 秒。 |
| 擴展與連線 | `onlyyou-alb-request-scaling` 依 `ALBRequestCountPerTarget` 追蹤目標 300，暖機 300 秒，允許縮容。ALB idle timeout 為 60 秒，Node.js keep-alive 為 70 秒。 |

## 正式 App 啟動與設定

Launch Template 的 User data 從私有發布桶下載 `releases/onlyyou-<Git SHA>.tar.gz` 及指定的正式設定物件。程式解壓到 `/opt/onlyyou`，以 lockfile 執行 `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`。設定檔放在 `/etc/onlyyou/production.env`，權限為 `600`。系統層的 `onlyyou.service` 讀取該檔，以 `ec2-user` 執行 `node server.mjs`，監聽 `0.0.0.0:8000`。

| 設定 | 用途 |
|---|---|
| `AWS_REGION=us-east-1`、`DYNAMODB_TABLE=OnlyYouChat` | 兩個 AZ 共用會話、角色設定與已確認的聊天紀錄。 |
| `ONLYYOU_CLOUDFLARE_PARAMETER=/onlyyou/cloudflare-workers-ai` | EC2 透過執行角色讀取 Parameter Store 的 Cloudflare 憑證，供 Gemma 聊天與角色肖像使用。 |
| `COGNITO_USER_POOL_ID`、`COGNITO_CLIENT_ID`、`COGNITO_DOMAIN`、`ONLYYOU_PUBLIC_ORIGIN` | 沿用 Cognito 帳號與原有固定 HTTPS 回呼網址。 |
| `ONLYYOU_PORTRAIT_BUCKET` | 既有的私有肖像儲存桶。 |
| `ONLYYOU_COUPLE_BUCKET`、`ONLYYOU_COUPLE_QUEUE_URL` | 同時設定後，App 啟用 SQS 合照提交與進度查詢。Worker 也需相同值。 |
| `ONLYYOU_WEEKLY_BUCKET`、`ONLYYOU_SHARE_TABLE`、`ONLYYOU_SHARE_URL` | 週報及對話分享資源。分享的資料表與網址須成對配置。 |

同一批 App 應使用同一個 Git SHA 和設定物件。Cloudflare Token 留在 Parameter Store，GitHub 唯讀 Deploy Key 留在舊站。舊站和正式站共用部分後端資源，測試刪除或資料結構變更時使用獨立測試表與儲存位置。

## 正式換版與驗收

1. 在舊 `onlyyou-web` 驗收 GitHub `main`，再確認[發布計時器](#雙-az-發布流程)已將對應 SHA 上傳至私有 S3。記下目前正式 ASG 的 Launch Template 版本、發布包和設定物件，供回退使用。
2. 從目前使用的 Launch Template 版本建立新版。若只更新程式，在 User data 修改 `revision`，保留 `config_key`、`LabInstanceProfile` 與 `onlyyou-app-sg`。到 ASG 的 **Details** 指定新版號。
3. Learner Lab 的政策已拒絕 `StartInstanceRefresh`。暫時設 Min 3／Desired 3／Max 3，讓 ASG 先開一台新版。它通過 ALB 健康檢查後，再逐台替換舊機。每次終止前核對 Instance ID 與版本，等替代主機健康後才動下一台。
4. 三台均升版、兩個 AZ 都有健康主機後，恢復 Min 2／Desired 2／Max 3。確認每個 AZ 各一台新版，Target Group 顯示兩台 `Healthy`。
5. 用正式 HTTPS 驗證 `/health` 和 `/api/chat/status`。用測試帳號登入、開啟既有聊天室、核對歷史對話，再送一輪訊息並重新整理確認可讀回。涉及肖像、週報或分享時，一起驗收受影響的功能。

在 **CloudShell** 核對 ASG 的版本與健康：

```bash
aws autoscaling describe-auto-scaling-groups \
  --auto-scaling-group-names onlyyou-app-asg --region us-east-1 \
  --query 'AutoScalingGroups[0].Instances[].{ID:InstanceId,Version:LaunchTemplate.Version,AZ:AvailabilityZone,State:LifecycleState,Health:HealthStatus}' \
  --output table
```

在**私有 App 的 Session Manager 終端機**查開機和服務日誌：

```bash
sudo systemctl status onlyyou.service --no-pager
sudo journalctl -u onlyyou.service -n 50 --no-pager
sudo tail -n 60 /var/log/cloud-init-output.log
curl -fsS -i http://127.0.0.1:8000/health
curl -fsS http://127.0.0.1:8000/api/chat/status
```

## 正式回退與排查

- **新版 App 未通過驗收**：暫停替換剩餘健康主機。將 ASG 指回前一版 Launch Template，確認上一版 S3 發布包和設定仍可讀取，再逐台替換。用 ALB 健康檢查與實際登入、聊天確認恢復。
- **正式網址回傳 502／503**：檢查 Lambda 的 VPC 和上游設定、Target Group、ASG Activity 與 App 日誌。可用 CloudWatch 的 `HTTPCode_ELB_502_Count` 確認是否由 ALB 產生。若需要先恢復服務，依[正式 HTTPS 入口](#正式-https-入口)還原先前備份並切回舊 EC2。
- **Lab 重開**：確認正式 ASG 已恢復至兩台健康主機，再查固定 HTTPS。舊 `onlyyou-web` 供驗收、發布或回退時使用。Lab 結束後，保留的 NAT Gateway 和 ALB 仍會計費。

## 舊站的 GitHub 同步

下面的使用者層 systemd 指令用於舊 `onlyyou-web`。正式 ASG 的 App 服務由 Launch Template 建立。

### 一次性的 GitHub 授權

在 EC2 上用日後執行服務的普通使用者操作。若已有同名金鑰，沿用它的公開金鑰。

```bash
sudo dnf install -y git nodejs24
node --version
install -d -m 700 "$HOME/.ssh"
ssh-keygen -t ed25519 -f "$HOME/.ssh/onlyyou_github" -C onlyyou-ec2 -N ''
cat "$HOME/.ssh/onlyyou_github.pub"
```

在 GitHub 專案的 **Settings → Deploy keys → Add deploy key** 貼上公開金鑰，保留預設的唯讀權限。私鑰留在 EC2。先把 [GitHub 官方 Ed25519 host key](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints) 的 `github.com ssh-ed25519 ...` 整行加到 `~/.ssh/known_hosts`。

### 接上舊 EC2

先將這次提交合併並推送至 GitHub 的 main。若 EC2 當前已有 OnlyYou 服務佔用 8000，應先辨識既有服務，安排一次切換再執行首次啟動，避免同時搶用埠。

```bash
state="$HOME/.local/share/onlyyou"
units="$HOME/.config/systemd/user"
install -d "$state" "$units"
ssh_command="ssh -i \"$HOME/.ssh/onlyyou_github\" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10"
git -c core.sshCommand="$ssh_command" clone --branch main --no-checkout \
  git@github.com:wangchingchuen/AWS_final_project.git "$state/repo"
git -C "$state/repo" config core.sshCommand "$ssh_command"
git -C "$state/repo" show HEAD:deploy/ec2/update.sh > "$state/update.sh"
for unit in onlyyou.service onlyyou-update.service onlyyou-update.timer; do
  git -C "$state/repo" show "HEAD:deploy/ec2/$unit" > "$units/$unit"
done
sudo loginctl enable-linger "$(id -un)"
systemctl --user daemon-reload
systemctl --user start onlyyou-update.service
systemctl --user enable onlyyou.service
systemctl --user enable --now onlyyou-update.timer
curl -fsS http://127.0.0.1:8000/health
```

如果是公開測試入口，在本機開啟 `http://EC2的公開DNS或IP:8000/`。Learner Lab 的 EC2 停機時同步也會暫停。開機後服務會恢復，計時器會在下一分鐘檢查更新。Lab 重新啟動後請查看目前的公共 DNS 或 IP。

### 每分鐘更新與驗證

有 npm 鎖定檔的版本會在各自的發布目錄執行 `npm ci`。更新既有主機時，請同步安裝新版 `update.sh` 和 `onlyyou-update.service`，再執行 `systemctl --user daemon-reload`。

- EC2 每分鐘讀 GitHub 的 main。只有提交變更時才檢查候選版、切換版本和重新啟動服務。健康檢查失敗會切回上個版本。
- 合併一次小變更到 GitHub main 後，用 `journalctl --user -u onlyyou-update.service -n 30` 找到 `Deployed <SHA>`，並重新整理網站確認內容。
- 用 `systemctl --user list-timers onlyyou-update.timer` 查看下次檢查。要暫停部署，執行 `systemctl --user disable --now onlyyou-update.timer`。發布包與版本記錄位於 `~/.local/share/onlyyou`。
- EC2 會執行 main 發布的程式。組員可照現有流程先在各自分支開發，完成驗證再合併。更新部署腳本或 systemd 設定時，需另外重新安裝對應檔案。

### HTTPS 驗收站與預覽版維護

請從 [OnlyYou 驗收站](https://q7lwmw7g7xgjqob7ypabcxzfcu0zyhbl.lambda-url.us-east-1.on.aws/) 測試登入、麥克風和合照。入口 Lambda `onlyyou-staging-https` 轉送到 `onlyyou-web`，登入使用 Cognito 應用程式用戶端 `OnlyYouStagingWeb`。驗收站 App 與 [合照 Worker](onlyyou-staging-worker.service) 共用 `~/.config/onlyyou/staging.env`，使用 SQS 主佇列 `onlyyou-staging-couple`、死信佇列 `onlyyou-staging-couple-dlq` 及獨立工作表 `ONLYYOU_COUPLE_TABLE=OnlyYouStagingCoupleJobs`。兩個服務都要保留工作表設定，留空會改用聊天表。

1. **安裝預覽版**　以執行使用者層服務的帳號，將差異檔、部署腳本和 `staging.env` 放在 `~/.local/share/onlyyou/staging/<build>/`。在該目錄執行 `bash deploy/ec2/install-staging.sh` 前，將 `ONLYYOU_PREVIEW_BASE`（`current` 所指的 40 位 Git SHA）、`ONLYYOU_PREVIEW_BUILD`（64 位小寫十六進位目錄名）和 `ONLYYOU_PUBLIC_ORIGIN`（上述 HTTPS 網址去掉尾端斜線）寫入 `staging.env` 並匯出至安裝環境。預覽版沿用基底的 `node_modules`，須保留基底目錄。若相依套件有變更，先建立相符的 Git 發布版。
2. **確認啟動**　[安裝腳本](install-staging.sh) 備份舊設定、套用 systemd 設定並重啟 App 和 Worker。若啟動檢查未通過，腳本會嘗試回復舊設定。記下輸出的備份路徑。用 `systemctl --user is-active onlyyou.service onlyyou-staging-worker.service` 確認兩者均在執行，再由驗收站實測一筆合照至下載完成。
3. **核對實際版本與發布**　GitHub 更新仍會移動 `current`。[啟動腳本](staging-start.sh) 在基底版或 `chat/couple-jobs-aws.mjs` 尚未包含 `ONLYYOU_COUPLE_TABLE` 時選用預覽版。此時[發布條件](onlyyou-staging-publish.conf)會略過 S3 打包。後續 Git 版包含該設定名稱時，服務重啟即改跑 Git 版並恢復一般發布流程。這項檢查僅辨識設定名稱，換版後仍需複驗。可用 `readlink -f /proc/$(systemctl --user show -p MainPID --value onlyyou.service)/cwd` 核對 App 實際工作目錄。更新啟動腳本與 systemd 設定時需另行安裝。

## Cloudflare 角色肖像

使用 Cloudflare Workers Free 方案。從 Workers AI 的 **Use REST API** 建立 Token 並取得 Account ID。[Cloudflare 設定說明](https://developers.cloudflare.com/workers-ai/get-started/rest-api/)

在 AWS Parameter Store 建立標準 `SecureString` 參數 `/onlyyou/cloudflare-workers-ai`，值為包含 `accountId` 和 `token` 的 JSON 物件。為 OnlyYou 建立私有 S3 儲存桶並啟用四項封鎖公開存取。EC2 角色需要讀取該參數、讀寫桶內 `portraits/` 的物件，以及辨識缺少物件所需的 `s3:ListBucket`。圖片由網站以同源路徑提供給角色卡與合照畫布。

在 `onlyyou.service` 的 `[Service]` 設定 `Environment=ONLYYOU_PORTRAIT_BUCKET=實際桶名` 和 `Environment=ONLYYOU_CLOUDFLARE_PARAMETER=/onlyyou/cloudflare-workers-ai`。重新載入並重啟服務後，開啟「伴侶設定」，輸入外觀描述，按「生成並套用肖像」。只有外觀描述會送給模型，同一會話的相同描述會重用已儲存的圖。驗收時重新整理頁面、發送聊天並製作合照，核對三處肖像一致。

### 同步 AI 合照

在已生成角色肖像的聊天室開啟「AI 合照」，上傳自己的照片，選擇真人寫真或 Q 版漫畫。App 從私有 S3 讀取該聊天室的肖像，將兩張參考圖縮至 Workers AI 規定的 512×512 以下，以同一個 Cloudflare 憑證呼叫 FLUX.2 [klein] 4B。生成圖片壓縮成 WebP 回傳，使用者可下載原始合照與加上 OnlyYou 標題的 PNG 卡片。上傳照片和生成結果不會存入 S3。

正式站的 Lambda Function URL 轉送程式也必須更新至含 `/api/couple` 和 `/api/couple/jobs` 專用 2 MiB 請求上限的 [handler.py](../https/handler.py)；舊版轉送程式的 64 KiB 限制會拒絕照片上傳。正式 App 發布包新增 `sharp` 依賴，需在 Amazon Linux 2023 的 `npm ci` 後確認能載入。模型請求最多等待 45 秒，避免超過目前 ALB 的 60 秒閒置時間。

### SQS 非同步合照

程式碼含[專用 S3、SQS 與 DLQ 建置腳本](../../scripts/setup-couple-aws.sh)及[Worker 服務設定](onlyyou-couple-worker.service)。先核對團隊帳號、現有資源與執行角色權限，再建置缺少的資源；App 與 Worker 都需設定 `ONLYYOU_COUPLE_BUCKET`、`ONLYYOU_COUPLE_QUEUE_URL`、`DYNAMODB_TABLE`，Worker 還需原有肖像桶與 Cloudflare Parameter Store 設定。完成後，頁面改用提交工作、輪詢進度及下載結果；保留同步 `/api/couple` 供第三個實驗對照。切換到 `ONLYYOU_COUPLE_PROVIDER=mock` 時，生圖輸出是固定延遲的模擬圖，不能用作功能展示。

## Cloudflare 對話

伺服器使用相同的 `ONLYYOU_CLOUDFLARE_PARAMETER` 呼叫 Gemma 4。輸入包含伴侶名字、背景、語氣、同一會話最近四輪對話與當前訊息。角色肖像和聊天共用 Workers AI 帳戶額度。執行模擬負載實驗時設定 `ONLYYOU_CHAT_PROVIDER=mock` 並重啟服務即可切換聊天模式。[Gemma API](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/) · [免費額度](https://developers.cloudflare.com/workers-ai/platform/pricing/)

驗收時，先確認 `GET /api/chat/status` 回傳 `{"provider":"gemma"}`。先傳「我的報告代號是星河紙船」，再問「剛才我說的代號是什麼？」。核對第二則回覆與代號相符，並重新整理確認兩輪都能讀回。模型回報額度不足或逾時時，頁面會保留原文，可按傳送重試。

## 正式 HTTPS 入口

OnlyYou 的固定 HTTPS 網址由 `onlyyou-https` Lambda Function URL 提供。函式使用 [handler.py](../https/handler.py)，Lambda 的 Handler 設為 `handler.handler`。正式路徑是 **Function URL → 內部 ALB（HTTP 80）→ 私有 App EC2（HTTP 8000）**。保留既有 Function URL，Cognito 的 callback 和登出網址就能繼續使用。 [開啟 OnlyYou](https://orn46aqoajd7by46c56hljcace0lmlfr.lambda-url.us-east-1.on.aws/)

| 設定 | 正式 ALB 路徑 | 舊 EC2 回退路徑 |
|---|---|---|
| Lambda VPC | `onlyyou-vpc` 的 `us-east-1a` 和 `us-east-1c` 私有子網 | 恢復先前備份的舊 VPC 與子網 |
| Lambda 安全群組 | `onlyyou-ingress-sg`，內部 ALB 的 TCP 80 接受此群組 | 恢復舊 Lambda 安全群組，須能連到舊 EC2 的 TCP 8000 |
| `ONLYYOU_UPSTREAM_HOST` | 內部 ALB 的 DNS 名稱，只填主機名稱 | 移除此變數 |
| `ONLYYOU_UPSTREAM_PORT` | `80` | 移除此變數，由程式使用預設的 `8000` |
| `ONLYYOU_EC2_PRIVATE_IP` | 可保留原值供回退 | 舊 `onlyyou-web` 的私有 IPv4 |
| `ONLYYOU_PORTRAIT_BUCKET` | 沿用原本的私有肖像桶 | 沿用同一個桶 |

切換前，備份正式 Lambda 的程式包與完整設定，並從測試 Lambda 驗證內部 ALB 的 `/health`。先更新轉送程式，確認舊路徑仍回 HTTP 200。等 Lambda 更新完成後，再一併套用正式 VPC 設定及 ALB 上游變數。切換後從固定 HTTPS 網址重複檢查 `/health`，確認 `/api/chat/status` 回傳 `{"provider":"gemma"}`，最後驗證 Cognito 登入和既有對話。

如果切換後出現 502 或 503，將備份的 VPC、子網、安全群組與環境變數一併還原。新版轉送程式可直接使用舊 EC2 設定。確認舊主機仍在運行，再用固定網址驗證 `/health`。超過 4 MiB 的肖像繼續使用私有 S3 的一分鐘簽署網址。

## Cognito 帳號登入

舊 `onlyyou-web` 的 systemd 在每次啟動時執行 `deploy/ec2/guest-origin.sh`，從 IMDSv2 取得當次的公開 IPv4，供原 HTTP 網址上的訪客連結對話。一般使用者可直接收藏固定 HTTPS 網址。

使用 Cognito User Pool 的登入頁、支援註冊的設定，以及沒有 client secret 的 App Client。App Client 啟用 Cognito 登入、Authorization code grant 與 `openid` scope。將公開網站的 `/auth/callback` 登記為 callback URL，網站根路徑 `/` 登記為 sign-out URL。手機與電腦使用相同的 HTTPS 網址；本機開發可用 `http://localhost:8000`。[AWS 授權端點文件](https://docs.aws.amazon.com/cognito/latest/developerguide/authorization-endpoint.html)

在 `onlyyou.service` 的 `[Service]` 區段設定下列值，然後重新載入並重啟。反向代理請保留公開網站的 `Host`，並將 `/api/*` 和 `/auth/*` 送到 Node 服務。若使用 CDN，這些路徑需要停用快取並轉送 cookie、Origin、會話標頭及查詢字串。

| 環境變數 | 值 |
|---|---|
| `COGNITO_USER_POOL_ID` | User Pool ID，例如 `us-east-1_Example` |
| `COGNITO_CLIENT_ID` | App Client ID |
| `COGNITO_DOMAIN` | Cognito 登入網域的完整 HTTPS origin |
| `ONLYYOU_PUBLIC_ORIGIN` | 手機和電腦共用的 HTTPS 網站 origin |
| `ONLYYOU_GUEST_ORIGIN` | 選填。原有訪客網站的完整 origin（含連接埠），讓使用者可從舊網址帶入原對話 |

第一次請從有舊對話的瀏覽器按「登入」，勾選「首次登入時連結這段訪客對話」。密碼和驗證碼輸入在 Cognito 登入頁。登入成功後，DynamoDB 以交易同時建立帳號的 `ROOM` 對應並更新原 `SESSION` 的擁有者與版本，舊的 `TURN#` 紀錄仍可讀回。已連結帳號的使用者每次登入都回到同一段對話。其他裝置的訪客紀錄各自保留。瀏覽器內的排程與舊版純本機訊息只在原裝置使用。

驗收時分別用手機、電腦登入同一帳號，交替送出兩輪對話，再重新整理核對紀錄。以另一個帳號登入應看到獨立聊天室。公開部署前可用 `npm test` 驗證登入流程，`npm run test:dynamo` 會另外檢查兩個帳號同時認領訪客時的資料庫交易。

## 我的空間與陪伴週報

在 `us-east-1` 部署 [週報 CloudFormation 範本](../weekly/analytics.yaml)，將輸出的 `WeeklyBucketName` 設為 EC2 服務的 `ONLYYOU_WEEKLY_BUCKET`。週報使用既有 Cognito 與 DynamoDB 設定，以及 EC2 執行角色。該角色需要查詢聊天室的 `TURN#` 收據、讀寫週報桶、讀取 Glue 表及執行 `onlyyou-weekly` 工作群組的 Athena 查詢。

登入後開啟「我的空間」。七天依台北日期計算至今天，每筆已確認的對話收據算一輪。後端依登入身分找出聊天室，再分頁讀取其收據。傳入 S3 的每行資料只有一個日期，Athena 透過 Glue 投影分割區依日計數。前端取得七天的計數與總數。重開相同日期及會話版本會沿用私有快取，新對話或跨日會重新計算。桶內的暫存輸入、查詢結果與快取設有兩天的生命週期。

## 雙 AZ 發布流程

新 ASG 的 Launch Template 指定一個 S3 發布包 SHA。舊 EC2 的 GitHub 自動更新可同時作為發布來源。發布服務每分鐘檢查該機目前運行的版本，等本機健康檢查通過後，把同一個提交的原始碼存成私有 S3 物件。發布包只有 Git 追蹤的檔案，正式環境設定仍由 Launch Template 另外載入。

在原本的 onlyyou-web 上，等這次提交由現有 updater 部署後，使用執行 onlyyou.service 的使用者一次性安裝：

```bash
(
  set -e
  state="$HOME/.local/share/onlyyou"
  units="$HOME/.config/systemd/user"
  install -d -m 700 "$HOME/.config/onlyyou"
  install -d "$units"
  printf '%s\n' 'ONLYYOU_RELEASE_BUCKET=onlyyou-app-releases-637423242670-us-east-1' 'AWS_REGION=us-east-1' \
    > "$HOME/.config/onlyyou/publisher.env"
  for unit in onlyyou-publish.service onlyyou-publish.timer; do
    install -m 644 "$state/current/deploy/ec2/$unit" "$units/$unit"
  done
  systemctl --user daemon-reload
  systemctl --user enable --now onlyyou-publish.timer
  systemctl --user start onlyyou-publish.service
  journalctl --user -u onlyyou-publish.service -n 10 --no-pager
)
```

確認日誌中的 Release URI 存在於私有 S3。正式升版仍需建立指定該 SHA 的 Launch Template 版本、切換 ASG 範本，以及依序替換 App。Learner Lab 的 Instance Refresh 已由課程政策封鎖，使用曾驗證的手動流程，先暫時擴到三台，確認新版健康後逐台換掉舊版，最後回到兩個 AZ 各一台。保留上一版範本與發布包，供回退使用。

若原本的 onlyyou-web 停機，GitHub 到 S3 的發布會暫停。已在 ASG 運行的版本持續使用原發布包與設定。
