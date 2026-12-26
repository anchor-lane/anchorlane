{{- define "app.name" -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "app.selectorLabels" -}}
app.kubernetes.io/name: {{ include "app.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "app.labels" -}}
{{ include "app.selectorLabels" . }}
app.kubernetes.io/version: {{ (.Values.image.tag | default (.Values.image.digest | trimPrefix "sha256:" | trunc 12) | default .Chart.AppVersion) | trunc 63 | quote }}
{{- with .Values.system }}
app.kubernetes.io/part-of: {{ . | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
backstage.io/kubernetes-id: {{ include "app.name" . }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- with .Values.team }}
anchor.dev/team: {{ . | quote }}
{{- end }}
{{- end -}}

{{/* repository@digest, or repository:tag. */}}
{{- define "app.image" -}}
{{- if .Values.image.digest -}}
{{- printf "%s@%s" .Values.image.repository .Values.image.digest -}}
{{- else -}}
{{- printf "%s:%s" .Values.image.repository .Values.image.tag -}}
{{- end -}}
{{- end -}}

{{- define "app.readinessPath" -}}
{{- .Values.probes.readinessPath | default .Values.probes.livenessPath -}}
{{- end -}}

{{- define "app.containerSecurityContext" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop: [ALL]
{{- end -}}

{{- define "app.podSecurityContext" -}}
runAsNonRoot: true
runAsUser: 10001
runAsGroup: 10001
fsGroup: 10001
seccompProfile:
  type: RuntimeDefault
{{- end -}}

{{/* Environment shared by the app and the migration Job. */}}
{{- define "app.env" -}}
- name: PORT
  value: {{ .Values.port | quote }}
# Trust the platform CA (ConfigMap anchor-ca from trust-manager).
- name: NODE_EXTRA_CA_CERTS
  value: /etc/anchor-ca/ca.crt
{{- if .Values.database.cnpg.enabled }}
- name: DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ include "app.name" . }}-db-app # created by CloudNativePG
      key: uri
{{- end }}
{{- if .Values.oidc.enabled }}
- name: OIDC_ISSUER_URL
  value: {{ required "oidc.issuerUrl is required when oidc.enabled" .Values.oidc.issuerUrl | quote }}
- name: OIDC_AUDIENCE
  value: {{ required "oidc.audience is required when oidc.enabled" .Values.oidc.audience | quote }}
{{- end }}
{{- range $name, $value := .Values.env }}
- name: {{ $name }}
  value: {{ $value | toString | quote }}
{{- end }}
{{- end -}}

{{- define "app.envFrom" -}}
{{- range .Values.envFromSecret }}
- secretRef:
    name: {{ . }}
{{- end }}
{{- end -}}

{{/* Mounts every pod gets, including the migration Job. The Job cannot mount the ConfigMaps
     below: it runs in PreSync, before the chart's other resources exist. */}}
{{- define "app.baseVolumeMounts" -}}
- { name: tmp, mountPath: /tmp }
- { name: anchor-ca, mountPath: /etc/anchor-ca, readOnly: true }
{{- range $i, $p := .Values.writablePaths }}
- { name: {{ printf "writable-%d" $i }}, mountPath: {{ $p | quote }} }
{{- end }}
{{- end -}}

{{- define "app.volumeMounts" -}}
{{ include "app.baseVolumeMounts" . }}
{{- range $i, $f := .Values.configFiles }}
- name: config
  mountPath: {{ $f.path | quote }}
  subPath: {{ printf "file-%d" $i }}
  readOnly: true
{{- end }}
{{- if eq .Values.kind "static" }}
- name: nginx-conf
  mountPath: /etc/nginx/conf.d/default.conf
  subPath: default.conf
  readOnly: true
{{- end }}
{{- end -}}

{{- define "app.baseVolumes" -}}
- name: tmp
  emptyDir: {}
- name: anchor-ca
  configMap:
    name: anchor-ca
    optional: true
{{- range $i, $p := .Values.writablePaths }}
- name: {{ printf "writable-%d" $i }}
  emptyDir: {}
{{- end }}
{{- end -}}

{{- define "app.volumes" -}}
{{ include "app.baseVolumes" . }}
{{- if .Values.configFiles }}
- name: config
  configMap:
    name: {{ include "app.name" . }}-config
{{- end }}
{{- if eq .Values.kind "static" }}
- name: nginx-conf
  configMap:
    name: {{ include "app.name" . }}-nginx
{{- end }}
{{- end -}}

{{- define "app.hasIngress" -}}
{{- if .Values.ingress.host -}}true{{- end -}}
{{- end -}}

{{/* Platform-owned, not configurable by a team. */}}
{{- define "app.prober" -}}prometheus-blackbox-exporter.monitoring.svc.cluster.local:9115{{- end -}}
{{- define "app.clusterIssuer" -}}anchor-local-ca{{- end -}}

{{/* Guards that the schema cannot express. Included from validate.yaml, so they run on every render. */}}
{{- define "app.validate" -}}
{{- if contains "--" .Release.Name -}}
{{- fail (printf "release name %q must not contain a double dash (Application names are <team>--<app>-<env>)" .Release.Name) -}}
{{- end -}}
{{- if .Values.ingress.host -}}
{{- $team := required "team is required when ingress.host is set (set by the team ApplicationSet)" .Values.team -}}
{{- $domain := required "domain is required when ingress.host is set (set by the team ApplicationSet)" .Values.domain -}}
{{- $base := printf "%s.%s" $team $domain -}}
{{- if not (or (eq .Values.ingress.host $base) (hasSuffix (printf ".%s" $base) .Values.ingress.host)) -}}
{{- fail (printf "ingress.host %q must be %s or end with .%s" .Values.ingress.host $base $base) -}}
{{- end -}}
{{- end -}}
{{- end -}}
