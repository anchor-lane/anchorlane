# Anchorlane cloud mode (ADR 0014): VPC, EKS, IAM for the add-ons, a fixed public address for the
# ingress load balancer, an ECR repository for the portal image and the Secrets Manager
# entries External Secrets reads. The platform itself is installed by scripts/bootstrap.sh and
# Argo CD, exactly as on kind.
provider "aws" {
  region = var.region
  default_tags {
    tags = {
      Project   = "anchor"
      ManagedBy = "terraform"
    }
  }
}

data "aws_availability_zones" "available" {
  state = "available"
  filter {
    name   = "opt-in-status"
    values = ["opt-in-not-required"]
  }
}

locals {
  azs = slice(data.aws_availability_zones.available.names, 0, 2)
}

# --- Network ----------------------------------------------------------------------------------
module "vpc" {
  source  = "terraform-aws-modules/vpc/aws"
  version = "6.9.0"

  name = var.name
  cidr = var.vpc_cidr
  azs  = local.azs

  private_subnets = [for i, _ in local.azs : cidrsubnet(var.vpc_cidr, 4, i)]      # 10.40.0.0/20, 10.40.16.0/20
  public_subnets  = [for i, _ in local.azs : cidrsubnet(var.vpc_cidr, 8, 48 + i)] # 10.40.48.0/24, 10.40.49.0/24

  # One NAT gateway: a short-lived demo environment, not a highly available one.
  enable_nat_gateway = true
  single_nat_gateway = true

  public_subnet_tags  = { "kubernetes.io/role/elb" = "1" }
  private_subnet_tags = { "kubernetes.io/role/internal-elb" = "1" }
}

# --- Cluster ----------------------------------------------------------------------------------
module "eks" {
  source  = "terraform-aws-modules/eks/aws"
  version = "21.30.2"

  name               = var.name
  kubernetes_version = var.kubernetes_version
  enable_irsa        = false

  vpc_id     = module.vpc.vpc_id
  subnet_ids = module.vpc.private_subnets

  endpoint_public_access       = true
  endpoint_public_access_cidrs = var.api_allowed_cidrs

  # The identity running Terraform becomes cluster admin through an EKS access entry.
  enable_cluster_creator_admin_permissions = true

  addons = {
    vpc-cni                = { before_compute = true }
    eks-pod-identity-agent = { before_compute = true }
    kube-proxy             = {}
    # scripts/bootstrap.sh adds a rewrite (*.<domain> -> Traefik) to the CoreDNS Corefile;
    # PRESERVE keeps it when the add-on is updated.
    coredns = { resolve_conflicts_on_update = "PRESERVE" }
    aws-ebs-csi-driver = {
      pod_identity_association = [{
        role_arn        = module.ebs_csi_pod_identity.iam_role_arn
        service_account = local.pod_identities.ebs_csi.service_account
      }]
    }
  }

  eks_managed_node_groups = {
    platform = {
      ami_type       = "AL2023_x86_64_STANDARD"
      capacity_type  = "SPOT"
      instance_types = var.node_instance_types
      min_size       = var.node_count
      max_size       = var.node_count + 1
      desired_size   = var.node_count
      disk_size      = 40
    }
  }
}

# --- IAM for add-ons (EKS Pod Identity) -------------------------------------------------------
# Each role trusts one service account of this cluster. EKS puts the names in session tags
# (https://docs.aws.amazon.com/eks/latest/userguide/pod-id-role.html). Without the conditions,
# a Pod Identity association could give a role to any pod of any cluster in the account.
locals {
  pod_identities = {
    ebs_csi          = { namespace = "kube-system", service_account = "ebs-csi-controller-sa" }
    lb_controller    = { namespace = "kube-system", service_account = "aws-load-balancer-controller" }
    external_secrets = { namespace = "external-secrets", service_account = "external-secrets" }
    portal           = { namespace = "portal", service_account = "anchor-portal" }
  }
  pod_identity_trust = {
    for name, id in local.pod_identities : name => [
      { test = "StringEquals", variable = "aws:RequestTag/eks-cluster-name", values = [var.name] },
      { test = "StringEquals", variable = "aws:RequestTag/kubernetes-namespace", values = [id.namespace] },
      { test = "StringEquals", variable = "aws:RequestTag/kubernetes-service-account", values = [id.service_account] },
    ]
  }
}

