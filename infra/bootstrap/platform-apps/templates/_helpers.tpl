{{/* Common Application metadata. Usage: include "anchor.meta" (list "name" "wave") */}}
{{- define "anchor.meta" -}}
metadata:
  name: {{ index . 0 }}
  namespace: argocd
  annotations:
    argocd.argoproj.io/sync-wave: {{ index . 1 | quote }}
  finalizers:
    - resources-finalizer.argocd.argoproj.io/foreground
{{- end }}

{{/* Sync policy shared by every platform app. */}}
{{- define "anchor.syncPolicy" -}}
syncPolicy:
  automated:
    prune: true
    selfHeal: true
  retry:
    limit: 10
    backoff:
      duration: 10s
      factor: 2
      maxDuration: 3m
  syncOptions:
    - CreateNamespace=true
    - ServerSideApply=true
{{- end }}

{{/* Base domain: install.domain when set, else the top-level domain. */}}
{{- define "anchor.domain" -}}
{{- .Values.install.domain | default .Values.domain -}}
{{- end }}

{{/* Repo holding teams/*.yaml: install.anchorConfigRepo, else the Anchorlane repo itself. */}}
{{- define "anchor.configRepo" -}}
{{- .Values.install.anchorConfigRepo | default .Values.repoURL -}}
{{- end }}

{{/* Revision of the config repo: the Anchorlane revision when it is the Anchorlane repo, else main. */}}
{{- define "anchor.configRevision" -}}
{{- if .Values.install.anchorConfigRepo }}main{{ else }}{{ .Values.targetRevision }}{{ end -}}
{{- end }}
