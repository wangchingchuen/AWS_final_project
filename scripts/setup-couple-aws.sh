#!/usr/bin/env bash
set -euo pipefail

# Run in the team's Learner Lab CloudShell in us-east-1. Creates only dedicated
# couple-photo resources; it does not change the existing App deployment.
region=${AWS_REGION:-us-east-1}
account=$(aws sts get-caller-identity --query Account --output text)
expected_account=${ONLYYOU_EXPECTED_ACCOUNT:-637423242670}
if [[ "$account" != "$expected_account" ]]; then
  echo "Wrong AWS account: $account (expected $expected_account). Open the team's Learner Lab CloudShell." >&2
  exit 1
fi
bucket=${ONLYYOU_COUPLE_BUCKET:-onlyyou-couple-${account}-${region}}
if [[ "$bucket" != onlyyou-couple-* ]]; then
  echo 'Use a dedicated onlyyou-couple-* bucket; this script sets its lifecycle policy.' >&2
  exit 1
fi
queue_name=${ONLYYOU_COUPLE_QUEUE_NAME:-onlyyou-couple-jobs}
dlq_name=${ONLYYOU_COUPLE_DLQ_NAME:-onlyyou-couple-dlq}

if [[ "$region" != us-east-1 ]]; then
  echo 'This setup script currently supports us-east-1 only.' >&2
  exit 1
fi

if ! aws s3api head-bucket --bucket "$bucket" --region "$region" >/dev/null 2>&1; then
  aws s3api create-bucket --bucket "$bucket" --region "$region" >/dev/null
fi
aws s3api put-public-access-block --bucket "$bucket" --region "$region" \
  --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-encryption --bucket "$bucket" --region "$region" \
  --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
aws s3api put-bucket-lifecycle-configuration --bucket "$bucket" --region "$region" \
  --lifecycle-configuration '{"Rules":[{"ID":"expire-couple-inputs","Status":"Enabled","Filter":{"Prefix":"couple/input/"},"Expiration":{"Days":1}},{"ID":"expire-couple-results","Status":"Enabled","Filter":{"Prefix":"couple/result/"},"Expiration":{"Days":7}}]}'

dlq_url=$(aws sqs get-queue-url --queue-name "$dlq_name" --region "$region" \
  --query QueueUrl --output text 2>/dev/null ||
  aws sqs create-queue --queue-name "$dlq_name" --region "$region" --query QueueUrl --output text)
dlq_arn=$(aws sqs get-queue-attributes --queue-url "$dlq_url" --attribute-names QueueArn \
  --region "$region" --query 'Attributes.QueueArn' --output text)
queue_url=$(aws sqs get-queue-url --queue-name "$queue_name" --region "$region" \
  --query QueueUrl --output text 2>/dev/null ||
  aws sqs create-queue --queue-name "$queue_name" --region "$region" --query QueueUrl --output text)
attributes=$(python3 -c 'import json,sys; print(json.dumps({"VisibilityTimeout":"120","ReceiveMessageWaitTimeSeconds":"20","RedrivePolicy":json.dumps({"deadLetterTargetArn":sys.argv[1],"maxReceiveCount":"3"})}))' "$dlq_arn")
aws sqs set-queue-attributes --queue-url "$queue_url" --attributes "$attributes" --region "$region"

ttl=$(aws dynamodb describe-time-to-live --table-name "${DYNAMODB_TABLE:-OnlyYouChat}" \
  --region "$region" --query 'TimeToLiveDescription.TimeToLiveStatus' --output text)
if [[ "$ttl" == DISABLED ]]; then
  aws dynamodb update-time-to-live --table-name "${DYNAMODB_TABLE:-OnlyYouChat}" \
    --time-to-live-specification Enabled=true,AttributeName=expiresAt --region "$region" >/dev/null
fi

echo "AWS_ACCOUNT=$account"
echo "AWS_REGION=$region"
echo "ONLYYOU_COUPLE_BUCKET=$bucket"
echo "ONLYYOU_COUPLE_QUEUE_URL=$queue_url"
echo "ONLYYOU_COUPLE_DLQ_URL=$dlq_url"
echo 'Set ONLYYOU_COUPLE_BUCKET and ONLYYOU_COUPLE_QUEUE_URL on the App and Worker.'
