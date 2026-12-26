# Plans the whole configuration with a fake AWS provider: no account, no credentials, no cost.
#   make cloud-test
# `terraform validate` accepts values that the modules reject once they are planned.
mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["us-east-1a", "us-east-1b", "us-east-1c"], zone_ids = ["use1-az1", "use1-az2", "use1-az3"] }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012", arn = "arn:aws:iam::123456789012:user/test" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws", dns_suffix = "amazonaws.com" }
  }
  mock_data "aws_iam_session_context" {
    defaults = { issuer_arn = "arn:aws:iam::123456789012:user/test" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
}

variables {
  region            = "us-east-1"
  api_allowed_cidrs = ["192.0.2.10/32"]
}

run "plans_with_the_aws_managed_key" {
  command = plan

  assert {
    condition = alltrue([
      for name, conditions in local.pod_identity_trust :
      { for c in conditions : c.variable => c.values } == {
        "aws:RequestTag/eks-cluster-name"           = [var.name]
        "aws:RequestTag/kubernetes-namespace"       = [local.pod_identities[name].namespace]
        "aws:RequestTag/kubernetes-service-account" = [local.pod_identities[name].service_account]
      }
    ])
    error_message = "Every Pod Identity role must trust one service account of this cluster only."
  }
}

run "plans_with_a_customer_managed_key" {
  command = plan

  variables {
    secrets_kms_key_arn = "arn:aws:kms:us-east-1:123456789012:key/00000000-0000-0000-0000-000000000000"
  }
}