module "ebs_csi_pod_identity" {
  source  = "terraform-aws-modules/eks-pod-identity/aws"
  version = "2.12.0"

  name                      = "${var.name}-ebs-csi"
  trust_policy_conditions   = local.pod_identity_trust.ebs_csi
  attach_aws_ebs_csi_policy = true
}

module "lb_controller_pod_identity" {
  source  = "terraform-aws-modules/eks-pod-identity/aws"
  version = "2.12.0"

  name                            = "${var.name}-aws-lb-controller"
  trust_policy_conditions         = local.pod_identity_trust.lb_controller
  attach_aws_lb_controller_policy = true

  associations = {
    this = {
      cluster_name    = module.eks.cluster_name
      namespace       = local.pod_identities.lb_controller.namespace
      service_account = local.pod_identities.lb_controller.service_account
    }
  }
}

module "external_secrets_pod_identity" {
  source  = "terraform-aws-modules/eks-pod-identity/aws"
  version = "2.12.0"

  name                                  = "${var.name}-external-secrets"
  trust_policy_conditions               = local.pod_identity_trust.external_secrets
  attach_external_secrets_policy        = true
  external_secrets_secrets_manager_arns = [for s in aws_secretsmanager_secret.platform : s.arn]
  external_secrets_create_permission    = false # read only
  # The platform secrets use the AWS managed key, whose key policy already lets the account decrypt
  # through Secrets Manager. The module's default would allow decrypting with every key instead.
  # An entry encrypted with var.secrets_kms_key_arn would need that key in external_secrets_kms_key_arns.
  external_secrets_kms_decrypt_all_keys = false

  associations = {
    this = {
      cluster_name    = module.eks.cluster_name
      namespace       = local.pod_identities.external_secrets.namespace
      service_account = local.pod_identities.external_secrets.service_account
    }
  }
}

# The portal secrets endpoint (ADR 0017) writes BYO team secrets to Secrets Manager as
# <name>/byo-<team>-<env>/<secret>. Write-only: there is no GetSecretValue, so a value can never
# be read back. The portal tags every secret it creates with app.kubernetes.io/managed-by =
# anchor-secrets (and anchor.dev/team), and may only write secrets that carry that tag, so it can
# never touch a secret it did not create. CreateSecret cannot be limited by resource ARN, so it is
# limited by the requested name and tags instead. KMS rights are added only when a customer-managed
# key is set.
data "aws_caller_identity" "current" {}

locals {
  byo_secret_arn   = "arn:aws:secretsmanager:${var.region}:${data.aws_caller_identity.current.account_id}:secret:${var.name}/byo-*/*"
  byo_secret_name  = "${var.name}/byo-*/*"
  byo_managed_by   = "anchor-secrets"
  byo_allowed_tags = ["app.kubernetes.io/managed-by", "anchor.dev/team"] # the tags stores/aws.ts sets
}

module "portal_pod_identity" {
  source  = "terraform-aws-modules/eks-pod-identity/aws"
  version = "2.12.0"

  name                    = "${var.name}-portal"
  trust_policy_conditions = local.pod_identity_trust.portal

