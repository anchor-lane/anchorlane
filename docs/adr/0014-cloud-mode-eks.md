# 0014. Cloud mode: EKS with Terraform, the same platform through Argo CD

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
Roadmap week 6: "Terraform brings up EKS". The design names AWS EKS as the second target next to
kind ([overview](../architecture/overview.md), "Terraform (VPC, EKS, IAM) + Helm"), and CLAUDE.md
asks for credentials in External Secrets in the cloud. The environment is for verification and
the demo: created for a few hours, then destroyed, so cost matters more than high availability.
There is no DNS zone for the project.

## Decision
**Terraform** (`infra/terraform`, state in a versioned, encrypted S3 bucket with native locking)
creates: a VPC over two AZs with one NAT gateway; EKS with a managed node group of two spot
`xlarge` nodes and the EKS add-ons (VPC CNI, CoreDNS, kube-proxy, Pod Identity agent, EBS CSI);
IAM roles through EKS Pod Identity for the EBS CSI driver, the AWS Load Balancer Controller and
External Secrets (read only, on the platform's entries alone), each trusting one service account of
this cluster; two Elastic IPs for the ingress;
an ECR repository for the portal image; and empty Secrets Manager entries
`anchor/<namespace>/<name>`. Public modules from `terraform-aws-modules`, pinned.

**The platform is the same app-of-apps as on kind.** `scripts/cloud.sh up` (`make cloud-up`)
applies Terraform, pushes the portal image to ECR and runs `scripts/bootstrap.sh` with
`ANCHOR_CLOUD=aws`. A `cloud` block in the platform values adds three apps (AWS Load Balancer
Controller, External Secrets, `infra/platform/aws` with a gp3 default StorageClass and the
ExternalSecrets) and puts Traefik behind an internet-facing NLB on the Elastic IPs.

**Names and TLS:** the domain is `<first-eip-with-dashes>.sslip.io`, known before the load
balancer exists. Certificates come from the same cert-manager CA issuer as kind, but from a
separate **cloud CA** that is name-constrained to `sslip.io`: the local CA, trusted by the
developer's machine for every name, never leaves it.

**Secrets:** in cloud mode the bootstrap writes values to Secrets Manager (Terraform creates the
entries empty, so no value is in Terraform state) and External Secrets creates the same
Kubernetes Secrets kind gets from kubectl.

**Teardown:** `make cloud-down` deletes the platform apps first (so the controller removes the
NLB and the EBS CSI driver the volumes), then runs `terraform destroy`.

## Alternatives considered
- **EKS Auto Mode:** fewer add-ons to manage, but about 12 % on top of instance prices and less
  like the kind setup; managed node groups are enough for a short-lived cluster.
- **A Route 53 domain with Let's Encrypt:** trusted certificates, but needs a registered domain;
  the sslip.io names work for any apply. A later change can add a `domain` variable.
- **Terraform's Kubernetes and Helm providers for the platform:** one tool, but a second way to
  install what Argo CD already installs on kind.
- **Kubernetes Secrets from the bootstrap, as on kind:** simpler, but the cloud would keep
  credentials only in etcd and not in a managed store.
- **GHCR for the portal image:** needs a public package or a pull secret; ECR is pulled by the
  node role.

## Consequences
- About $0.35–0.50 per hour while up (control plane, two spot nodes, NAT gateway, NLB, Elastic
  IPs). Spot nodes can be reclaimed; the managed node group replaces them.
- Scaffolded services stay on kind: the services ApplicationSet is off in cloud mode, because
  gitops values carry the local hostnames. Per-environment domains in gitops are a
  follow-up.
- Browsers show the cloud CA as untrusted until it is imported; it cannot vouch for other names.
- The Kubernetes API is public, limited to the address of the machine running `make cloud-up`.
