
# OnlyYou — Voice & Cloud Scheduling

## 1. Member 4 負責功能

- 語音輸入（Speech-to-Text）
- 語音朗讀（Text-to-Speech）
- 瀏覽器排程訊息
- 後端排程訊息
- AWS 雲端排程
- 跨裝置排程同步
- 功能測試與部署交接

## 2. 系統架構

Browser
  -> Schedule API
  -> DynamoDB

EventBridge (rate: 1 minute)
  -> Lambda
  -> DynamoDB Conditional Update

Browser
  -> Scheduled Messages API
  -> DynamoDB
  -> Chat UI

AWS 模式下，排程不依賴瀏覽器或 EC2
背景 Worker，而由 EventBridge 定期觸發
Lambda 執行。

## 3. AWS Resources

Region: us-east-1

| Service | Resource |
|---|---|
| DynamoDB | onlyyou-schedule-test |
| Lambda | onlyyou-schedule-worker-test |
| EventBridge | onlyyou-schedule-trigger-test |
| IAM Role | LabRole |
| CloudWatch Logs | /aws/lambda/onlyyou-schedule-worker-test |

### DynamoDB

- Partition Key: pk (String)
- Sort Key: sk (String)
- Billing Mode: PAY_PER_REQUEST
- Independent schedule table

### Lambda

- Runtime: Node.js 24.x
- Architecture: x86_64
- Handler: lambda/schedule-handler.handler
- Memory: 256 MB
- Timeout: 30 seconds

Environment variable:

ONLYYOU_SCHEDULE_TABLE=onlyyou-schedule-test

### EventBridge

- Schedule: rate(1 minute)
- Target: onlyyou-schedule-worker-test

## 4. Application Configuration

### Default mode

ONLYYOU_SCHEDULE_ENABLED=0

保留原本瀏覽器排程功能。
不需建立新的排程資料庫。

### Local backend mode

ONLYYOU_SCHEDULE_ENABLED=1
ONLYYOU_SCHEDULE_DB_PATH=./onlyyou-schedule.sqlite

使用 SQLite 與 Node.js Worker。
此模式不適用於多台 EC2 的分散式部署。

### AWS backend mode

保留既有 OnlyYou 的環境變數，額外加入：

ONLYYOU_SCHEDULE_ENABLED=1
ONLYYOU_SCHEDULE_TABLE=onlyyou-schedule-test

既有 DYNAMODB_TABLE 必須維持原設定。

例如：

DYNAMODB_TABLE=OnlyYouChat

EC2 execution role 必須具備排程資料表的
必要 DynamoDB 讀寫權限。

AWS 模式下不會啟動 SQLite Worker。

正式環境是否與測試環境共用排程資料表，
須由組長確認。建議正式部署時隔離環境資料。

## 5. Schedule API

| Method | Path | Description |
|---|---|---|
| POST | /api/schedules | Create schedule |
| GET | /api/schedules | List schedules |
| DELETE | /api/schedules/:id | Cancel schedule |
| GET | /api/scheduled-messages | List delivered messages |

The backend requires authenticated users.

The existing room ownership and origin validation
are reused.

## 6. Reliability and Security

- UUID-based request idempotency
- DynamoDB conditional writes
- Atomic schedule creation
- Conditional delivery
- Duplicate delivery prevention
- Account isolation
- Room isolation
- Authentication and origin validation
- Browser fallback when backend mode is disabled

The original chat and sharing tables are not modified.

## 7. Test Commands

Local tests:

    npm ci
    node --test test/schedule*.test.mjs
    npm test

AWS integration tests:

    AWS_REGION=us-east-1 \
    ONLYYOU_SCHEDULE_TEST_TABLE=onlyyou-schedule-test \
    node --test test/schedule-dynamo.test.mjs

AWS integration tests must use a dedicated test table.

## 8. Test Results

Date: 2026-12-12

| Test | Result |
|---|---|
| Schedule local tests | 78 passed |
| Original regression tests | 12 passed |
| Local total | 90 passed |
| DynamoDB AWS integration | 13 passed |
| Browser regression tests | 9 passed |
| Lambda execution | Passed |
| EventBridge automatic delivery | Passed |

### AWS automatic delivery benchmark

- Scheduled time: 14:54:56.061 (UTC+8)
- Delivery timestamp: 14:55:06.339 (UTC+8)
- Observed delay: 10.278 seconds
- Lambda duration: 63 ms
- Lambda memory configuration: 256 MB
- Max memory used: 104 MB
- Delivered messages: 1

The observed delay is a single measured result,
not a guaranteed delivery latency.

## 9. Deployment Checklist

- Merge the feature branch after review.
- Install dependencies using npm ci.
- Verify EC2 DynamoDB permissions.
- Configure schedule environment variables.
- Deploy to the staging environment first.
- Verify authenticated schedule creation.
- Verify cancellation.
- Close the browser before the scheduled time.
- Reopen the website and verify delivery.
- Verify synchronization across devices.
- Verify STT and TTS on supported browsers.
- Deploy to production after staging acceptance.

## 10. Known Limitations

- EventBridge triggers once per minute.
- Delivery may be delayed by the trigger interval
  and AWS service latency.
- The frontend polls the schedule API every 5 seconds.
- Speech recognition and synthesis depend on
  browser support and permissions.
- Scheduled messages are displayed independently
  from AI conversation history and weekly reports.
- Pending request identifiers are stored in
  sessionStorage and may not survive tab closure.
- The current DynamoDB worker uses Scan.
  A future larger deployment should use an index
  for more efficient due-job queries.
- True authenticated website and mobile end-to-end
  acceptance remain pending deployment.

## 11. Rollback

To disable backend scheduling:

ONLYYOU_SCHEDULE_ENABLED=0

Restart or redeploy the application using the
existing deployment procedure.

The original browser scheduling remains available.
Existing cloud schedules are not automatically
migrated to browser storage.

To pause the test cloud worker:

    aws events disable-rule \
      --name onlyyou-schedule-trigger-test \
      --region us-east-1

Re-enable the rule before cloud schedule testing:

    aws events enable-rule \
      --name onlyyou-schedule-trigger-test \
      --region us-east-1

Do not delete shared project resources.