  # The module takes a list; the map keys only name the statements here.
  policy_statements = values(merge(
    {
      byo_secrets_write = {
        sid       = "ByoSecretsWrite"
        effect    = "Allow"
        actions   = ["secretsmanager:PutSecretValue"]
        resources = [local.byo_secret_arn]
        condition = [{
          test     = "StringEquals"
          variable = "aws:ResourceTag/app.kubernetes.io/managed-by"
          values   = [local.byo_managed_by]
        }]
      }
      # DescribeSecret has no tag condition: for a secret that does not exist yet, a conditioned
      # Describe would return AccessDenied instead of ResourceNotFound, and the portal would never
      # reach CreateSecret. It returns metadata only, never a value. Checked with the IAM policy
      # simulator on 2026-12-22.
      byo_secrets_describe = {
        sid       = "ByoSecretsDescribe"
        effect    = "Allow"
        actions   = ["secretsmanager:DescribeSecret"]
        resources = [local.byo_secret_arn]
      }
      byo_secrets_create = {
        sid       = "ByoSecretsCreate"
        effect    = "Allow"
        actions   = ["secretsmanager:CreateSecret"]
        resources = ["*"]
        condition = [
          {
            test     = "StringLike"
            variable = "secretsmanager:Name"
            values   = [local.byo_secret_name]
          },
          {
            test     = "StringEquals"
            variable = "aws:RequestTag/app.kubernetes.io/managed-by"
            values   = [local.byo_managed_by]
          },
          {
            test     = "ForAllValues:StringEquals"
            variable = "aws:TagKeys"
            values   = local.byo_allowed_tags
          },
        ]
      }
      # CreateSecret with tags is also authorised as TagResource, on the new secret. The
      # ResourceTag check stops the portal from re-tagging a secret another tool owns
      # (managed-by set to something else) and then overwriting it. IfExists because AWS does not
      # document which resource tags a secret has while CreateSecret is being authorised; a strict
      # StringEquals could break creation. Residual: an untagged secret that someone else created
      # under byo-* can still be claimed (docs/byo/security.md, known limits).
      byo_secrets_tag = {
        sid       = "ByoSecretsTag"
        effect    = "Allow"
        actions   = ["secretsmanager:TagResource"]
        resources = [local.byo_secret_arn]
        condition = [
          {
            test     = "StringEqualsIfExists"
            variable = "aws:ResourceTag/app.kubernetes.io/managed-by"
            values   = [local.byo_managed_by]
          },
          {
            test     = "StringEquals"
            variable = "aws:RequestTag/app.kubernetes.io/managed-by"
            values   = [local.byo_managed_by]
          },
          {
            test     = "ForAllValues:StringEquals"
            variable = "aws:TagKeys"
            values   = local.byo_allowed_tags
          },
        ]
      }
    },
    var.secrets_kms_key_arn == null ? {} : {
      byo_secrets_kms = {
        sid       = "ByoSecretsKms"
        effect    = "Allow"
        actions   = ["kms:Encrypt", "kms:GenerateDataKey"]
        resources = [var.secrets_kms_key_arn]
      }
    }
  ))

  associations = {
    this = {
      cluster_name    = module.eks.cluster_name
      namespace       = local.pod_identities.portal.namespace
      service_account = local.pod_identities.portal.service_account
    }
  }
}

# --- Ingress address --------------------------------------------------------------------------
# One Elastic IP per public subnet, attached to Traefik's Network Load Balancer by the AWS Load
# Balancer Controller. The first one names the platform: <ip-with-dashes>.sslip.io resolves to
# it without a DNS zone (ADR 0014).
resource "aws_eip" "ingress" {
  count  = length(local.azs)
  domain = "vpc"
  tags   = { Name = "${var.name}-ingress-${local.azs[count.index]}" }
}

# --- Portal image -----------------------------------------------------------------------------
resource "aws_ecr_repository" "portal" {
  name                 = "${var.name}-portal"
  image_tag_mutability = "MUTABLE" # scripts/cloud.sh pushes <git-sha> tags
  force_delete         = true      # terraform destroy also removes the images
  image_scanning_configuration {
    scan_on_push = true
  }
}

# --- Platform secrets (values written by scripts/bootstrap.sh, never by Terraform) -------------
resource "aws_secretsmanager_secret" "platform" {
  for_each                = toset(var.platform_secrets)
  name                    = "${var.name}/${each.value}"
  description             = "Anchorlane platform secret ${each.value} (External Secrets, ADR 0014)"
  recovery_window_in_days = 0 # destroy deletes it at once, so a new apply can reuse the name
}
