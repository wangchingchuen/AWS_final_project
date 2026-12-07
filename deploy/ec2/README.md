# OnlyYou EC2 部署

目標是沿用帳號裡現有的 EC2。以下以 Amazon Linux 2023、GitHub 的 main 分支及 TCP 8000 為例。若已有反向代理，可用既有的 HTTPS 入口轉送到 8000。直接用 HTTP 測試時，在 EC2 Security Group 將 8000 限制為你和組員的公開 IP，並先用測試訊息。部分瀏覽器的語音輸入需要 HTTPS。

## 一次性的 GitHub 授權

在 EC2 上用日後執行服務的普通使用者操作。若已有同名金鑰，沿用它的公開金鑰。

```bash
sudo dnf install -y git nodejs24
node --version
install -d -m 700 "$HOME/.ssh"
ssh-keygen -t ed25519 -f "$HOME/.ssh/onlyyou_github" -C onlyyou-ec2 -N ''
cat "$HOME/.ssh/onlyyou_github.pub"
```

在 GitHub 專案的 **Settings → Deploy keys → Add deploy key** 貼上公開金鑰，保留預設的唯讀權限。私鑰留在 EC2。先把 [GitHub 官方 Ed25519 host key](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints) 的 `github.com ssh-ed25519 ...` 整行加到 `~/.ssh/known_hosts`。

## 接上現有 EC2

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

## 每分鐘更新與驗證

有 npm 鎖定檔的版本會在各自的發布目錄執行 `npm ci`。更新既有主機時，請同步安裝新版 `update.sh` 和 `onlyyou-update.service`，再執行 `systemctl --user daemon-reload`。

- EC2 每分鐘讀 GitHub 的 main。只有提交變更時才檢查候選版、切換版本和重新啟動服務。健康檢查失敗會切回上個版本。
- 合併一次小變更到 GitHub main 後，用 `journalctl --user -u onlyyou-update.service -n 30` 找到 `Deployed <SHA>`，並重新整理網站確認內容。
- 用 `systemctl --user list-timers onlyyou-update.timer` 查看下次檢查。要暫停部署，執行 `systemctl --user disable --now onlyyou-update.timer`。發布包與版本記錄位於 `~/.local/share/onlyyou`。
- EC2 會執行 main 發布的程式。組員可照現有流程先在各自分支開發，完成驗證再合併。更新部署腳本或 systemd 設定時，需另外重新安裝對應檔案。

## Cloudflare 角色肖像

使用 Cloudflare Workers Free 方案。從 Workers AI 的 **Use REST API** 建立 Token 並取得 Account ID。[Cloudflare 設定說明](https://developers.cloudflare.com/workers-ai/get-started/rest-api/)

在 AWS Parameter Store 建立標準 `SecureString` 參數 `/onlyyou/cloudflare-workers-ai`，值為包含 `accountId` 和 `token` 的 JSON 物件。為 OnlyYou 建立私有 S3 儲存桶並啟用四項封鎖公開存取。EC2 角色需要讀取該參數、讀寫桶內 `portraits/` 的物件，以及辨識缺少物件所需的 `s3:ListBucket`。圖片由網站以同源路徑提供給角色卡與合照畫布。

在 `onlyyou.service` 的 `[Service]` 設定 `Environment=ONLYYOU_PORTRAIT_BUCKET=實際桶名` 和 `Environment=ONLYYOU_CLOUDFLARE_PARAMETER=/onlyyou/cloudflare-workers-ai`。重新載入並重啟服務後，開啟「伴侶設定」，輸入外觀描述，按「生成並套用肖像」。只有外觀描述會送給模型，同一會話的相同描述會重用已儲存的圖。驗收時重新整理頁面、發送聊天並製作合照，核對三處肖像一致。

## Cloudflare 對話

伺服器使用相同的 `ONLYYOU_CLOUDFLARE_PARAMETER` 呼叫 Gemma 4。輸入包含伴侶名字、背景、語氣、同一會話最近四輪對話與當前訊息。角色肖像和聊天共用 Workers AI 帳戶額度。執行模擬負載實驗時設定 `ONLYYOU_CHAT_PROVIDER=mock` 並重啟服務即可切換聊天模式。[Gemma API](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/) · [免費額度](https://developers.cloudflare.com/workers-ai/platform/pricing/)

驗收時，先確認 `GET /api/chat/status` 回傳 `{"provider":"gemma"}`。先傳「我的報告代號是星河紙船」，再問「剛才我說的代號是什麼？」。核對第二則回覆與代號相符，並重新整理確認兩輪都能讀回。模型回報額度不足或逾時時，頁面會保留原文，可按傳送重試。
